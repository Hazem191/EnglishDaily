/* ========================================
   Teacher / Admin Dashboard Module
   ======================================== */

let currentTeacher = null;
let distributionChart = null;
let currentTab = 'overview';

/* ========================================
   Listener Manager — prevents memory leaks
   One entry per subscriber (not per path), so the overview stats and the
   question bank can both watch "questions" without cancelling each other.
   ======================================== */
const MARK_OK_SMALL = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>';

const _activeListeners = new Map();

function managedOn(key, path, callback) {
    const previous = _activeListeners.get(key);
    if (previous) rtdb.ref(path).off('value', previous);
    _activeListeners.set(key, callback);
    rtdb.ref(path).on('value', callback);
}

document.addEventListener('DOMContentLoaded', () => {
    requireAuth('teacher', initTeacherPage);
});

async function initTeacherPage(userData) {
    currentTeacher = userData;
    await DB.reloadFromServer();

    // Grades: existing students, the exam already published and every saved
    // result get a grade once, so nothing is left ungraded.
    try { await migrateGrades('g1'); } catch (e) { console.warn('Grade migration skipped:', e); }

    renderTeacherWelcome(userData);

    renderTeacherProfileCard(userData);
    renderGradeSelects();
    bindAddStudentForm();
    updatePendingBadge();
    // A registration has to show up in the badge without her opening the tab.
    managedOn('pending:students', 'users/students', () => {
        updatePendingBadge();
        if (currentTab === 'pending') loadPendingStudents();
    });
    if (window.Reminders) Reminders.mount(document.getElementById('teacher-reminder'), userData?.id || userData?.uid);
    const navName = document.getElementById('nav-user-name');
    if (navName) navName.textContent = displayName(userData);
    const navAvatar = document.getElementById('nav-avatar');
    if (navAvatar) navAvatar.innerHTML = avatarHTML(userData, 32);



    const changePasswordForm = document.getElementById('change-password-form');
    if (changePasswordForm) {
        changePasswordForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const isAr = window.ui?.lang === 'ar';
            const msg = document.getElementById('cp-message');
            const btn = document.getElementById('btn-change-password');
            const current = document.getElementById('cp-current').value;
            const next = document.getElementById('cp-new').value;
            const confirm = document.getElementById('cp-confirm').value;
            const say = (text, ok) => {
                if (!msg) return;
                msg.textContent = text;
                msg.className = 'form-message ' + (ok ? 'is-ok' : 'is-error');
            };

            if (!current || !next || !confirm) {
                return say(isAr ? 'املأ الحقول الثلاثة.' : 'Fill in all three fields.', false);
            }
            if (next.length < 8) {
                return say(isAr ? 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.' : 'New password must be at least 8 characters.', false);
            }
            if (next !== confirm) {
                return say(isAr ? 'كلمتا المرور الجديدتان غير متطابقتين.' : 'The two new passwords do not match.', false);
            }

            btn.disabled = true;
            try {
                const response = await fetchWithRetry('/api/auth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({
                        action: 'change-password',
                        currentPassword: current,
                        newPassword: next,
                        confirmPassword: confirm
                    })
                });
                const body = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const serverMessage = body.error || '';
                    const map = {
                        'Current password is wrong': isAr ? 'كلمة المرور الحالية غير صحيحة.' : 'Current password is wrong.',
                        'New password must be at least 8 characters': isAr ? 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.' : 'New password must be at least 8 characters.',
                        'The two new passwords do not match': isAr ? 'كلمتا المرور الجديدتان غير متطابقتين.' : 'The two new passwords do not match.',
                        'Choose a password different from the current one': isAr ? 'اختر كلمة مرور مختلفة عن الحالية.' : 'Choose a password different from the current one.',
                        'Sign in first': isAr ? 'سجّل الدخول من جديد.' : 'Sign in again.'
                    };
                    return say(map[serverMessage] || serverMessage || (isAr ? 'تعذر تحديث كلمة المرور.' : 'Could not update the password.'), false);
                }
                changePasswordForm.reset();
                say(isAr ? 'تم تحديث كلمة المرور. استخدم كلمة المرور الجديدة في المرة القادمة.' : 'Password updated. Use the new password next time you sign in.', true);
                showToast(isAr ? 'تم تحديث كلمة المرور.' : 'Password updated.', 'success');
            } catch (error) {
                say(isAr ? 'تعذر الاتصال بالخادم. حاول مرة أخرى.' : 'Could not reach the server. Try again.', false);
            } finally {
                btn.disabled = false;
            }
        });
    }

    const addTeacherForm = document.getElementById('add-teacher-form');
    if (addTeacherForm) {
        addTeacherForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = document.getElementById('teacher-name').value.trim();
            const email = document.getElementById('teacher-email').value.trim();
            const password = document.getElementById('teacher-password').value;
            const btn = document.getElementById('btn-add-teacher');

            if (!name || !email || !password) return;
            if (password.length < 6) {
                showToast(tt('Password must be at least 8 characters.','كلمة المرور 8 أحرف على الأقل.'), 'error');
                return;
            }

            btn.disabled = true;
            btn.innerHTML = '<div class="spinner spinner-sm"></div> Saving...';

            try {
                // Accounts are created on the server: the browser never holds a
                // password it would have to sync, and the server hashes it.
                const response = await fetchWithRetry('/api/auth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({ action: 'create-teacher', name, email, password })
                });
                const body = await response.json().catch(() => ({}));
                if (!response.ok) {
                    throw new Error(body.error || `Could not create the account (HTTP ${response.status}).`);
                }

                showToast(
                    window.ui?.lang === 'ar'
                        ? `تم إنشاء حساب ${name}.`
                        : `Account created for ${name}.`,
                    'success'
                );
                addTeacherForm.reset();
                await DB.reloadFromServer();
            } catch (error) {
                showToast(error.message || 'Error creating account', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = '<span data-en="Add Teacher" data-ar="إضافة مدرس">Add Teacher</span>';
                if (window.ui) ui.translate(btn);
            }
        });
    }

    setupDashboardTabs();
    setupRealtimeStats();
    setupQuestionForm();
    loadExamSettings();
    updateAttendanceReport();
    showTab('overview');
}

/* ========================================
   Dashboard Tabs
   ======================================== */
function setupDashboardTabs() {
    document.querySelectorAll('.dashboard-tab').forEach(btn => {
        btn.addEventListener('click', () => showTab(btn.dataset.tab));
    });
}

function showTab(tabName) {
    currentTab = tabName;
    document.querySelectorAll('.dashboard-tab').forEach(t => t.classList.remove('active'));
    document.querySelector(`.dashboard-tab[data-tab="${tabName}"]`)?.classList.add('active');
    document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
    document.getElementById(`tab-${tabName}`)?.classList.remove('hidden');

    if (tabName === 'students') loadStudentsList();
    if (tabName === 'view-questions') { loadQuestionsList(); renderBankList(); }
    if (tabName === 'exam-builder') loadExamBuilder();
    if (tabName === 'overview') updateAttendanceReport();
    if (tabName === 'ranking') loadRanking();
    if (tabName === 'pending') loadPendingStudents();
    if (tabName === 'database') { renderGradesEditor(); renderGradeSelects(); }
    if (tabName === 'students') renderGradeSelects();
}

/* Rebuild whatever the current tab is showing after a language switch. */
window.refreshDynamicContent = function () {
    loadExamSettings();
    renderTeacherWelcome(currentTeacher);
    const navName = document.getElementById('nav-user-name');
    if (navName && currentTeacher) navName.textContent = displayName(currentTeacher);
    if (currentTab === 'students') loadStudentsList();
    if (currentTab === 'view-questions') { loadQuestionsList(); renderBankList(); }
    if (currentTab === 'exam-builder') loadExamBuilder();
    if (currentTab === 'overview') updateAttendanceReport();
    if (currentTab === 'ranking') renderRanking();
    if (currentTab === 'pending') loadPendingStudents();
    renderGradeSelects();
};

/* ========================================
   Realtime Stats & Charts
   ======================================== */
function setupRealtimeStats() {
    const today = getTodayString();

    managedOn('stats:questions', 'questions', (snap) => {
        const count = snap.numChildren();
        const el = document.getElementById('stat-questions');
        if (el) el.textContent = count;
        generateDistributionChart(snap.val());
    });

    managedOn('stats:students', 'users/students', (snap) => {
        // Only approved students count as her class; pending ones have their own badge.
        let count = 0;
        snap.forEach((child) => { if (child.val()?.status !== 'pending') count++; });
        const el = document.getElementById('stat-students');
        if (el) el.textContent = count;
        updateAttendanceReport();
        updatePendingBadge();
    });

    managedOn('stats:results', 'dailyResults', (snap) => {
        let todayCount = 0, totalScore = 0;
        const val = snap.val() || {};
        const knownStudents = DB.get().users?.students || {};
        Object.entries(val).forEach(([uid, userResults]) => {
            // Ignore anything left behind by an account that no longer exists.
            if (!knownStudents[uid] || knownStudents[uid].status === 'pending') return;
            if (userResults[today]) {
                todayCount++;
                totalScore += userResults[today].score || 0;
            }
        });
        const avgScore = todayCount > 0 ? (totalScore / todayCount).toFixed(1) : 0;
        const statT = document.getElementById('stat-today');
        const statA = document.getElementById('stat-avg');
        if (statT) statT.textContent = todayCount;
        if (statA) statA.textContent = avgScore;
        updateAttendanceReport();
    });
}

function updateAttendanceReport() {
    const container = document.getElementById('attendance-report');
    if (!container) return;

    const today = getTodayString();
    const data = DB.get();
    const gradeFilter = document.getElementById('attendance-grade')?.value || 'all';
    const allStudents = Object.values(data.users?.students || {}).filter((s) => s.status !== 'pending');
    const students = gradeFilter === 'all'
        ? allStudents
        : allStudents.filter((s) => (s.gradeId || '') === gradeFilter);
    const results = data.dailyResults || {};
    const isAr = window.ui?.lang === 'ar';

    const gradeSelect = document.getElementById('attendance-grade');
    if (gradeSelect) {
        const wanted = window.gradeOptions(gradeFilter, { allLabel: isAr ? 'كل الصفوف' : 'All grades' });
        if (gradeSelect.innerHTML !== wanted) gradeSelect.innerHTML = wanted;
    }

    if (students.length === 0) {
        container.innerHTML = `<p class="text-muted mb-0" data-en="No students registered yet." data-ar="لا يوجد طلاب مسجلون بعد.">No students registered yet.</p>`;
        if (window.ui) ui.translate(container);
        return;
    }

    const completed = [];
    const pending = [];
    students.forEach((student) => {
        const result = results[student.id]?.[today];
        if (result) completed.push({ student, result });
        else pending.push(student);
    });

    completed.sort((a, b) => (b.result.score || 0) - (a.result.score || 0));
    pending.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    const summary = isAr
        ? `${completed.length} من ${students.length} أكملوا اختبار اليوم`
        : `${completed.length} of ${students.length} completed today's quiz`;

    let html = `
        <div class="attendance-summary">
            <span class="attendance-pill">${summary}</span>
            <span class="attendance-pill">${isAr ? `${pending.length} لم يكملوا` : `${pending.length} pending`}</span>
        </div>
        <div class="attendance-list">`;

    completed.forEach(({ student, result }) => {
        html += `
            <div class="attendance-row done">
                <div>
                    <strong>${escapeHTML(displayName(student))}</strong>
                    ${student.gradeId ? `<span class="tag" style="font-size:0.7rem;">${escapeHTML(window.gradeLabel(student.gradeId))}</span>` : ''}
                    <div class="text-muted ltr-inline" style="font-size:0.85rem;">${escapeHTML(student.email || '')}</div>
                </div>
                <span class="tag" style="background:rgba(21,128,61,0.12); color:#15803d;">${result.score || 0}/${result.total || '—'}</span>
            </div>`;
    });

    pending.forEach((student) => {
        html += `
            <div class="attendance-row pending">
                <div>
                    <strong>${escapeHTML(displayName(student))}</strong>
                    ${student.gradeId ? `<span class="tag" style="font-size:0.7rem;">${escapeHTML(window.gradeLabel(student.gradeId))}</span>` : ''}
                    <div class="text-muted ltr-inline" style="font-size:0.85rem;">${escapeHTML(student.email || '')}</div>
                </div>
                <span class="tag">${isAr ? 'لم يكمل' : 'Not submitted'}</span>
            </div>`;
    });

    html += '</div>';
    container.innerHTML = html;
}

function generateDistributionChart(questions) {
    const wrapper = document.getElementById('type-distribution-chart');
    if (!wrapper) return;

    if (!questions || Object.keys(questions).length === 0) {
        wrapper.innerHTML = `<div class="text-center py-40 text-muted">${window.tt('No questions yet to chart.', 'لا توجد أسئلة لعرضها بعد.')}</div>`;
        return;
    }

    if (distributionChart) { distributionChart.destroy(); distributionChart = null; }
    wrapper.innerHTML = '<canvas id="type-chart" style="max-height:300px;"></canvas>';

    const distribution = {};
    Object.values(questions).forEach(q => {
        distribution[q.type] = (distribution[q.type] || 0) + 1;
    });

    const textColor = getComputedStyle(document.documentElement).getPropertyValue('--text-main') || '#f8fafc';

    distributionChart = new Chart(document.getElementById('type-chart'), {
        type: 'doughnut',
        data: {
            labels: Object.keys(distribution),
            datasets: [{
                data: Object.values(distribution),
                backgroundColor: [
                    '#2d6a4f', '#52b788', '#bc6c25', '#95d5b2', '#7a847c'
                ],
                borderWidth: 2,
                borderColor: getComputedStyle(document.documentElement).getPropertyValue('--bg-card').trim() || 'transparent'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { color: textColor.trim(), font: { family: 'Segoe UI, system-ui, sans-serif', size: 13 }, padding: 16 }
                }
            }
        }
    });
}

window.initPage = () => {
    // Called when theme/lang changes
    const data = DB.get();
    generateDistributionChart(data.questions || null);
    loadExamSettings();
    updateAttendanceReport();
};

/* ========================================
   Add Question Form
   ======================================== */
function setupQuestionForm() {
    const form = document.getElementById('add-question-form');
    if (!form) return;

    const typeSelect = document.getElementById('q-type');
    const optionsSection = document.getElementById('options-section');

    if (typeSelect && optionsSection) {
        const toggleOptions = () => {
            const t = typeSelect.value;
            const needsOptions = ['vocabulary', 'grammar', 'multiple-choice', 'sentence-ordering', 'error-correction'];
            optionsSection.classList.toggle('hidden', !needsOptions.includes(t));
            // The two new types bring their own fields.
            document.getElementById('wb-fields')?.classList.toggle('hidden', t !== 'word-box');
            document.getElementById('rw-fields')?.classList.toggle('hidden', t !== 'rewrite');
            // A complete-the-text question takes its answers in the gap row, so
            // the single Key/Answer box is hidden and stops blocking the submit.
            const answerCol = document.getElementById('q-answer-col');
            if (answerCol) answerCol.classList.toggle('hidden', t === 'word-box');
            const correctInput = document.getElementById('q-correct');
            if (correctInput) correctInput.required = t !== 'word-box';
            const bodyInput = document.getElementById('q-text');
            if (bodyInput) bodyInput.required = t !== 'word-box';

            /* The same form makes a multiple-choice, a complete-the-text and a
               rewrite question, so the two shared boxes say what they mean for
               the chosen type instead of always reading "Question Body" and
               "Key/Answer". */
            const isAr = window.ui?.lang === 'ar';
            const bodyLabel = bodyInput ? bodyInput.previousElementSibling : null;
            if (bodyLabel && bodyLabel.classList.contains('form-label')) {
                bodyLabel.textContent = t === 'rewrite'
                    ? (isAr ? 'الجملة الأصلية' : 'The original sentence')
                    : (isAr ? 'نص السؤال' : 'Question Body');
            }
            if (answerCol) {
                const lbl = answerCol.querySelector('.form-label');
                if (lbl) {
                    lbl.textContent = t === 'rewrite'
                        ? (isAr ? 'الإجابة الكاملة' : 'The full answer')
                        : (isAr ? 'الإجابة المفتاحية' : 'Key/Answer');
                }
            }
            if (bodyInput) {
                bodyInput.placeholder = t === 'rewrite'
                    ? 'Ali plays football every Friday.'
                    : (isAr ? 'اكتب السؤال هنا' : 'Type the question here');
            }
        };
        typeSelect.addEventListener('change', toggleOptions);
        toggleOptions();
    }

    form.addEventListener('submit', async (e) => { e.preventDefault(); await saveQuestion(); });
}

window.addOptionRow = function () {
    const container = document.getElementById('options-list');
    const rows = container.querySelectorAll('.option-input-row');
    if (rows.length >= 6) return showToast(tt('Max 6 options allowed','الحد الأقصى 6 اختيارات'), 'error');
    const num = rows.length + 1;
    const row = document.createElement('div');
    row.className = 'option-input-row';
    row.style.cssText = 'display:flex; gap:10px; margin-bottom:10px;';
    row.innerHTML = `
        <input type="text" class="form-input option-value" placeholder="اكتب اختيار ${num}" data-en="Option ${num}" data-ar="اكتب اختيار ${num}">
        <button type="button" onclick="removeOptionRow(this)"
            style="color:#ef4444; background:rgba(239,68,68,0.1); border-radius:8px; min-width:42px; height:50px; font-size:1.1rem;">✕</button>`;
    container.appendChild(row);
};

window.removeOptionRow = function (btn) {
    const container = document.getElementById('options-list');
    const rows = container.querySelectorAll('.option-input-row');
    if (rows.length > 2) {
        btn.closest('.option-input-row').remove();
        container.querySelectorAll('.option-input-row').forEach((r, i) => {
            const inp = r.querySelector('input');
            if (inp) inp.placeholder = `Option ${i + 1}`;
        });
    } else {
        showToast(tt('At least 2 options are required','لازم اختيارين على الأقل'), 'info');
    }
};

async function saveQuestion() {
    const text = document.getElementById('q-text')?.value.trim();
    const type = document.getElementById('q-type')?.value;
    const correctAnswer = document.getElementById('q-correct')?.value.trim();
    const gradeId = document.getElementById('q-grade')?.value || '';
    const errorEl = document.getElementById('form-error');

    if (errorEl) errorEl.textContent = '';
    if (type !== 'word-box' && (!text || !type || !correctAnswer)) {
        if (errorEl) errorEl.textContent = 'Please fill in all required fields.';
        return;
    }
    if (!gradeId) {
        if (errorEl) errorEl.textContent = tt('Choose the grade for this question.', 'اختار الصف بتاع السؤال.');
        return;
    }

    // Complete-the-text and rewrite carry their own material instead of options.
    if (type === 'word-box') {
        const passage = document.getElementById('q-passage')?.value.trim() || '';
        const words = (document.getElementById('q-words')?.value || '').split(',').map(w => w.trim()).filter(Boolean);
        const gapAnswers = (document.getElementById('q-gap-answers')?.value || '').split(',').map(w => w.trim()).filter(Boolean);
        if (!gradeId) return;
        if (!passage || !/\[1\]/.test(passage) || !/\[4\]/.test(passage)) {
            if (errorEl) errorEl.textContent = tt('Write the text and mark the four gaps [1] to [4].', 'اكتب النص وحط الفراغات [1] لحد [4].');
            return;
        }
        if (words.length < 5) {
            if (errorEl) errorEl.textContent = tt('The word box needs five words.', 'صندوق الكلمات لازم خمس كلمات.');
            return;
        }
        if (gapAnswers.length !== 4) {
            if (errorEl) errorEl.textContent = tt('Write the four answers, in order.', 'اكتب الإجابات الأربعة بالترتيب.');
            return;
        }
        const missing = gapAnswers.filter(w => !words.includes(w));
        if (missing.length) {
            if (errorEl) errorEl.textContent = tt('Every answer must be one of the word box words.', 'كل إجابة لازم تكون من كلمات الصندوق.');
            return;
        }
        const submitBtn0 = document.getElementById('btn-add-question');
        if (submitBtn0) { submitBtn0.disabled = true; submitBtn0.textContent = 'Saving...'; }
        try {
            await rtdb.ref('questions').push({
                questionText: passage,
                type: 'word-box',
                words,
                answers: gapAnswers,
                // One string for marking and review, in gap order.
                correctAnswer: gapAnswers.join('|'),
                gradeId,
                createdBy: currentTeacher?.id,
                createdAt: Date.now()
            });
            const d0 = DB.get();
            if (d0.config) { d0.config.currentExamDate = null; d0.config.currentExamQuestions = []; DB.save(d0); }
            showToast(tt('Question added.', 'تمت إضافة السؤال.'), 'success');
            document.getElementById('add-question-form').reset();
            document.getElementById('q-type').dispatchEvent(new Event('change'));
            if (errorEl) errorEl.textContent = '';
        } catch (e) {
            console.error('Save question error:', e);
            showToast(tt('Could not save the question.', 'تعذّر حفظ السؤال.'), 'error');
        }
        if (submitBtn0) { submitBtn0.disabled = false; submitBtn0.textContent = 'Save question'; }
        return;
    }

    if (type === 'rewrite') {
        const rewriteWord = document.getElementById('q-rw-word')?.value.trim() || '';
        if (!gradeId) return;
        if (!rewriteWord) {
            if (errorEl) errorEl.textContent = tt('Write the word the answer must use.', 'اكتب الكلمة اللي لازم تتحط في الإجابة.');
            return;
        }
        const submitBtn1 = document.getElementById('btn-add-question');
        if (submitBtn1) { submitBtn1.disabled = true; submitBtn1.textContent = 'Saving...'; }
        try {
            await rtdb.ref('questions').push({
                questionText: text,
                type: 'rewrite',
                rewriteWord,
                correctAnswer,
                gradeId,
                createdBy: currentTeacher?.id,
                createdAt: Date.now()
            });
            const d1 = DB.get();
            if (d1.config) { d1.config.currentExamDate = null; d1.config.currentExamQuestions = []; DB.save(d1); }
            showToast(tt('Question added.', 'تمت إضافة السؤال.'), 'success');
            document.getElementById('add-question-form').reset();
            document.getElementById('q-type').dispatchEvent(new Event('change'));
            if (errorEl) errorEl.textContent = '';
        } catch (e) {
            console.error('Save question error:', e);
            showToast(tt('Could not save the question.', 'تعذّر حفظ السؤال.'), 'error');
        }
        if (submitBtn1) { submitBtn1.disabled = false; submitBtn1.textContent = 'Save question'; }
        return;
    }

    const options = [];
    document.querySelectorAll('.option-value').forEach(i => {
        if (i.value.trim()) options.push(i.value.trim());
    });

    if (['vocabulary', 'grammar', 'multiple-choice', 'sentence-ordering', 'error-correction'].includes(type) && options.length < 2) {
        if (errorEl) errorEl.textContent = 'Please add at least 2 options.';
        return;
    }

    // Ensure correct answer is one of the options (if options exist)
    if (options.length > 0 && !options.map(o => o.toLowerCase()).includes(correctAnswer.toLowerCase())) {
        if (errorEl) errorEl.textContent = 'The correct answer must match one of the options exactly.';
        return;
    }

    const submitBtn = document.getElementById('btn-add-question');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Saving...'; }

    try {
        await rtdb.ref('questions').push({
            questionText: text,
            type,
            gradeId,
            options,
            correctAnswer,
            createdBy: currentTeacher?.id,
            createdAt: Date.now()
        });

        // Reset today's exam so new question might be included
        const data = DB.get();
        if (data.config) { data.config.currentExamDate = null; data.config.currentExamQuestions = []; DB.save(data); }

        showToast(tt('Question added.','تمت إضافة السؤال.'), 'success');
        document.getElementById('add-question-form').reset();
        if (errorEl) errorEl.textContent = '';
    } catch (e) {
        console.error('Save question error:', e);
        showToast(tt('Could not save the question.','تعذّر حفظ السؤال.'), 'error');
    }

    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Save question'; }
}

/* ========================================
   Deleting the whole bank, with a way back
   ======================================== */
let lastBankSnapshot = null;

function bankSnapshot() {
    let src = {};
    try { src = DB.get()?.questions || {}; } catch (e) { src = {}; }
    if (!Object.keys(src).length && Object.keys(bankQuestions).length) src = bankQuestions;
    return JSON.parse(JSON.stringify(src));
}

window.downloadQuestionsBackup = function () {
    const questions = bankSnapshot();
    const count = Object.keys(questions).length;
    const stamp = new Date().toISOString().slice(0, 10);
    const payload = { exportedAt: new Date().toISOString(), count, questions };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'questions-backup-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    return count;
};

/* A dialog rather than a bare confirm(): it names the exact number that will
   go, and it offers the backup file before anything is deleted. */
window.askDeleteAllQuestions = function () {
    const questions = bankSnapshot();
    const count = Object.keys(questions).length;
    if (!count) return showToast(tt('The bank is already empty.', 'بنك الأسئلة فاضي أصلاً.'), 'info');
    const isAr = window.ui?.lang === 'ar';

    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
        <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delall-title">
            <h3 id="delall-title">${isAr ? 'حذف كل الأسئلة' : 'Delete every question'}</h3>
            <p>${isAr
                ? `هيتحذف <strong>${count}</strong> سؤال من بنك الأسئلة. الامتحانات المنشورة مش هتتأثر، لكن الأسئلة نفسها مش هترجع إلا من نسخة محفوظة.`
                : `All <strong>${count}</strong> questions will be removed from the bank. Published papers stay, but the questions themselves only come back from a saved copy.`}</p>
            <label class="delall-check">
                <input type="checkbox" id="delall-backup" checked>
                <span>${isAr ? 'نزّل نسخة احتياطية (ملف JSON) الأول' : 'Download a backup file (JSON) first'}</span>
            </label>
            <div class="confirm-actions">
                <button type="button" class="btn btn-outline" data-action="cancel">${isAr ? 'إلغاء' : 'Cancel'}</button>
                <button type="button" class="btn btn-danger" data-action="confirm">${isAr ? `احذف الـ${count} سؤال` : `Delete all ${count}`}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('[data-action="cancel"]').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('[data-action="confirm"]').addEventListener('click', async () => {
        const wantsBackup = overlay.querySelector('#delall-backup')?.checked;
        overlay.remove();
        if (wantsBackup) {
            window.downloadQuestionsBackup();
            showToast(tt('Backup file downloaded.', 'النسخة الاحتياطية اتنزلت.'), 'success');
        }
        await deleteAllQuestions(questions);
    });
    overlay.querySelector('[data-action="cancel"]').focus();
};

async function deleteAllQuestions(previous) {
    showLoading();
    try {
        const data = DB.get();
        data.questions = {};
        await DB.save(data);
        bankQuestions = {};
        lastBankSnapshot = previous;
        hideLoading();
        showToast(tt('All questions deleted. You can undo it below.', 'كل الأسئلة اتحذفت. تقدر ترجعها من تحت.'), 'success');
        renderBankList();
    } catch (e) {
        hideLoading();
        console.error('Delete all questions failed:', e);
        showToast(tt('Could not delete the questions.', 'تعذّر حذف الأسئلة.'), 'error');
    }
}

window.undoDeleteAllQuestions = async function () {
    if (!lastBankSnapshot || !Object.keys(lastBankSnapshot).length) {
        return showToast(tt('Nothing to undo.', 'مفيش حاجة ترجع.'), 'info');
    }
    showLoading();
    const data = DB.get();
    data.questions = lastBankSnapshot;
    await DB.save(data);
    lastBankSnapshot = null;
    hideLoading();
    showToast(tt('Questions restored.', 'الأسئلة رجعت.'), 'success');
    renderBankList();
};

window.restoreDeletedQuestions = async function () {
    let backup = null;
    try { backup = DB.get()?.questionsBackup || null; } catch (e) { backup = null; }
    const count = backup && backup.questions ? Object.keys(backup.questions).length : 0;
    if (!count) return showToast(tt('No saved copy to restore.', 'مفيش نسخة محفوظة ترجع.'), 'info');
    const isAr = window.ui?.lang === 'ar';
    const when = backup.at ? new Date(backup.at).toLocaleString(isAr ? 'ar-EG' : 'en-GB') : '';
    const ok = await showConfirmDialog({
        title: isAr ? 'استرجاع الأسئلة المحذوفة' : 'Restore deleted questions',
        message: isAr
            ? `فيه نسخة محفوظة فيها ${count} سؤال (${when}). ترجعهم تاني؟`
            : `A saved copy holds ${count} questions (${when}). Put them back?`,
        confirmText: isAr ? 'رجّعهم' : 'Restore',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
    });
    if (!ok) return;
    showLoading();
    const data = DB.get();
    data.questions = backup.questions;
    data.questionsBackup = null;
    await DB.save(data);
    hideLoading();
    showToast(tt('Questions restored.', 'الأسئلة رجعت.'), 'success');
    renderBankList();
};

/* The toolbar shows the two ways back: the in-page undo right after a delete,
   and the copy the server kept of the last wipe. */
function renderBankRestoreBar() {
    const undoBtn = document.getElementById('btn-undo-delete-questions');
    if (undoBtn) undoBtn.classList.toggle('hidden', !lastBankSnapshot || !Object.keys(lastBankSnapshot).length);
    const restoreBtn = document.getElementById('btn-restore-questions');
    if (!restoreBtn) return;
    let backup = null;
    try { backup = DB.get()?.questionsBackup || null; } catch (e) { backup = null; }
    const count = backup && backup.questions ? Object.keys(backup.questions).length : 0;
    restoreBtn.classList.toggle('hidden', !count);
    if (count) {
        const isAr = window.ui?.lang === 'ar';
        restoreBtn.textContent = isAr ? `استرجاع ${count} سؤال محذوف` : `Restore ${count} deleted questions`;
    }
}

/* ========================================
   Question bank filters (search + category)
   ======================================== */
let bankQuestions = {};
const bankFilter = { q: '', type: 'all', grade: 'all' };
// 500 questions rendered at once is a 110,000px page and a slow phone. Show a
// page at a time and let her ask for more.
const BANK_PAGE = 50;
let bankShown = BANK_PAGE;

function bankMatches(q) {
    if (bankFilter.type !== 'all' && q?.type !== bankFilter.type) return false;
    if (bankFilter.grade !== 'all' && q?.gradeId !== bankFilter.grade) return false;
    const needle = bankFilter.q.trim().toLowerCase();
    if (!needle) return true;
    const hay = [q?.questionText, q?.correctAnswer, ...(q?.options || [])]
        .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(needle);
}

function renderBankCount(shown, total) {
    const el = document.getElementById('bank-count');
    if (!el) return;
    const isAr = window.ui?.lang === 'ar';
    const filtered = shown !== total;
    el.textContent = filtered
        ? (isAr ? `${shown} من ${total}` : `${shown} of ${total}`)
        : (isAr ? (shown === 1 ? 'سؤال واحد' : `${shown} سؤال`) : (shown === 1 ? '1 question' : `${shown} questions`));
}

window.onBankFilter = function () {
    bankFilter.q = document.getElementById('bank-search')?.value || '';
    bankFilter.type = document.getElementById('bank-type')?.value || 'all';
    bankFilter.grade = document.getElementById('bank-grade')?.value || 'all';
    bankShown = BANK_PAGE;
    renderBankList();
};

window.showMoreBank = function () {
    bankShown += BANK_PAGE;
    renderBankList();
};

function renderBankList() {
    const container = document.getElementById('questions-list-container');
    if (!container) return;
    // The snapshot listener can fire before the first server load, so fall back
    // to the loaded DB rather than showing an empty bank.
    const source = Object.keys(bankQuestions).length
        ? bankQuestions
        : ((typeof DB !== 'undefined' && DB.get()?.questions) || {});
    const all = Object.entries(source);
    const shown = all.filter(([, q]) => bankMatches(q));

    renderBankCount(shown.length, all.length);
    renderBankRestoreBar();

    if (!all.length) {
        container.innerHTML = `<p class="text-center text-muted py-40">${window.tt('No questions yet. Add some!', 'مفيش أسئلة لسه. أضف أسئلة.')}</p>`;
        return;
    }
    if (!shown.length) {
        container.innerHTML = `<p class="text-center text-muted py-40">${window.tt('No question matches this search.', 'مفيش سؤال مطابق للبحث ده.')}</p>`;
        return;
    }

    const visible = shown.slice(0, bankShown);
    let html = '<div class="questions-list">';
    visible.forEach(([qid, q]) => {
        html += `
            <div class="question-item">
                <div class="question-info">
                    <span class="tag type-${q.type}" style="margin-bottom:6px; display:inline-block;">${typeLabel(q.type)}</span>
                    ${q.gradeId ? `<span class="tag grade-tag" style="margin-bottom:6px; display:inline-block;">${escapeHTML(window.gradeLabel(q.gradeId) || q.gradeId)}</span>` : ''}
                    <strong class="en-text" style="display:block; margin-bottom:4px;">${escapeHTML(q.questionText)}${q.type === 'rewrite' && q.rewriteWord ? ` <span class="rw-word">(${escapeHTML(q.rewriteWord)})</span>` : ''}</strong>
                    <div class="en-text" style="font-size:0.8rem; color:var(--text-dim);">
                        <span class="q-mark q-mark-ok">${MARK_OK_SMALL}</span> ${escapeHTML(q.correctAnswer)}
                        ${q.options?.length ? ` · ${fmtCount(q.options.length, 'options', 'خيارات')}` : ''}
                    </div>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button class="btn btn-outline btn-sm" onclick="openQuestionEditor('${qid}')" data-en="Edit" data-ar="تعديل">Edit</button>
                    <button class="btn-delete" onclick="deleteQuestion('${qid}')" data-en="Delete" data-ar="حذف">Delete</button>
                </div>
            </div>`;
    });
    html += '</div>';
    if (shown.length > visible.length) {
        const left = shown.length - visible.length;
        html += `<button class="btn btn-outline w-100 mt-3" onclick="showMoreBank()">${
            window.tt(`Show ${Math.min(BANK_PAGE, left)} more (${left} left)`, `اعرض ${Math.min(BANK_PAGE, left)} كمان (فاضل ${left})`)
        }</button>`;
    }
    container.innerHTML = html;
    if (window.ui) ui.translate(container);
}

/* ========================================
   View & Delete Questions
   ======================================== */
window.loadQuestionsList = function () {
    const container = document.getElementById('questions-list-container');
    if (!container) return;
    container.innerHTML = '<div class="spinner" style="margin:40px auto;"></div>';

    // managedOn prevents duplicate listeners each time this tab is opened
    managedOn('bank:questions', 'questions', (snap) => {
        bankQuestions = snap.val() || {};
        renderBankList();
    });
};

/**
 * Edit one question in place. Saving rewrites the question in the bank only:
 * results that were already submitted keep their own answer sheet, so an edit
 * never rewrites history.
 */
window.openQuestionEditor = function (qid) {
    const isAr = window.ui?.lang === 'ar';
    const data = DB.get();
    const q = data.questions?.[qid];
    if (!q) return;

    const types = [
        ['grammar', isAr ? 'قواعد' : 'Grammar'],
        ['vocabulary', isAr ? 'مفردات' : 'Vocabulary'],
        ['sentence-ordering', isAr ? 'ترتيب الجملة' : 'Sentence order'],
        ['error-correction', isAr ? 'تصحيح الخطأ' : 'Error correction'],
        ['multiple-choice', isAr ? 'اختيار من متعدد' : 'Multiple choice'],
        ['word-box', isAr ? 'أكمل النص' : 'Complete the text'],
        ['rewrite', isAr ? 'إعادة صياغة' : 'Rewrite']
    ];
    const options = Array.isArray(q.options) ? [...q.options] : [];
    while (options.length < 4) options.push('');

    const host = document.getElementById('question-editor');
    if (!host) return;

    host.innerHTML = `
    <div class="feature-card mb-4" style="border-color:var(--primary);">
      <div class="flex-between mb-3">
        <h3 class="mb-0">${isAr ? 'تعديل السؤال' : 'Edit question'}</h3>
        <button class="btn btn-outline btn-sm" onclick="closeQuestionEditor()">${isAr ? 'إلغاء' : 'Cancel'}</button>
      </div>
      <div class="form-group">
        <label class="form-label" id="qe-text-label">${isAr ? 'نص السؤال' : 'Question text'}</label>
        <textarea id="qe-text" class="form-input" rows="2" dir="ltr" style="text-align:left">${escapeHTML(q.questionText || '')}</textarea>
      </div>
      <div class="row g-3">
        <div class="col-md-6">
          <label class="form-label">${isAr ? 'التصنيف' : 'Category'}</label>
          <select id="qe-type" class="form-input">
            ${types.map(([v, l]) => `<option value="${v}" ${q.type === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="col-md-6">
          <label class="form-label" id="qe-answer-label">${isAr ? 'الإجابة الصحيحة' : 'Correct answer'}</label>
          <input id="qe-answer" class="form-input" dir="ltr" style="text-align:left" value="${escapeHTML(q.correctAnswer || '')}">
        </div>
      </div>
      <div id="qe-options" class="row g-3 mt-1">
        ${options.map((opt, i) => `
          <div class="col-md-6">
            <label class="form-label">${isAr ? 'اختيار' : 'Option'} ${i + 1}</label>
            <input id="qe-opt-${i}" class="form-input" dir="ltr" value="${escapeHTML(opt)}">
          </div>`).join('')}
      </div>
      <div id="qe-rw" class="form-group mt-1 hidden">
        <label class="form-label">${isAr ? 'الكلمة اللي لازم تتحط في الإجابة' : 'The word the answer must use'}</label>
        <input id="qe-rw-word" class="form-input" dir="ltr" style="text-align:left" value="${escapeHTML(q.rewriteWord || '')}">
      </div>
      <div id="qe-wb" class="row g-3 mt-1 hidden">
        <div class="col-md-6">
          <label class="form-label">${isAr ? 'صندوق الكلمات (بينهم فاصلة)' : 'Word box (comma separated)'}</label>
          <input id="qe-wb-words" class="form-input" dir="ltr" style="text-align:left" value="${escapeHTML((Array.isArray(q.words) ? q.words : []).join(', '))}">
        </div>
        <div class="col-md-6">
          <label class="form-label">${isAr ? 'إجابات الفراغات بالترتيب' : 'Gap answers, in order'}</label>
          <input id="qe-wb-gaps" class="form-input" dir="ltr" style="text-align:left" value="${escapeHTML((Array.isArray(q.answers) ? q.answers : []).join(', '))}">
        </div>
      </div>
      <div id="qe-message" class="form-message"></div>
      <button class="btn btn-primary mt-3" onclick="saveQuestionEdit('${qid}')">${isAr ? 'حفظ التعديل' : 'Save changes'}</button>
    </div>`;
    /* Each type shows only the boxes it uses, and the two shared boxes say what
       they mean for it. */
    const typeSel = document.getElementById('qe-type');
    const syncEditType = () => {
        const t = typeSel.value;
        document.getElementById('qe-options')?.classList.toggle('hidden', t === 'rewrite' || t === 'word-box');
        document.getElementById('qe-rw')?.classList.toggle('hidden', t !== 'rewrite');
        document.getElementById('qe-wb')?.classList.toggle('hidden', t !== 'word-box');
        const textLabel = document.getElementById('qe-text-label');
        if (textLabel) {
            textLabel.textContent = t === 'rewrite'
                ? (isAr ? 'الجملة الأصلية' : 'The original sentence')
                : (t === 'word-box'
                    ? (isAr ? 'النص بفراغاته [1] لحد [4]' : 'The text, with gaps [1] to [4]')
                    : (isAr ? 'نص السؤال' : 'Question text'));
        }
        const answerLabel = document.getElementById('qe-answer-label');
        if (answerLabel) {
            answerLabel.textContent = t === 'rewrite'
                ? (isAr ? 'الإجابة الكاملة' : 'The full answer')
                : (isAr ? 'الإجابة الصحيحة' : 'Correct answer');
        }
        const answerBox = document.getElementById('qe-answer');
        if (answerBox) answerBox.disabled = t === 'word-box';
    };
    typeSel.addEventListener('change', syncEditType);
    syncEditType();
    host.scrollIntoView({ block: 'start', behavior: 'smooth' });
};

window.closeQuestionEditor = function () {
    const host = document.getElementById('question-editor');
    if (host) host.innerHTML = '';
};

window.saveQuestionEdit = async function (qid) {
    const isAr = window.ui?.lang === 'ar';
    const msg = document.getElementById('qe-message');
    const say = (t) => { if (msg) { msg.textContent = t; msg.className = 'form-message is-error'; } };

    const text = document.getElementById('qe-text').value.trim();
    const type = document.getElementById('qe-type').value;
    const answer = document.getElementById('qe-answer').value.trim();

    if (!text) return say(isAr ? 'اكتب نص السؤال.' : 'The question text is empty.');

    const data = DB.get();
    if (!data.questions?.[qid]) return say(isAr ? 'السؤال مش موجود.' : 'Question not found.');
    const record = { ...data.questions[qid], questionText: text, type };

    if (type === 'rewrite') {
        const word = (document.getElementById('qe-rw-word')?.value || '').trim();
        if (!answer) return say(isAr ? 'اكتب الإجابة الكاملة.' : 'The full answer is empty.');
        if (!word) return say(isAr ? 'اكتب الكلمة المطلوبة.' : 'The required word is empty.');
        record.rewriteWord = word;
        record.correctAnswer = answer;
        delete record.options;
    } else if (type === 'word-box') {
        const words = (document.getElementById('qe-wb-words')?.value || '').split(',').map((w) => w.trim()).filter(Boolean);
        const gaps = (document.getElementById('qe-wb-gaps')?.value || '').split(',').map((w) => w.trim()).filter(Boolean);
        if (words.length < 5) return say(isAr ? 'صندوق الكلمات لازم خمس كلمات.' : 'The word box needs five words.');
        if (gaps.length !== 4) return say(isAr ? 'اكتب الإجابات الأربعة بالترتيب.' : 'Write the four answers, in order.');
        if (gaps.some((w) => !words.includes(w))) {
            return say(isAr ? 'كل إجابة لازم تكون من كلمات الصندوق.' : 'Every answer must be one of the word box words.');
        }
        record.words = words;
        record.answers = gaps;
        record.correctAnswer = gaps.join('|');
        delete record.options;
    } else {
        const options = [0, 1, 2, 3].map((i) => document.getElementById(`qe-opt-${i}`).value.trim()).filter(Boolean);
        if (options.length !== 4 || new Set(options).size !== 4) {
            return say(isAr ? 'لازم أربع اختيارات مختلفة.' : 'Four different options are required.');
        }
        if (!options.includes(answer)) {
            return say(isAr ? 'الإجابة الصحيحة لازم تكون واحدة من الاختيارات.' : 'The correct answer must be one of the options.');
        }
        record.options = options;
        record.correctAnswer = answer;
    }
    data.questions[qid] = record;
    await DB.save(data);
    closeQuestionEditor();
    showToast(isAr ? 'تم حفظ تعديل السؤال.' : 'Question updated.', 'success');
    if (typeof loadQuestionsList === 'function') loadQuestionsList();
};

window.deleteQuestion = async function (qid) {
    const isAr = ui.lang === 'ar';
    const confirmed = await showConfirmDialog({
        title: isAr ? 'حذف السؤال' : 'Delete question',
        message: isAr
            ? 'هل أنت متأكد من حذف هذا السؤال؟ سيتم إزالته أيضاً من امتحان اليوم.'
            : 'Delete this question? It will also be removed from today\'s exam if selected.',
        confirmText: isAr ? 'حذف' : 'Delete',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
        danger: true
    });
    if (!confirmed) return;

    rtdb.ref(`questions/${qid}`).remove();
    showToast(isAr ? 'تم حذف السؤال' : 'Question deleted.', 'success');

    const data = DB.get();
    if (data.config && data.config.currentExamQuestions?.includes(qid)) {
        data.config.currentExamQuestions = data.config.currentExamQuestions.filter(id => id !== qid);
        DB.save(data);
    }
};

/* ========================================
   Students waiting for approval
   ======================================== */
function pendingStudents() {
    return Object.entries(DB.get().users?.students || {})
        .filter(([, s]) => s.status === 'pending')
        .map(([id, s]) => ({ id, ...s }))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function updatePendingBadge() {
    const list = pendingStudents();
    const badge = document.getElementById('pending-count');
    const inline = document.getElementById('pending-count-inline');
    const isAr = window.ui?.lang === 'ar';
    if (badge) {
        badge.textContent = String(list.length);
        badge.classList.toggle('hidden', list.length === 0);
    }
    if (inline) {
        inline.textContent = isAr
            ? (list.length === 1 ? 'طالب واحد' : `${list.length} طالب`)
            : (list.length === 1 ? '1 student' : `${list.length} students`);
    }
}

window.loadPendingStudents = function () {
    const host = document.getElementById('pending-list');
    updatePendingBadge();
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    const list = pendingStudents();

    if (!list.length) {
        host.innerHTML = `<p class="text-muted text-center py-40">${isAr
            ? 'مفيش حد مستني موافقة دلوقتي.'
            : 'Nobody is waiting for approval right now.'}</p>`;
        return;
    }

    host.innerHTML = `
        <div class="students-table-wrapper">
            <table class="students-table">
                <thead><tr>
                    <th>${isAr ? 'الاسم' : 'Name'}</th>
                    <th>${isAr ? 'البريد' : 'Email'}</th>
                    <th>${isAr ? 'الصف' : 'Grade'}</th>
                    <th>${isAr ? 'اتسجل' : 'Registered'}</th>
                    <th>${isAr ? 'القرار' : 'Decision'}</th>
                </tr></thead>
                <tbody>
                ${list.map((s) => `
                    <tr>
                        <td><div style="display:flex;align-items:center;gap:10px;">${avatarHTML(s, 32)}<span>${escapeHTML(displayName(s))}</span></div></td>
                        <td><span class="ltr-inline">${escapeHTML(s.email || '')}</span></td>
                        <td>${s.gradeId ? `<span class="tag">${escapeHTML(window.gradeLabel(s.gradeId))}</span>` : '—'}</td>
                        <td>${s.createdAt ? new Date(s.createdAt).toLocaleDateString(isAr ? 'ar-EG' : 'en-GB') : '—'}</td>
                        <td class="cell-actions">
                            <div class="student-actions">
                                <button class="btn btn-primary btn-sm btn-nowrap" onclick="approveStudent('${s.id}')"
                                    data-en="Approve" data-ar="قبول">Approve</button>
                                <button class="btn-delete btn-sm btn-nowrap" onclick="rejectStudent('${s.id}')"
                                    data-en="Reject" data-ar="رفض">Reject</button>
                            </div>
                        </td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
    if (window.ui) ui.translate(host);
};

window.approveStudent = async function (sid) {
    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;
    showLoading();
    try {
        data.users.students[sid] = { ...student, status: 'active', approvedAt: Date.now() };
        await DB.save(data);
        hideLoading();
        showToast(tt(`Approved ${displayName(student)}.`, `تم قبول ${displayName(student)}.`), 'success');
        updatePendingBadge();
        loadPendingStudents();
        loadStudentsList();
    } catch (e) {
        hideLoading();
        showToast(tt('Could not approve the student.', 'تعذّر قبول الطالب.'), 'error');
    }
};

window.rejectStudent = async function (sid) {
    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;
    const isAr = window.ui?.lang === 'ar';
    const ok = await showConfirmDialog({
        title: isAr ? 'رفض الطالب' : 'Reject student',
        message: isAr
            ? `رفض ${displayName(student)}؟ الحساب هيتشال من عندك، والإيميل ده مش هينفع يعمل حساب تاني.`
            : `Reject ${displayName(student)}? The account is removed from your side, and this email cannot register again.`,
        confirmText: isAr ? 'رفض' : 'Reject',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
        danger: true
    });
    if (!ok) return;

    showLoading();
    try {
        const email = (student.email || '').toLowerCase();
        delete data.users.students[sid];
        if (data.dailyResults) delete data.dailyResults[sid];
        data.removedStudentIds = [sid];
        if (email) data.blockedStudentEmails = [email];
        await DB.save(data);
        delete data.removedStudentIds;
        delete data.blockedStudentEmails;
        // Pull the server's copy back: a local copy that still holds the deleted
        // student would push it back in on the next save.
        await DB.reloadFromServer();
        hideLoading();
        showToast(tt('Registration rejected.', 'تم رفض التسجيل.'), 'success');
        updatePendingBadge();
        loadPendingStudents();
    } catch (e) {
        hideLoading();
        showToast(tt('Could not reject the student.', 'تعذّر رفض الطالب.'), 'error');
    }
};

// The teacher can add a student herself; that account is approved from the start.
function bindAddStudentForm() {
    const form = document.getElementById('add-student-form');
    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('new-student-name')?.value.trim();
        const nameEn = document.getElementById('new-student-name-en')?.value.trim() || '';
        const email = document.getElementById('new-student-email')?.value.trim();
        const password = document.getElementById('new-student-password')?.value;
        const gradeId = document.getElementById('new-student-grade')?.value || '';
        if (!name || !email || !password) {
            return showToast(tt('Fill in name, email and password.', 'املأ الاسم والبريد وكلمة المرور.'), 'error');
        }
        const btn = form.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        showLoading();
        try {
            const res = await fetch('/api/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'create-student', name, nameEn, email, password, gradeId })
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                hideLoading();
                if (btn) btn.disabled = false;
                return showToast(body.error || tt('Could not add the student.', 'تعذّر إضافة الطالب.'), 'error');
            }
            await DB.reloadFromServer();
            hideLoading();
            if (btn) btn.disabled = false;
            form.reset();
            showToast(tt(`${name} added.`, `تمت إضافة ${name}.`), 'success');
            loadStudentsList();
            updatePendingBadge();
        } catch (err) {
            hideLoading();
            if (btn) btn.disabled = false;
            showToast(tt('Could not add the student.', 'تعذّر إضافة الطالب.'), 'error');
        }
    });
}

/* ========================================
   Ranking by day + calendar (teacher view)
   ======================================== */
const rankingState = { range: 'today', date: null, month: null, grade: 'all' };

function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function rankingDates() {
    // Every date that has at least one result.
    const results = DB.get().dailyResults || {};
    const set = new Set();
    Object.values(results).forEach((byDate) => Object.keys(byDate || {}).forEach((d) => set.add(d)));
    return [...set].sort();
}

/* Ranking can be read per grade, so a first-prep student is never compared
 * with a third-prep one. A result counts in the grade of the exam it was sat
 * under, even after the student moves up a year. */
function gradeMatches(uid, result) {
    const wanted = rankingState.grade;
    if (!wanted || wanted === 'all') return true;
    return window.resultGrade(uid, result) === wanted;
}

function syncGradeFilter() {
    const sel = document.getElementById('ranking-grade');
    if (!sel) return;
    const isAr = window.ui?.lang === 'ar';
    const wanted = window.gradeOptions(rankingState.grade, { allLabel: isAr ? 'كل الصفوف' : 'All grades' });
    if (sel.innerHTML !== wanted) sel.innerHTML = wanted;
    if (sel.value !== rankingState.grade) sel.value = rankingState.grade;
}

window.setRankingGrade = function (value) {
    rankingState.grade = value || 'all';
    if (rankingState.range === 'all') { renderAllTimeRanking(); renderCalendar(); syncGradeFilter(); return; }
    renderRanking();
};

function dayRows(date) {
    const data = DB.get();
    const results = data.dailyResults || {};
    const students = data.users?.students || {};
    const rows = [];
    Object.entries(results).forEach(([uid, byDate]) => {
        const r = byDate?.[date];
        if (!r) return;
        if (!students[uid]) return; // a result left behind by a deleted account is not a person
        if (students[uid].status === 'pending') return;
        if (!gradeMatches(uid, r)) return;
        rows.push({
            uid,
            name: displayName(students[uid] || { name: '—' }),
            score: Number(r.score) || 0,
            total: Number(r.total) || 0,
            points: Number(students[uid]?.totalScore) || 0
        });
    });
    return rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// A range of dates ("this week") ranks on the total of those days.
function rangeRows(dates) {
    const data = DB.get();
    const results = data.dailyResults || {};
    const students = data.users?.students || {};
    const acc = {};
    dates.forEach((date) => {
        Object.entries(results).forEach(([uid, byDate]) => {
            const r = byDate?.[date];
            if (!r) return;
            if (!gradeMatches(uid, r)) return;
            if (!acc[uid]) acc[uid] = { uid, name: displayName(students[uid] || { name: '—' }), score: 0, total: 0, days: 0 };
            acc[uid].score += Number(r.score) || 0;
            acc[uid].total += Number(r.total) || 0;
            acc[uid].days += 1;
        });
    });
    return Object.values(acc).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function rankingRows(date) {
    if (rankingState.range === 'week') {
        const today = new Date();
        const dates = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(today);
            d.setDate(today.getDate() - i);
            dates.push(isoDate(d));
        }
        return rangeRows(dates);
    }
    return dayRows(date);
}

function renderRankingSummary(date) {
    const host = document.getElementById('ranking-summary');
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    const rows = rankingRows(date);
    const count = rows.length;
    const avg = count ? (rows.reduce((s, r) => s + r.score, 0) / count) : 0;
    const top = rows[0];

    host.innerHTML = `
        <div class="ranking-cards">
            <div class="ranking-card">
                <span class="ranking-card-label">${isAr
                    ? (rankingState.range === 'week' ? 'اللي سلّموا هذا الأسبوع' : 'اللي سلّموا')
                    : (rankingState.range === 'week' ? 'Submitted this week' : 'Submitted')}</span>
                <span class="ranking-card-value">${count}</span>
            </div>
            <div class="ranking-card">
                <span class="ranking-card-label">${isAr ? 'متوسط الدرجات' : 'Average score'}</span>
                <span class="ranking-card-value">${count ? avg.toFixed(1) : '—'}</span>
            </div>
            <div class="ranking-card ranking-card-top">
                <span class="ranking-card-label">${isAr
                    ? (rankingState.range === 'week' ? 'الأول في الأسبوع' : 'الأول في اليوم')
                    : (rankingState.range === 'week' ? 'First this week' : 'First that day')}</span>
                <span class="ranking-card-value">${top ? escapeHTML(top.name) : (isAr ? 'محدش' : 'Nobody')}</span>
                <span class="ranking-card-sub">${top
                    ? (rankingState.range === 'week'
                        ? `${top.score}/${top.total} · ${top.days} ${isAr ? 'أيام' : 'days'}`
                        : `${top.score}/${top.total} · ${fmtPoints(top.points)}`)
                    : ''}</span>
            </div>
        </div>`;
}

function renderRankingTable(date) {
    const host = document.getElementById('ranking-table');
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    const rows = rankingRows(date);
    if (!rows.length) {
        host.innerHTML = `<p class="text-muted text-center py-40">${isAr ? 'مفيش نتائج في اليوم ده.' : 'No results on this day.'}</p>`;
        return;
    }
    host.innerHTML = `
        <div class="students-table-wrapper">
            <table class="students-table">
                <thead><tr>
                    <th>#</th>
                    <th>${isAr ? 'الطالب' : 'Student'}</th>
                    <th>${isAr ? 'درجة اليوم' : 'Score'}</th>
                    <th>${rankingState.range === 'week' ? (isAr ? 'أيام المشاركة' : 'Days') : (isAr ? 'النقاط الكلية' : 'Total points')}</th>
                </tr></thead>
                <tbody>
                ${rows.map((r, i) => `
                    <tr class="${i === 0 ? 'ranking-winner' : ''}">
                        <td>${i + 1}</td>
                        <td>${escapeHTML(r.name)}</td>
                        <td><strong style="color:var(--primary);">${r.score}/${r.total}</strong></td>
                        <td>${rankingState.range === 'week' ? `${r.days} ${isAr ? 'أيام' : 'days'}` : fmtPoints(r.points)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
}

function renderCalendar() {
    const host = document.getElementById('calendar-grid');
    const title = document.getElementById('calendar-title');
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    if (!rankingState.month) {
        const d = new Date();
        rankingState.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }
    const [y, m] = rankingState.month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const startWeekday = first.getDay(); // 0 = Sunday

    const monthLabel = first.toLocaleDateString(isAr ? 'ar-EG' : 'en-GB', { month: 'long', year: 'numeric' });
    if (title) title.textContent = monthLabel;

    const weekdays = isAr
        ? ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت']
        : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    let html = weekdays.map((w) => `<div class="calendar-weekday">${w}</div>`).join('');
    for (let i = 0; i < startWeekday; i++) html += '<div class="calendar-cell is-empty"></div>';

    for (let day = 1; day <= daysInMonth; day++) {
        const date = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const rows = dayRows(date);
        const winner = rows[0];
        const active = rankingState.date === date ? ' is-active' : '';
        html += `
            <button type="button" class="calendar-cell${active}" onclick="setRankingDate('${date}')">
                <span class="calendar-day">${day}</span>
                ${rows.length ? `<span class="calendar-count">${rows.length}</span>
                <span class="calendar-winner">${escapeHTML(winner.name.split(' ')[0])}</span>` : ''}
            </button>`;
    }
    host.innerHTML = html;
}

function renderRanking() {
    const date = rankingState.date || getTodayString();
    syncGradeFilter();
    renderRankingSummary(date);
    renderRankingTable(date);
    renderCalendar();
    document.querySelectorAll('.ranking-range').forEach((b) => {
        b.classList.toggle('active', b.dataset.range === rankingState.range);
    });
    const input = document.getElementById('ranking-date');
    if (input && input.value !== date) input.value = date;
}

window.setRankingDate = function (date) {
    if (!date) return;
    rankingState.date = date;
    rankingState.range = 'day';
    rankingState.month = date.slice(0, 7);
    renderRanking();
};

window.setRankingRange = function (range) {
    rankingState.range = range;
    const today = getTodayString();
    if (range === 'today') rankingState.date = today;
    if (range === 'week') {
        rankingState.date = today;
    }
    if (range === 'all') {
        // "All time" ranks on total points, not one day.
        rankingState.date = today;
        renderAllTimeRanking();
        renderCalendar();
        document.querySelectorAll('.ranking-range').forEach((b) => b.classList.toggle('active', b.dataset.range === 'all'));
        return;
    }
    renderRanking();
};

function renderAllTimeRanking() {
    const data = DB.get();
    const students = data.users?.students || {};
    syncGradeFilter();
    const rows = Object.values(students)
        .filter((s) => s.status !== 'pending')
        .filter((s) => rankingState.grade === 'all' || (s.gradeId || '') === rankingState.grade)
        .map((s) => ({ name: displayName(s), points: Number(s.totalScore) || 0 }))
        .filter((r) => r.points > 0)
        .sort((a, b) => b.points - a.points);
    const isAr = window.ui?.lang === 'ar';
    const summary = document.getElementById('ranking-summary');
    if (summary) {
        summary.innerHTML = `
            <div class="ranking-cards">
                <div class="ranking-card">
                    <span class="ranking-card-label">${isAr ? 'طلاب عندهم نقاط' : 'Students with points'}</span>
                    <span class="ranking-card-value">${rows.length}</span>
                </div>
                <div class="ranking-card ranking-card-top">
                    <span class="ranking-card-label">${isAr ? 'الأول في الفصل' : 'Top of the class'}</span>
                    <span class="ranking-card-value">${rows[0] ? escapeHTML(rows[0].name) : '—'}</span>
                    <span class="ranking-card-sub">${rows[0] ? fmtPoints(rows[0].points) : ''}</span>
                </div>
            </div>`;
    }
    const host = document.getElementById('ranking-table');
    if (host) {
        host.innerHTML = rows.length ? `
            <div class="students-table-wrapper">
                <table class="students-table">
                    <thead><tr><th>#</th><th>${isAr ? 'الطالب' : 'Student'}</th><th>${isAr ? 'النقاط الكلية' : 'Total points'}</th></tr></thead>
                    <tbody>${rows.map((r, i) => `<tr class="${i === 0 ? 'ranking-winner' : ''}"><td>${i + 1}</td><td>${escapeHTML(r.name)}</td><td><strong style="color:var(--primary);">${fmtPoints(r.points)}</strong></td></tr>`).join('')}</tbody>
                </table>
            </div>` : `<p class="text-muted text-center py-40">${isAr ? 'مفيش نقاط لسه.' : 'No points yet.'}</p>`;
    }
}

window.shiftCalendarMonth = function (delta) {
    const base = rankingState.month ? new Date(`${rankingState.month}-01T00:00:00`) : new Date();
    base.setMonth(base.getMonth() + delta);
    rankingState.month = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}`;
    renderCalendar();
};

window.loadRanking = function () {
    rankingState.date = rankingState.date || getTodayString();
    renderRanking();
};

/* ========================================
   Students Performance
   ======================================== */
function loadStudentsList() {
    const container = document.getElementById('students-list-container');
    if (!container) return;
    container.innerHTML = '<div class="spinner" style="margin:40px auto;"></div>';

    // managedOn prevents duplicate listeners each time this tab is opened
    managedOn('list:students', 'users/students', async (snap) => {
        if (!snap.exists()) {
            container.innerHTML = `<p class="text-center text-muted py-40">${window.tt('No students registered yet.', 'لا يوجد طلاب مسجلون بعد.')}</p>`;
            return;
        }
        const resultsSnap = await rtdb.ref('dailyResults').once('value');
        const results = resultsSnap.val() || {};

        let html = `
            <div class="students-table-wrapper">
                <table class="students-table">
                    <thead>
                        <tr>
                            <th>#</th>
                            <th data-en="Name" data-ar="الاسم">Name</th>
                            <th data-en="Email" data-ar="البريد">Email</th>
                            <th data-en="Grade" data-ar="الصف">Grade</th>
                            <th data-en="Total Score" data-ar="النقاط الكلية">Total Score</th>
                            <th data-en="Last 5 Quizzes" data-ar="آخر 5 اختبارات">Last 5 Quizzes</th>
                            <th data-en="Answers" data-ar="الأجوبة">Answers</th>
                        </tr>
                    </thead>
                    <tbody>`;
        let i = 1;
        snap.forEach(child => {
            const s = child.val();
            if (s?.status === 'pending') return; // they belong in the approval list
            const sid = child.key;
            const sResults = results[sid] || {};
            const recent = Object.values(sResults)
                .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
                .slice(0, 5)
                .map(r => `<span class="tag" style="font-size:0.7rem;">${r.score}/${r.total || 5}</span>`)
                .join(' ');
            html += `
                <tr>
                    <td style="color:var(--text-dim);">${i++}</td>
                    <td>
                        <div style="display:flex; align-items:center; gap:10px;">
                            ${avatarHTML(s, 34)}
                            <span>${escapeHTML(displayName(s))}${s.suspended ? ` <span class="tag tag-suspended">${window.ui?.lang === 'ar' ? 'موقوف' : 'Suspended'}</span>` : ''}</span>
                        </div>
                    </td>
                    <td style="color:var(--text-dim); font-size:0.85rem;"><span class="ltr-inline">${escapeHTML(s.email)}</span></td>
                    <td>
                        <select class="form-input" style="min-width:130px; padding:6px 8px; font-size:0.85rem;"
                            onchange="changeStudentGrade('${sid}', this.value)">
                            ${window.gradeOptions(s.gradeId || '', {})}
                        </select>
                    </td>
                    <td><strong style="color:var(--primary);">${s.totalScore || 0}</strong></td>
                    <td>${recent || `<span class="text-muted">${window.tt('No activity', 'لا يوجد نشاط')}</span>`}</td>
                    <td class="cell-actions">
                        <div class="student-actions">
                            <button class="btn btn-outline btn-sm btn-nowrap" onclick="openStudentReview('${sid}')"
                                data-en="Review" data-ar="مراجعة">Review</button>
                            <button class="btn btn-outline btn-sm btn-nowrap" onclick="toggleStudentSuspended('${sid}')"
                                data-en="${s.suspended ? 'Resume' : 'Suspend'}" data-ar="${s.suspended ? 'إرجاع' : 'إيقاف'}">${s.suspended ? 'Resume' : 'Suspend'}</button>
                            <button class="btn-delete btn-sm btn-nowrap" onclick="deleteStudent('${sid}')"
                                data-en="Delete" data-ar="حذف">Delete</button>
                        </div>
                    </td>
                </tr>`;
        });
        container.innerHTML = html + '</tbody></table></div>';
        if (window.ui) ui.translate(container);
    });
}

/* ========================================
   Suspend / resume / delete a student
   ======================================== */
/* Moving a student up a year changes which exam they see next. It does not
 * rewrite history: every saved result keeps the grade it was sat in. */
window.changeStudentGrade = async function (sid, gid) {
    const isAr = window.ui?.lang === 'ar';
    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;
    if (!window.getGrades().some((g) => g.id === gid)) return;
    if ((student.gradeId || '') === gid) return;
    const from = window.gradeLabel(student.gradeId) || (isAr ? 'بدون صف' : 'no grade');
    const to = window.gradeLabel(gid);
    showLoading();
    try {
        student.gradeId = gid;
        await DB.save(data);
        await DB.reloadFromServer();
        hideLoading();
        showToast(tt(
            `${displayName(student)} moved from ${from} to ${to}. Past results stay in the grade they were sat in.`,
            `تم نقل ${displayName(student)} من ${from} إلى ${to}. النتائج القديمة فضلت في صفها.`
        ), 'success');
        loadStudentsList();
        updateAttendanceReport();
    } catch (e) {
        hideLoading();
        showToast(tt('Could not change the grade.', 'تعذّر تغيير الصف.'), 'error');
    }
};

window.toggleStudentSuspended = async function (sid) {
    const isAr = window.ui?.lang === 'ar';
    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;
    const next = !student.suspended;
    if (next) {
        const ok = await showConfirmDialog({
            title: isAr ? 'إيقاف الطالب' : 'Suspend student',
            message: isAr
                ? `إيقاف ${displayName(student)}؟ مش هيقدر يدخل، ودرجاته القديمة تفضل ظاهرة عندك.`
                : `Suspend ${displayName(student)}? They will not be able to sign in, and their past results stay visible to you.`,
            confirmText: isAr ? 'إيقاف' : 'Suspend',
            cancelText: isAr ? 'إلغاء' : 'Cancel',
            danger: true
        });
        if (!ok) return;
    }
    showLoading();
    try {
        data.users.students[sid].suspended = next;
        data.users.students[sid].suspendedAt = next ? Date.now() : null;
        await DB.save(data);
        hideLoading();
        showToast(next
            ? tt('Student suspended.', 'تم إيقاف الطالب.')
            : tt('Student resumed.', 'تم إرجاع الطالب.'), 'success');
        loadStudentsList();
    } catch (e) {
        hideLoading();
        showToast(tt('Could not change the student.', 'تعذّر تعديل حالة الطالب.'), 'error');
    }
};

window.deleteStudent = async function (sid) {
    const isAr = window.ui?.lang === 'ar';
    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;
    const name = displayName(student);
    const ok = await showConfirmDialog({
        title: isAr ? 'حذف الطالب نهائياً' : 'Delete student permanently',
        message: isAr
            ? `حذف ${name} نهائياً؟ الحساب وكل نتائجه هيتشالوا، ومش هينفع نرجّعهم.`
            : `Delete ${name} permanently? The account and every result of theirs are removed, and this cannot be undone.`,
        confirmText: isAr ? 'حذف نهائي' : 'Delete permanently',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
        danger: true
    });
    if (!ok) return;

    showLoading();
    try {
        delete data.users.students[sid];
        if (data.dailyResults) delete data.dailyResults[sid];
        data.removedStudentIds = [sid];
        await DB.save(data);
        delete data.removedStudentIds;
        await DB.reloadFromServer();
        hideLoading();
        showToast(tt('Student deleted.', 'تم حذف الطالب.'), 'success');
        loadStudentsList();
    } catch (e) {
        hideLoading();
        showToast(tt('Could not delete the student.', 'تعذّر حذف الطالب.'), 'error');
    }
};

/* ========================================
   Per-student review
   ======================================== */
let reviewState = { sid: null, date: null };

window.openStudentReview = async function (sid) {
    const isAr = window.ui?.lang === 'ar';
    const host = document.getElementById('student-review');
    if (!host) return;

    const data = DB.get();
    const student = data.users?.students?.[sid];
    if (!student) return;

    const results = (data.dailyResults || {})[sid] || {};
    const dates = Object.keys(results).sort().reverse();
    if (!dates.length) {
        host.innerHTML = `<div class="feature-card mb-4"><p class="text-muted" style="margin:0;">${isAr
            ? `مفيش امتحانات مسلّمة لـ ${escapeHTML(student.name)} لسه.`
            : `${escapeHTML(student.name)} has not submitted an exam yet.`}</p></div>`;
        host.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
    }

    if (reviewState.sid !== sid || !dates.includes(reviewState.date)) {
        reviewState = { sid, date: dates[0] };
    }
    const exam = results[reviewState.date] || {};
    const answers = Array.isArray(exam.answers) ? exam.answers : [];

    // Per-category accuracy for this exam.
    const byType = {};
    answers.forEach((a) => {
        const t = a.type || 'other';
        byType[t] = byType[t] || { right: 0, total: 0 };
        byType[t].total += 1;
        if (a.ok) byType[t].right += 1;
    });
    const typeRows = Object.entries(byType).map(([t, v]) => {
        const pct = Math.round((v.right / v.total) * 100);
        return `<div class="review-cat">
            <div class="review-cat-head">
                <span>${typeLabel(t)}</span>
                <span>${isAr ? `${v.right} من ${v.total}` : `${v.right} of ${v.total}`} · ${pct}%</span>
            </div>
            <div class="review-cat-bar"><span style="width:${pct}%"></span></div>
        </div>`;
    }).join('');

    const questionRows = answers.map((a, i) => `
        <div class="review-q-row ${a.ok ? 'is-ok' : 'is-bad'}">
            <div class="review-q-head">
                <span class="tag type-${a.type}">${typeLabel(a.type)}</span>
                <span class="review-q-mark">${a.ok ? (isAr ? 'صح' : 'Correct') : (isAr ? 'غلط' : 'Wrong')}</span>
            </div>
            <div class="en-text review-q-text">${escapeHTML(a.questionText)}</div>
            <div class="review-q-line">
                <span class="review-q-label">${isAr ? 'إجابته' : 'Answered'}</span>
                <span class="en-text ${a.ok ? 'review-ok' : 'review-bad'}">${escapeHTML(a.chosen || (isAr ? 'مفيش إجابة' : 'No answer'))}</span>
            </div>
            ${a.ok ? '' : `<div class="review-q-line">
                <span class="review-q-label">${isAr ? 'الصح' : 'Correct'}</span>
                <span class="en-text review-ok">${escapeHTML(a.correct || '')}</span>
            </div>`}
        </div>`).join('');

    const dateButtons = dates.slice(0, 12).map((d) => {
        const r = results[d] || {};
        const active = d === reviewState.date ? ' active' : '';
        return `<button class="review-date${active}" onclick="selectReviewDate('${sid}','${d}')">
            <span dir="ltr">${d}</span><span class="review-date-score">${r.score}/${r.total || 5}</span>
        </button>`;
    }).join('');

    host.innerHTML = `
    <div class="feature-card mb-4">
      <div class="flex-between mb-3 flex-wrap gap-2">
        <h3 class="mb-0">${isAr ? 'مراجعة إجابات' : 'Answer review'} · ${escapeHTML(student.name)}</h3>
        <button class="btn btn-outline btn-sm" onclick="closeStudentReview()">${isAr ? 'إغلاق' : 'Close'}</button>
      </div>
      <div class="review-dates">${dateButtons}</div>
      <div class="review-summary">
        <span class="tag">${isAr ? `النتيجة ${exam.score} من ${exam.total || 5}` : `Score ${exam.score} of ${exam.total || 5}`}</span>
      </div>
      ${answers.length ? `<div class="review-cats">${typeRows}</div>` : `<p class="text-muted">${isAr
        ? 'الامتحان ده اتسلّم قبل ما نبدأ نحفظ الأجوبة، فمفيش تفاصيل للسؤال. النتيجة محفوظة، والامتحانات الجديدة هتظهر بالتفصيل.'
        : 'This exam was submitted before answer sheets were stored, so there is no per-question detail. The score is kept, and new exams show in full.'}</p>`}
      <div class="review-questions">${questionRows}</div>
    </div>`;
    host.scrollIntoView({ block: 'start', behavior: 'smooth' });
};

window.selectReviewDate = function (sid, date) {
    reviewState = { sid, date };
    openStudentReview(sid);
};

window.closeStudentReview = function () {
    const host = document.getElementById('student-review');
    if (host) host.innerHTML = '';
};

/* ========================================
   Exam Builder (Admin chooses questions)
   ======================================== */
/**
 * Read-only preview of the exam that is published for today. Teacher-only: it
 * renders inside the teacher panel and shows the correct answer, so it is never
 * reachable from the student pages.
 */
/**
 * Greets the signed-in teacher by the name on her account, with the blessing
 * the owner asked for. The name comes from the account, never hard-coded.
 */
/* ========================================
   Teacher profile (photo + two names)
   ======================================== */
let teacherProfileDraft = {};

function renderTeacherProfileCard(user) {
    const host = document.getElementById('teacher-avatar-preview');
    if (host) host.innerHTML = avatarHTML(user, 96);
    const ar = document.getElementById('teacher-name-ar');
    if (ar) ar.value = user?.nameAr || '';
    const en = document.getElementById('teacher-name-en');
    if (en) en.value = user?.nameEn || user?.name || '';
}

window.changeTeacherPhoto = async function (presetUrl) {
    const url = presetUrl || await pickProfilePhoto();
    if (!url) return;
    teacherProfileDraft.photo = url;
    const host = document.getElementById('teacher-avatar-preview');
    if (host) {
        host.innerHTML = `<img class="avatar-circle avatar-photo" src="${url}" width="96" height="96"
            style="width:96px;height:96px;object-fit:cover;">`;
    }
};

window.removeTeacherPhoto = function () {
    teacherProfileDraft.photo = null;
    const host = document.getElementById('teacher-avatar-preview');
    if (host) host.innerHTML = avatarHTML({ ...currentTeacher, photo: null }, 96);
};

window.saveTeacherProfile = async function () {
    const nameAr = (document.getElementById('teacher-name-ar')?.value || '').trim();
    const nameEn = (document.getElementById('teacher-name-en')?.value || '').trim();
    if (!nameAr && !nameEn) {
        return showToast(tt('Write at least one name.', 'اكتب اسم واحد على الأقل.'), 'error');
    }
    showLoading();
    try {
        const patch = { nameAr, nameEn };
        if (teacherProfileDraft.photo !== undefined) patch.photo = teacherProfileDraft.photo;
        await rtdb.ref(`users/admins/${currentTeacher.id}`).update(patch);
        currentTeacher = { ...currentTeacher, ...patch, name: nameEn || nameAr };
        if (teacherProfileDraft.photo === null) currentTeacher.photo = null;
        teacherProfileDraft = {};
        renderTeacherProfileCard(currentTeacher);
        renderTeacherWelcome(currentTeacher);
        const navName = document.getElementById('nav-user-name');
        if (navName) navName.textContent = displayName(currentTeacher);
        const navAvatar = document.getElementById('nav-avatar');
        if (navAvatar) navAvatar.innerHTML = avatarHTML(currentTeacher, 32);
        hideLoading();
        showToast(tt('Profile saved.', 'تم حفظ الملف الشخصي.'), 'success');
    } catch (e) {
        hideLoading();
        showToast(tt('Could not save the profile.', 'تعذّر حفظ الملف الشخصي.'), 'error');
    }
};

function renderTeacherWelcome(user) {
    const host = document.getElementById('teacher-welcome');
    if (!host) return;

    const isAr = window.ui?.lang === 'ar';
    const rawName = String(displayName(user, isAr ? 'ar' : 'en') || '').trim();
    // Drop an honorific so the greeting reads naturally: "Ms Jane Doe" -> "Jane Doe".
    const name = rawName.replace(/^(ms|mrs|mr|miss|dr|أ\.?|د\.?)\s+/i, '').trim() || rawName;
    if (!name) {
        host.textContent = '';
        return;
    }

    host.textContent = isAr
        ? `أهلًا ${name}، ربنا يبارك في عمرك ووقتك وينفع بيكي.`
        : `Welcome, ${name}. May God bless your life and your time, and make you a benefit to others.`;
    host.setAttribute('dir', isAr ? 'rtl' : 'ltr');
}

/* The preview has its own grade selector: he can walk the grades one after
 * another without going back through the builder. What it shows is what that
 * grade actually receives right now - the paper she published, or the auto
 * daily paper when she has not published one - and it says which it is. */
let previewGradeSelection = null;

function previewGrade() {
    const sel = document.getElementById('preview-grade-select');
    const grades = window.getGrades();
    const id = sel?.value || previewGradeSelection || examGrade() || grades[0]?.id || '';
    previewGradeSelection = id;
    return id;
}

window.onPreviewGradeChange = function () {
    previewGradeSelection = document.getElementById('preview-grade-select')?.value || previewGradeSelection;
    renderExamPreview();
};

async function renderExamPreview() {
    const host = document.getElementById('exam-preview');
    if (!host) return;

    const isAr = window.ui?.lang === 'ar';
    const gid = previewGrade();
    const gradeName = window.gradeLabel(gid);
    const meta = document.getElementById('exam-preview-meta');

    const published = window.examForGrade(gid);
    let list = [];
    let source = published ? 'published' : 'auto';
    let minutes = null;

    if (published) {
        const allQuestions = DB.get().questions || {};
        list = published.questionIds.map((id) => (allQuestions[id] ? { id, ...allQuestions[id] } : null)).filter(Boolean);
        minutes = Number(published.durationMinutes) || window.examDurationMinutes(gid);
    } else {
        // The same function the student page calls, so this is the paper they
        // really get rather than a preview of the builder's draft.
        try {
            list = await getOrGenerateDailyExam(gid);
        } catch (e) {
            list = [];
        }
        minutes = window.examDurationMinutes(gid);
    }

    const sourceLabel = source === 'published'
        ? (isAr ? 'امتحان منشور' : 'published paper')
        : (isAr ? 'تلقائي النهاردة' : 'auto today');
    if (meta) {
        meta.textContent = `${gradeName} · ${sourceLabel} · ${list.length} ${isAr ? 'أسئلة' : 'questions'} · ${minutes} ${isAr ? 'دقيقة' : 'min'}`;
    }

    if (!list.length) {
        host.innerHTML = `<p class="text-muted" style="margin:0;">${isAr
            ? 'مفيش أسئلة في بنك الأسئلة لسه، فمفيش امتحان يتعرض.'
            : 'The question bank is empty, so there is no paper to show.'}</p>`;
        return;
    }

    const banner = `<div class="preview-source ${source === 'published' ? 'is-published' : 'is-auto'}">
        ${source === 'published'
            ? (isAr ? 'دي الأسئلة اللي نشرتيها للصف ده النهاردة.' : 'This is the paper you published for this grade today.')
            : (isAr ? 'مفيش امتحان منشور للصف ده النهاردة، فدي الأسئلة التلقائية اللي طلابه بيستلموها.' : 'No paper is published for this grade today, so this is the auto paper its students receive.')}
    </div>`;

    host.innerHTML = banner + list.map((q, index) => {
        const options = Array.isArray(q.options) ? q.options : [];
        const items = options.map((option) => {
            const correct = option === q.correctAnswer;
            return `<li class="${correct ? 'is-correct' : ''}">
                <span class="en-text">${escapeHTML(option)}</span>
                ${correct ? `<span class="preview-answer-tag">${isAr ? 'الإجابة الصحيحة' : 'Correct answer'}</span>` : ''}
            </li>`;
        }).join('');
        /* The preview shows each type the way the student meets it, plus the
           key the teacher needs: a rewrite question reads like the sheet (the
           sentence, the word in brackets at the end of the line, a line to
           write on), and a complete-the-text shows its word box and gaps. */
        let bodyHTML;
        if (q.type === 'rewrite') {
            bodyHTML = `
                <div class="rw-line">
                    <span class="rw-original">${escapeHTML(q.questionText || '')}</span>
                    <span class="rw-word">(${escapeHTML(q.rewriteWord || '')})</span>
                </div>
                <div class="rw-answer"></div>
                <div class="preview-key">${isAr ? 'الإجابة الكاملة' : 'Full answer'}:
                    <span class="en-text">${escapeHTML(q.correctAnswer || '')}</span></div>`;
        } else if (q.type === 'word-box') {
            const words = Array.isArray(q.words) ? q.words : [];
            const gapAnswers = Array.isArray(q.answers) ? q.answers : [];
            bodyHTML = `
                <div class="preview-q-text en-text">${escapeHTML(q.questionText || '')}</div>
                ${words.length ? `<div class="preview-key">${isAr ? 'صندوق الكلمات' : 'Word box'}:
                    <span class="en-text">${escapeHTML(words.join(', '))}</span></div>` : ''}
                ${gapAnswers.length ? `<div class="preview-key">${isAr ? 'إجابات الفراغات' : 'Gap answers'}:
                    <span class="en-text">${escapeHTML(gapAnswers.join(', '))}</span></div>` : ''}`;
        } else {
            bodyHTML = `
                <div class="preview-q-text en-text">${escapeHTML(q.questionText)}</div>
                <ul class="preview-options">${items}</ul>`;
        }
        return `<div class="preview-question" data-qid="${q.id}">
            <div class="preview-q-head">
                <span class="tag type-${q.type}">${typeLabel(q.type)}</span>
                <span class="preview-q-index">${isAr ? 'س' : 'Q'}${index + 1}</span>
            </div>${bodyHTML}
        </div>`;
    }).join('');
}

function loadExamBuilder() {
    const container = document.getElementById('exam-builder-container');
    if (!container) return;

    const data = DB.get();
    const allQuestions = data.questions || {};
    const cfg = data.config || {};
    const today = getTodayString();
    const gid = examGrade();
    const gradeExam = gid ? cfg.exams?.[gid] : null;
    const selectedIds = gradeExam && gradeExam.date === today && Array.isArray(gradeExam.questionIds)
        ? [...gradeExam.questionIds]
        : [];

    let html = `
        <div class="feature-card mb-4">
            <h3 class="mb-3" data-en="Today's exam settings" data-ar="إعدادات امتحان اليوم">Today's exam settings</h3>
            <div class="row g-3 align-items-end mb-3">
                <div class="col-md-4">
                    <label class="form-label" data-en="Grade" data-ar="الصف">Grade</label>
                    <select id="exam-grade-select" class="form-input" onchange="onExamGradeChange()">
                        ${window.gradeOptions(gid, {})}
                    </select>
                </div>
                <div class="col-md-4">
                    <label class="form-label" data-en="Exam type" data-ar="نوع الامتحان">Exam type</label>
                    <select id="exam-kind-select" class="form-input">
                        <option value="daily" ${(gradeExam?.kind || 'daily') === 'daily' ? 'selected' : ''}
                            data-en="Daily exam" data-ar="امتحان يومي">امتحان يومي</option>
                        <option value="final" ${gradeExam?.kind === 'final' ? 'selected' : ''}
                            data-en="Final exam" data-ar="امتحان فاينل">امتحان فاينل</option>
                    </select>
                </div>
            </div>
            <div class="row g-3 align-items-end mb-4">
                <div class="col-md-3">
                    <label class="form-label" data-en="Questions per quiz" data-ar="عدد الأسئلة في الامتحان">Questions per quiz</label>
                    <input type="number" id="quiz-size-input" class="form-input" min="1" max="500" step="1" value="${cfg.quizSize || 5}">
                </div>
                <div class="col-md-3">
                    <label class="form-label" data-en="Duration (minutes)" data-ar="المدة (بالدقائق)">Duration (minutes)</label>
                    <input type="number" id="exam-duration-input" class="form-input" min="1" max="10080" step="1" value="${window.examDurationMinutes(gid) || 5}">
                </div>
                <div class="col-md-3">
                    <button class="btn btn-outline" onclick="saveQuizSize()" style="width:100%;" data-en="Save setup" data-ar="حفظ الإعدادات">Save setup</button>
                </div>
                <div class="col-md-4">
                    <button class="btn btn-primary" onclick="autoGenerateExam()" style="width:100%;" data-en="Auto-generate" data-ar="توليد تلقائي">Auto-generate</button>
                </div>
            </div>
            <p style="font-size:0.85rem; color:var(--text-dim);" data-en="Or manually pick questions for today's exam below:" data-ar="أو اختر الأسئلة يدوياً لامتحان اليوم:">Or manually pick questions for today's exam below:</p>
        </div>

        <div class="feature-card">
            <div class="flex-between mb-3">
                <h3 class="mb-0" data-en="Select Questions" data-ar="اختر الأسئلة">Select Questions</h3>
                <span id="selected-count" class="tag">${fmtCount(selectedIds.length, 'selected', 'محدد')}</span>
            </div>
            <div class="bank-toolbar">
                <input type="search" id="picker-search" class="form-input" autocomplete="off" oninput="applyPickerFilter()"
                    placeholder="ابحث في نص السؤال أو الإجابة" data-en="Search the question or the answer" data-ar="ابحث في نص السؤال أو الإجابة">
                <select id="picker-grade" class="form-input" onchange="applyPickerFilter()">
                    ${window.gradeOptions('', { allLabel: (window.ui?.lang === 'ar' ? 'كل الصفوف' : 'All grades') })}
                </select>
                <select id="picker-type" class="form-input" onchange="applyPickerFilter()">
                    <option value="all" data-en="All categories" data-ar="كل التصنيفات">All categories</option>
                    <option value="grammar" data-en="Grammar" data-ar="قواعد">Grammar</option>
                    <option value="vocabulary" data-en="Vocabulary" data-ar="مفردات">Vocabulary</option>
                    <option value="sentence-ordering" data-en="Sentence order" data-ar="ترتيب الجملة">Sentence order</option>
                    <option value="error-correction" data-en="Error correction" data-ar="تصحيح الخطأ">Error correction</option>
                    <option value="multiple-choice" data-en="Multiple choice" data-ar="اختيار من متعدد">Multiple choice</option>
                    <option value="word-box" data-en="Complete the text" data-ar="أكمل النص">Complete the text</option>
                    <option value="rewrite" data-en="Rewrite" data-ar="إعادة صياغة">Rewrite</option>
                </select>
                <span id="picker-count" class="tag"></span>
            </div>
            <div id="question-picker" style="display:flex; flex-direction:column; gap:10px; max-height:500px; overflow-y:auto; padding-right:4px;">`;

    if (Object.keys(allQuestions).length === 0) {
        html += `<p class="text-muted text-center" data-en="No questions available. Add questions first." data-ar="لا توجد أسئلة. أضف أسئلة أولاً.">No questions available. Add questions first.</p>`;
    } else {
        Object.entries(allQuestions).forEach(([qid, q]) => {
            const checked = selectedIds.includes(qid);
            html += `
                <div class="question-picker-row ${checked ? 'selected' : ''}" data-qid="${qid}" data-type="${escapeHTML(q.type || '')}" data-grade="${escapeHTML(q.gradeId || '')}"
                    data-q="${escapeHTML(`${q.questionText || ''} ${q.correctAnswer || ''} ${(q.options || []).join(' ')}`.toLowerCase())}"
                    onclick="toggleQuestionPick('${qid}', this)">
                    <input type="checkbox" value="${qid}" ${checked ? 'checked' : ''}
                        onclick="event.stopPropagation()"
                        onchange="onCheckboxChange(this)">
                    <div style="flex:1;">
                        <span class="tag type-${q.type}" style="margin-bottom:4px; display:inline-block;">${typeLabel(q.type)}</span>
                        <div class="en-text" style="font-size:0.9rem;">${escapeHTML(q.questionText)}</div>
                    </div>
                </div>`;
        });
    }

    html += `
            </div>
            <div style="margin-top:24px; display:flex; gap:12px; flex-wrap:wrap;">
                <button class="btn btn-primary" onclick="publishManualExam()" data-en="Publish exam" data-ar="نشر الامتحان">Publish exam</button>
                <button class="btn btn-outline" onclick="clearExamSelection()" data-en="✕ Clear Selection" data-ar="✕ مسح الاختيار">✕ Clear Selection</button>
            </div>
        </div>

        <div class="feature-card mt-4">
            <div class="flex-between mb-3 flex-wrap gap-2">
                <h3 class="mb-0" data-en="Exam preview" data-ar="معاينة الامتحان">Exam preview</h3>
                <span class="tag" id="exam-preview-meta"></span>
            </div>
            <div class="row g-3 align-items-end mb-3">
                <div class="col-md-4">
                    <label class="form-label" data-en="Show the paper for" data-ar="اعرض امتحان">Show the paper for</label>
                    <select id="preview-grade-select" class="form-input" onchange="onPreviewGradeChange()">
                        ${window.gradeOptions(previewGrade(), {})}
                    </select>
                </div>
                <div class="col-md-8">
                    <p class="text-muted mb-0" data-en="Exactly what this grade receives right now, with the correct answer marked. Students never see this view."
                        data-ar="بالظبط اللي الصف ده بيستلمه دلوقتي، والإجابة الصحيحة معلّمة. الطلاب مش بيشوفوا الشاشة دي.">Exactly what this grade receives right now, with the correct answer marked.</p>
                </div>
            </div>
            <div id="exam-preview"></div>
        </div>`;

    container.innerHTML = html;
    // The panel is rebuilt from a string, so its data-en/data-ar labels need a
    // translation pass here or they stay English in Arabic.
    if (window.ui) ui.translate(container);
    applyPickerFilter();
    renderExamPreview();
}

// Same search and category filter, applied to the hand-pick list. Rows are only
// hidden, so checkboxes already ticked keep their state.
window.applyPickerFilter = function () {
    const needle = (document.getElementById('picker-search')?.value || '').trim().toLowerCase();
    const type = document.getElementById('picker-type')?.value || 'all';
    const grade = document.getElementById('picker-grade')?.value || 'all';
    const rows = [...document.querySelectorAll('#question-picker .question-picker-row')];
    let shown = 0;
    rows.forEach((row) => {
        const okType = type === 'all' || row.dataset.type === type;
        const okGrade = grade === 'all' || row.dataset.grade === grade;
        const okText = !needle || (row.dataset.q || '').includes(needle);
        const visible = okType && okGrade && okText;
        row.style.display = visible ? '' : 'none';
        if (visible) shown++;
    });
    const el = document.getElementById('picker-count');
    if (el) {
        const isAr = window.ui?.lang === 'ar';
        el.textContent = shown === rows.length
            ? (isAr ? (shown === 1 ? 'سؤال واحد' : `${shown} سؤال`) : (shown === 1 ? '1 question' : `${shown} questions`))
            : (isAr ? `${shown} من ${rows.length}` : `${shown} of ${rows.length}`);
    }
};

/**
 * Called when user clicks the ROW (not the checkbox directly).
 * Toggles the checkbox state and syncs the visual selection.
 */
window.toggleQuestionPick = function (qid, rowEl) {
    const checkbox = rowEl.querySelector('input[type=checkbox]');
    if (!checkbox) return;
    checkbox.checked = !checkbox.checked;
    rowEl.classList.toggle('selected', checkbox.checked);
    updateSelectedCount();
};

/**
 * Called by the checkbox's onchange event (checkbox clicked directly).
 * The browser has already toggled checked — just sync the visual state.
 */
window.onCheckboxChange = function (checkbox) {
    const row = checkbox.closest('.question-picker-row');
    if (row) row.classList.toggle('selected', checkbox.checked);
    updateSelectedCount();
};

function updateSelectedCount() {
    const count = document.querySelectorAll('#question-picker input[type=checkbox]:checked').length;
    const el = document.getElementById('selected-count');
    if (el) el.textContent = fmtCount(count, 'selected', 'محدد');
}

window.publishManualExam = async function () {
    const checkedIds = Array.from(document.querySelectorAll('#question-picker input:checked')).map(i => i.value);
    if (checkedIds.length === 0) return showToast(tt('Select at least one question.','اختر سؤالاً واحداً على الأقل.'), 'error');

    showLoading();
    await setDailyExam(checkedIds, examGrade(), undefined, examKindChoice());
    hideLoading();

    loadExamSettings(); // Show ✅ Exam Set in header
    if (currentTab === 'exam-builder') loadExamBuilder();
};

window.clearExamSelection = function () {
    document.querySelectorAll('#question-picker input').forEach(i => {
        i.checked = false;
        i.closest('.question-picker-row')?.classList.remove('selected');
    });
    updateSelectedCount();
};

window.autoGenerateExam = async function () {
    showLoading();
    const data = DB.get();
    const allQsMap = data.questions || {};
    const allIds = Object.keys(allQsMap);

    if (allIds.length === 0) {
        hideLoading();
        return showToast(tt('No questions available.','لا توجد أسئلة متاحة.'), 'error');
    }

    const size = data.config?.quizSize || 5;
    // Fisher-Yates Shuffle for true randomness
    const shuffled = [...allIds];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const selected = shuffled.slice(0, Math.min(size, allIds.length));

    if (allIds.length < size) {
        showToast(`Only ${allIds.length} questions available (requested ${size}). Using all available.`, 'info');
    }

    await setDailyExam(selected, examGrade(), undefined, examKindChoice());
    hideLoading();
    showToast(tt('Exam generated.', 'تم إنشاء الامتحان.'), 'success');
    loadExamSettings(); // Refresh the pill in header
    if (currentTab === 'exam-builder') loadExamBuilder();
};

window.saveQuizSize = async function () {
    const val = parseInt(document.getElementById('quiz-size-input')?.value);
    if (!val || val < 1 || val > 500) return showToast(tt('Enter a number of questions between 1 and 500.','اكتب عدد أسئلة بين 1 و500.'), 'error');
    const mins = parseInt(document.getElementById('exam-duration-input')?.value);
    if (!mins || mins < 1 || mins > 10080) {
        return showToast(tt('Enter any duration from 1 minute up (up to 10080, a week).', 'اكتب أي مدة من دقيقة لفوق (لحد 10080 دقيقة، أسبوع).'), 'error');
    }

    showLoading();
    await setQuizSize(val);
    const gid = examGrade();
    await setExamDuration(mins, gid);

    // Force regeneration with the new size, for this grade only: the other
    // grades keep the papers she already published for them.
    const data = DB.get();
    data.config = data.config || {};
    if (data.config.exams?.[gid]) delete data.config.exams[gid];
    data.config.currentExamDate = null;
    data.config.currentExamQuestions = [];
    await DB.save(data);

    hideLoading();
    showToast(tt('Exam setup saved.','تم حفظ إعدادات الامتحان.'), 'success');
    if (currentTab === 'exam-builder') loadExamBuilder();
};

/* ========================================
   Grades
   ======================================== */
function renderGradeSelects() {
    const isAr = window.ui?.lang === 'ar';
    const first = (window.getGrades()[0] || {}).id || '';
    const add = document.getElementById('new-student-grade');
    if (add) {
        const cur = add.value || first;
        const html = window.gradeOptions(cur, {});
        if (add.innerHTML !== html) add.innerHTML = html;
    }
    const qGrade = document.getElementById('q-grade');
    if (qGrade) {
        const cur = qGrade.value || first;
        const html = window.gradeOptions(cur, {});
        if (qGrade.innerHTML !== html) qGrade.innerHTML = html;
    }
    const bankGrade = document.getElementById('bank-grade');
    if (bankGrade) {
        const cur = bankGrade.value || 'all';
        const html = window.gradeOptions(cur, { allLabel: isAr ? 'كل الصفوف' : 'All grades' });
        if (bankGrade.innerHTML !== html) bankGrade.innerHTML = html;
    }
    const att = document.getElementById('attendance-grade');
    if (att) {
        const cur = att.value || 'all';
        const html = window.gradeOptions(cur, { allLabel: isAr ? 'كل الصفوف' : 'All grades' });
        if (att.innerHTML !== html) att.innerHTML = html;
    }
    syncGradeFilter();
}

function renderGradesEditor() {
    const host = document.getElementById('grades-editor');
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    const grades = window.getGrades();
    const rows = grades.map((g) => `
        <div class="row g-2 align-items-end mb-2" data-gid="${g.id}">
            <div class="col-md-4">
                <label class="form-label">${isAr ? 'الاسم بالعربي' : 'Arabic name'}</label>
                <input type="text" class="form-input grade-ar" dir="rtl" value="${escapeHTML(g.nameAr || '')}">
            </div>
            <div class="col-md-4">
                <label class="form-label">${isAr ? 'الاسم بالإنجليزي' : 'English name'}</label>
                <input type="text" class="form-input grade-en" dir="ltr" value="${escapeHTML(g.nameEn || '')}">
            </div>
            <div class="col-md-4">
                <button type="button" class="btn-delete btn-sm" onclick="removeGradeRow(this)"
                    data-en="Remove" data-ar="حذف">${isAr ? 'حذف' : 'Remove'}</button>
            </div>
        </div>`).join('');

    host.innerHTML = `
        <div id="grades-rows">${rows}</div>
        <div class="d-flex gap-2 flex-wrap mt-3">
            <button type="button" class="btn btn-outline" onclick="addGradeRow()"
                data-en="Add a grade" data-ar="إضافة صف">${isAr ? 'إضافة صف' : 'Add a grade'}</button>
            <button type="button" class="btn btn-primary" onclick="saveGrades()"
                data-en="Save grades" data-ar="حفظ الصفوف">${isAr ? 'حفظ الصفوف' : 'Save grades'}</button>
        </div>
        <p class="text-muted mt-2 mb-0" style="font-size:0.8rem;">${isAr
            ? 'لو حذفت صف، طلابه وأي امتحان ليه هيرجعوا للصف الأول في القائمة.'
            : 'Removing a grade moves its students and exams to the first grade in the list.'}</p>`;
    if (window.ui) ui.translate(host);
}

window.addGradeRow = function () {
    const rows = document.getElementById('grades-rows');
    if (!rows) return;
    const isAr = window.ui?.lang === 'ar';
    const id = 'g' + Date.now().toString(36);
    const div = document.createElement('div');
    div.className = 'row g-2 align-items-end mb-2';
    div.setAttribute('data-gid', id);
    div.innerHTML = `
        <div class="col-md-4">
            <label class="form-label">${isAr ? 'الاسم بالعربي' : 'Arabic name'}</label>
            <input type="text" class="form-input grade-ar" dir="rtl" value="">
        </div>
        <div class="col-md-4">
            <label class="form-label">${isAr ? 'الاسم بالإنجليزي' : 'English name'}</label>
            <input type="text" class="form-input grade-en" dir="ltr" value="">
        </div>
        <div class="col-md-4">
            <button type="button" class="btn-delete btn-sm" onclick="removeGradeRow(this)">${isAr ? 'حذف' : 'Remove'}</button>
        </div>`;
    rows.appendChild(div);
};

window.removeGradeRow = function (btn) {
    btn.closest('[data-gid]')?.remove();
};

window.saveGrades = async function () {
    const isAr = window.ui?.lang === 'ar';
    const rows = [...document.querySelectorAll('#grades-rows [data-gid]')];
    const grades = rows.map((row) => ({
        id: row.getAttribute('data-gid'),
        nameAr: (row.querySelector('.grade-ar')?.value || '').trim().slice(0, 60),
        nameEn: (row.querySelector('.grade-en')?.value || '').trim().slice(0, 60)
    })).filter((g) => g.nameAr || g.nameEn);

    if (!grades.length) {
        return showToast(tt('Keep at least one grade.', 'سيب صف واحد على الأقل.'), 'error');
    }
    grades.forEach((g) => { if (!g.nameAr) g.nameAr = g.nameEn; if (!g.nameEn) g.nameEn = g.nameAr; });

    showLoading();
    try {
        const data = DB.get();
        data.config = data.config || {};
        const keptIds = new Set(grades.map((g) => g.id));
        const fallback = grades[0].id;
        data.config.grades = grades;
        // Exams of a removed grade move to the first grade, never orphaned.
        const exams = data.config.exams || {};
        for (const gid of Object.keys(exams)) {
            if (!keptIds.has(gid)) {
                if (!exams[fallback]) exams[fallback] = exams[gid];
                delete exams[gid];
            }
        }
        data.config.exams = exams;
        for (const student of Object.values(data.users?.students || {})) {
            if (!keptIds.has(student.gradeId)) student.gradeId = fallback;
        }
        await DB.save(data);
        await DB.reloadFromServer();
        hideLoading();
        renderGradesEditor();
        renderGradeSelects();
        showToast(tt('Grades saved.', 'تم حفظ الصفوف.'), 'success');
    } catch (e) {
        hideLoading();
        showToast(tt('Could not save the grades.', 'تعذّر حفظ الصفوف.'), 'error');
    }
};

/* ========================================
   Exam Settings Summary
   ======================================== */
function loadExamSettings() {
    const data = DB.get();
    const cfg = data.config || {};
    const el = document.getElementById('exam-settings-summary');
    if (!el) return;
    const today = getTodayString();
    const isAr = window.ui?.lang === 'ar';
    const size = cfg.quizSize || 5;
    const pills = window.getGrades().map((g) => {
        const exam = cfg.exams?.[g.id];
        const isToday = exam && exam.date === today && Array.isArray(exam.questionIds) && exam.questionIds.length;
        const label = `${window.gradeLabel(g.id)}: ${isToday ? (isAr ? 'محدد' : 'set') : (isAr ? 'تلقائي' : 'auto')}`;
        return `<span class="tag" style="${isToday ? 'background:var(--tint-primary); color:var(--primary);' : ''}">${label}</span>`;
    }).join(' ');
    el.innerHTML = `${pills} <span class="tag">${isAr ? `${size} أسئلة` : `${size} questions`}</span>`;
}

/* The exam builder works on one grade at a time. */
let examGradeSelection = null;
/* The kind she picked for this paper. Unset means the ordinary daily exam. */
function examKindChoice() {
    const v = document.getElementById('exam-kind-select')?.value;
    return v === 'final' ? 'final' : 'daily';
}

function examGrade() {
    const sel = document.getElementById('exam-grade-select');
    const grades = window.getGrades();
    const id = sel?.value || examGradeSelection || grades[0]?.id || '';
    examGradeSelection = id;
    return id;
}
window.onExamGradeChange = function () {
    examGradeSelection = document.getElementById('exam-grade-select')?.value || examGradeSelection;
    loadExamBuilder();
};

/* ========================================
   Database Management
   ======================================== */
window.clearAllResults = async function () {
    const isAr = ui.lang === 'ar';
    const confirmed = await showConfirmDialog({
        title: isAr ? 'مسح النتائج' : 'Clear all results',
        message: isAr
            ? 'هل أنت متأكد من مسح جميع نتائج الطلاب؟ لا يمكن التراجع عن هذه الخطوة.'
            : 'Delete ALL student results? This cannot be undone.',
        confirmText: isAr ? 'مسح الكل' : 'Clear all',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
        danger: true
    });
    if (!confirmed) return;

    const data = DB.get();
    data.dailyResults = {};
    for (const student of Object.values(data.users?.students || {})) student.totalScore = 0;
    data.wipeResults = true; // explicit signal: an empty map alone means "no change"
    await DB.save(data);
    await DB.reloadFromServer();
    updateAttendanceReport();
    showToast(isAr ? 'تم مسح جميع النتائج' : 'All results cleared.', 'success');
};

window.resetTodayExam = async function () {
    const isAr = ui.lang === 'ar';
    const confirmed = await showConfirmDialog({
        title: isAr ? 'إعادة تعيين الامتحان' : 'Reset today\'s exam',
        message: isAr
            ? 'إعادة تعيين امتحان اليوم؟ سيتم توليد امتحان جديد تلقائياً.'
            : 'Reset today\'s exam? Students will see a new auto-generated exam.',
        confirmText: isAr ? 'إعادة التعيين' : 'Reset',
        cancelText: isAr ? 'إلغاء' : 'Cancel',
        danger: true
    });
    if (!confirmed) return;

    const data = DB.get();
    data.config = data.config || {};
    const gid = examGrade();
    if (gid && data.config.exams?.[gid]) delete data.config.exams[gid];
    data.config.currentExamDate = null;
    data.config.currentExamQuestions = [];
    // A new seed makes the next auto-generated exam genuinely different from
    // today's (the generator is otherwise deterministic per date).
    data.config.examSeed = String(Date.now());
    await DB.save(data);
    loadExamSettings();
    if (currentTab === 'exam-builder') loadExamBuilder();
    showToast(isAr ? 'تمت إعادة تعيين الامتحان.' : 'Today\u2019s exam reset.', 'success');
};

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/* ── Class code ────────────────────────────────────────────────────────────
   The code a student has to type to register. She can read it here and change
   it whenever the class changes. */
(function bindClassCode() {
    function field() { return document.getElementById('class-code-input'); }
    function message(text, good) {
        const el = document.getElementById('class-code-message');
        if (!el) return;
        el.textContent = text;
        el.className = 'form-message ' + (good ? 'is-ok' : 'is-error');
    }
    function paint() {
        const el = field();
        if (!el || document.activeElement === el) return;
        const d = DB.get();
        el.value = (d.config && d.config.classCode) || 'ENGLISH-2026';
    }
    async function save() {
        const el = field();
        if (!el) return;
        const isAr = window.ui?.lang === 'ar';
        const code = (el.value || '').trim();
        if (code.length < 4) {
            return message(isAr ? 'الكود لازم ٤ حروف على الأقل.' : 'The code needs at least 4 characters.', false);
        }
        const data = DB.get();
        data.config = data.config || {};
        data.config.classCode = code;
        const synced = await DB.save(data);
        if (synced) {
            el.value = code;
            message(isAr ? '✓ الكود اتحفظ. الطلاب هيسجلوا بالكود ده.' : '✓ Code saved. Students register with it.', true);
        } else {
            message(isAr ? 'تعذر حفظ الكود. حاول تاني.' : 'Could not save the code. Try again.', false);
        }
    }
    document.addEventListener('DOMContentLoaded', () => {
        paint();
        const btn = document.getElementById('btn-save-class-code');
        if (btn) btn.addEventListener('click', save);
        const el = field();
        if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
        if (window.DB && DB.listeners && typeof DB.listen === 'function') {
            try { DB.listen('config', paint); } catch (_) {}
        }
        setInterval(paint, 4000);
    });
})();
