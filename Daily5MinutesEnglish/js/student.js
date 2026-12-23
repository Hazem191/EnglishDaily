/* ========================================
   Student Module - Daily Quiz
   ======================================== */


/* Inline SVG marks: the check/cross characters get emoji presentation on some
   devices (coloured boxes), which looks broken next to the app palette. */
const MARK_OK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>';
const MARK_NO = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const MARK_DOT = '<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="6"/></svg>';

const typeLabel = (type) => window.typeLabel(type);

let currentUser = null;
let dailyQuestions = [];
let currentQuestionIndex = 0;
let answers = {};

// State tracking for re-renders
let quizState = 'loading'; // 'playing', 'results', 'completed'
let cachedResults = null;
let isSubmitting = false;  // prevents double-submit

const DEFAULT_QUIZ_MINUTES = 5;
let quizTimerTotalSeconds = DEFAULT_QUIZ_MINUTES * 60;
let quizTimerSeconds = quizTimerTotalSeconds;
let quizTimerId = null;

function formatTimer(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function updateQuizTimerDisplay() {
    const timerEl = document.getElementById('quiz-timer');
    if (!timerEl) return;

    const isAr = window.ui?.lang === 'ar';
    const timeText = formatTimer(quizTimerSeconds);
    timerEl.textContent = isAr ? `${timeText} متبقية` : `${timeText} left`;
    const warnAt = Math.max(60, Math.round(quizTimerTotalSeconds * 0.2));
    timerEl.classList.toggle('timer-warning', quizTimerSeconds <= warnAt && quizTimerSeconds > 30);
    timerEl.classList.toggle('timer-danger', quizTimerSeconds <= 30);
}

function startQuizTimer() {
    stopQuizTimer();
    // The teacher sets the length of the exam; five minutes is only the default.
    quizTimerTotalSeconds = Math.max(1, Number(window.examDurationMinutes?.() || DEFAULT_QUIZ_MINUTES)) * 60;
    quizTimerSeconds = quizTimerTotalSeconds;
    updateQuizTimerDisplay();
    quizTimerId = setInterval(() => {
        if (quizTimerSeconds > 0) quizTimerSeconds--;
        updateQuizTimerDisplay();
        if (quizTimerSeconds === 0) {
            stopQuizTimer();
            const isAr = window.ui?.lang === 'ar';
            showToast(
                isAr ? 'انتهى الوقت. بيتم تسليم إجاباتك.' : 'Time is up. Submitting your answers.',
                'info'
            );
            // Out of time: hand in whatever is answered.
            if (quizState === 'playing' && !isSubmitting) window.submitQuiz({ auto: true });
        }
    }, 1000);
}

function stopQuizTimer() {
    if (quizTimerId) {
        clearInterval(quizTimerId);
        quizTimerId = null;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    requireAuth('student', initStudentPage);
});

async function initStudentPage(userData) {
    await DB.reloadFromServer();
    currentUser = mergeUserProfile(userData, DB.get().users?.students?.[userData.id]);
    await repairStudentProfile(currentUser);

    const nameEn = currentUser.nameEn || currentUser.name || 'Student';
    const nameAr = currentUser.nameAr || nameEn;
    const welcomeMsg = document.getElementById('welcome-msg');
    if (welcomeMsg) {
        welcomeMsg.setAttribute('data-en', `Hello, ${nameEn}`);
        welcomeMsg.setAttribute('data-ar', `مرحباً، ${nameAr}`);
        welcomeMsg.textContent = window.currentLang() === 'ar'
            ? `مرحباً، ${nameAr}`
            : `Hello, ${nameEn}`;
    }

    renderQuizIntro();
    paintTeacherBrand();

    const scoreDisplay = document.getElementById('nav-score-display');
    if (scoreDisplay) scoreDisplay.textContent = fmtPoints(currentUser.totalScore);

    const navAvatar = document.getElementById('nav-avatar');
    if (navAvatar) navAvatar.innerHTML = avatarHTML(currentUser, 32);

    const navName = document.getElementById('nav-user-name');
    if (navName) navName.textContent = window.displayName(currentUser);

    renderStudentProfileCard(currentUser);

    // Waiting for the teacher: nothing about the exam is reachable.
    if (currentUser?.status === 'pending') {
        renderPendingScreen();
        return;
    }

    // Profile section
    const profileName = document.getElementById('profile-name');
    const profileEmail = document.getElementById('profile-email');
    const statsTotal = document.getElementById('stats-total-score');
    const statsCount = document.getElementById('stats-count');

    // The names are filled by renderStudentProfileCard: this field is the
    // English name, not the primary (Arabic) one.
    if (profileEmail) profileEmail.value = currentUser.email || '';
    if (statsTotal) statsTotal.textContent = currentUser.totalScore || 0;

    const resultsSnap = await rtdb.ref(`dailyResults/${currentUser.id}`).once('value');
    if (statsCount) statsCount.textContent = resultsSnap.numChildren() || 0;

    // Check if quiz done today
    const alreadyDone = await checkIfAnsweredToday();
    if (alreadyDone) {
        quizState = 'completed';
        cachedResults = alreadyDone;
        stopQuizTimer();
        window.__quizActive = false;
        showAlreadyCompleted(alreadyDone);
    } else {
        quizState = 'playing';
        window.__quizActive = true;
        await loadDailyQuestions();
    }
}

async function checkIfAnsweredToday() {
    const today = getTodayString();
    const snap = await rtdb.ref(`dailyResults/${currentUser.id}/${today}`).once('value');
    return snap.exists() ? snap.val() : null;
}

// A new account waits here until the teacher approves it.
// The landing line never promises a fixed number: it states today's real
// duration when the teacher has set one, and stays encouraging when she has not.
function renderQuizIntro() {
    const el = document.getElementById('quiz-intro');
    if (!el) return;
    const isAr = window.currentLang() === 'ar';
    let minutes = null;
    try {
        // The length of the paper set for this student's grade.
        if (window.examForGrade && window.examForGrade(currentUser?.gradeId)) {
            minutes = Number(window.examDurationMinutes(currentUser?.gradeId)) || null;
        }
    } catch (e) { minutes = null; }

    const en = minutes
        ? `Today's quiz is ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
        : "Today's quiz won't take long.";
    const ar = minutes
        ? `اختبار اليوم مدته ${minutes} ${minutes === 1 ? 'دقيقة' : 'دقائق'}.`
        : 'اختبار اليوم مش هياخد من وقتك كتير.';
    el.setAttribute('data-en', en);
    el.setAttribute('data-ar', ar);
    el.textContent = isAr ? ar : en;
}

function renderPendingScreen() {
    const quizArea = document.getElementById('quiz-area');
    const progressArea = document.getElementById('progress-area');
    if (progressArea) progressArea.classList.add('hidden');
    const isAr = window.currentLang() === 'ar';
    const teacher = (() => {
        try {
            const admins = Object.values(DB.get()?.users?.admins || {});
            const a = admins[0];
            return a ? window.displayName(a) : '';
        } catch (e) { return ''; }
    })();

    document.querySelectorAll('.tab-btn').forEach((b) => {
        const isProfile = b.id === 'tab-profile';
        b.disabled = !isProfile;
        b.style.opacity = isProfile ? '' : '0.45';
    });

    if (!quizArea) return;
    quizArea.innerHTML = `
        <div class="quiz-card text-center fade-in" style="padding:56px 32px;">
            <div style="font-size:2.6rem; margin-bottom:12px;">⏳</div>
            <h2 class="hero-title mb-2" style="font-size:1.6rem;">${isAr ? 'حسابك مستني موافقة المعلمة' : 'Your account is waiting for your teacher'}</h2>
            <p class="text-muted mb-3">${isAr
                ? `اتعمل حسابك بنجاح، وباقي إن ${teacher || 'المعلمة'} توافق عليه. أول ما توافق، الامتحان هيفتح لك هنا.`
                : `Your account is created. ${teacher || 'Your teacher'} needs to approve it. Once she does, the quiz opens here.`}</p>
            <p class="text-muted" style="font-size:0.85rem;">${isAr
                ? 'لو استنيت كتير، كلّم المعلمة وهي هتلاقي اسمك في «طلاب في انتظار الموافقة».'
                : 'If it takes long, tell your teacher: your name is in her "Waiting for approval" list.'}</p>
        </div>`;
    const timerEl = document.getElementById('quiz-timer');
    if (timerEl) timerEl.textContent = '';
}

function showAlreadyCompleted(resultData) {
    const quizArea = document.getElementById('quiz-area');
    const progressArea = document.getElementById('progress-area');
    const resultKind = resultData.kind || (window.examKindFor ? window.examKindFor(currentUser?.gradeId) : 'daily');
    if (progressArea) progressArea.classList.add('hidden');

    const total = resultData.total || dailyQuestions.length || 5;

    quizArea.innerHTML = `
    <div class="quiz-card text-center" style="padding: 60px 40px;">
      <div class="done-mark">${MARK_OK}</div>
      <h2 class="mb-2" data-en="Done for today" data-ar="انتهيت لليوم">Done for today</h2>
      <p class="text-muted mb-4" data-en="You already finished today's quiz. Come back tomorrow." data-ar="أنهيت اختبار اليوم. عد غداً.">You already finished today's quiz. Come back tomorrow.</p>
      <div class="exam-kind-line"><span class="exam-kind-badge ${resultKind}">${window.examKindLabel(resultKind)}</span></div>
      <div class="stats-grid" style="max-width: 320px; margin: 0 auto 32px;">
        <div class="stats-card">
          <span class="label" data-en="Today's Score" data-ar="نتيجة اليوم">Today's Score</span>
          <span class="value text-gradient score-fraction">${resultData.score} / ${total}</span>
        </div>
      </div>
      <!-- She keeps her certificate after a reload, not only in the minute she finished. -->
      <div id="certificate-block" class="certificate-block hidden">
        <div class="certificate-frame">
          <canvas id="certificate-canvas" role="img" aria-label="شهادة تقدير"></canvas>
        </div>
        <div class="certificate-actions">
          <button class="btn btn-primary" onclick="downloadCertificate()"
            data-en="Download the certificate" data-ar="تحميل الشهادة (صورة)">تحميل الشهادة (صورة)</button>
          <button class="btn btn-outline" onclick="printCertificate()"
            data-en="Print" data-ar="طباعة">طباعة</button>
        </div>
      </div>
      <a href="leaderboard.html" class="btn btn-primary" data-en="View rankings" data-ar="عرض الترتيب">View rankings</a>
    </div>`;

    if (window.ui) ui.translate(quizArea);
    mountCertificate(resultData.score || 0, total, resultKind);
}

async function loadDailyQuestions() {
    showLoading();
    try {
        // Use the shared daily exam (same for all students, reset every 24h)
        // Only the exam of this student's own grade.
        dailyQuestions = await getOrGenerateDailyExam(currentUser.gradeId);
        hideLoading();
        if (dailyQuestions.length > 0) {
            // The clock starts when the student presses start on the preparation
            // screen, never while they are reading it.
            showPrepScreen();
        } else {
            renderQuestion();
        }
    } catch (e) {
        hideLoading();
        console.error('Quiz load error:', e);
        showToast(tt('Could not load the exam. Refresh the page.','تعذّر تحميل الامتحان. حدّث الصفحة.'), 'error');
    }
}

// Student-side password change: same API action the teacher panel uses, so the
// stored hash and the session rules stay identical on both sides.
function bindStudentPasswordForm() {
    const form = document.getElementById('student-change-password-form');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const isAr = window.ui?.lang === 'ar';
        const msg = document.getElementById('scp-message');
        const btn = document.getElementById('btn-student-change-password');
        const current = document.getElementById('scp-current').value;
        const next = document.getElementById('scp-new').value;
        const confirm = document.getElementById('scp-confirm').value;
        const say = (text, ok) => {
            if (!msg) return;
            msg.textContent = text;
            msg.className = 'form-message ' + (ok ? 'is-ok' : 'is-error');
        };

        if (!current || !next || !confirm) {
            return say(isAr ? 'املأ الحقول الثلاثة.' : 'Fill in all three fields.', false);
        }
        if (next.length < 8) {
            return say(isAr ? 'كلمة المرور الجديدة لازم تكون 8 حروف على الأقل.' : 'New password must be at least 8 characters.', false);
        }
        if (next !== confirm) {
            return say(isAr ? 'كلمتا المرور الجديدتان غير متطابقتين.' : 'The two new passwords do not match.', false);
        }

        btn.disabled = true;
        try {
            const response = await fetch('/api/auth', {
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
                    'New password must be at least 8 characters': isAr ? 'كلمة المرور الجديدة لازم تكون 8 حروف على الأقل.' : 'New password must be at least 8 characters.',
                    'The two new passwords do not match': isAr ? 'كلمتا المرور الجديدتان غير متطابقتين.' : 'The two new passwords do not match.',
                    'Choose a password different from the current one': isAr ? 'اختار كلمة مرور مختلفة عن الحالية.' : 'Choose a password different from the current one.',
                    'Sign in first': isAr ? 'سجّل الدخول من جديد.' : 'Sign in again.'
                };
                return say(map[serverMessage] || serverMessage || (isAr ? 'تعذر تحديث كلمة المرور.' : 'Could not update the password.'), false);
            }
            form.reset();
            say(isAr ? 'تم تحديث كلمة المرور. استخدم كلمة المرور الجديدة في المرة القادمة.' : 'Password updated. Use the new password next time you sign in.', true);
            if (typeof showToast === 'function') showToast(isAr ? 'تم تحديث كلمة المرور.' : 'Password updated.', 'success');
        } catch (error) {
            say(isAr ? 'تعذر الاتصال بالخادم. حاول تاني.' : 'Could not reach the server. Try again.', false);
        } finally {
            btn.disabled = false;
        }
    });
}

// student.js is loaded in <head>, so bind once the form exists.
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindStudentPasswordForm);
} else {
    bindStudentPasswordForm();
}

// Preparation screen: five boxes the student ticks before the quiz unlocks.
// Reading it costs no exam time because the timer starts on "start".
let prepPending = false;

function showPrepScreen() {
    const quizArea = document.getElementById('quiz-area');
    const progressArea = document.getElementById('progress-area');
    if (!quizArea) return;

    prepPending = true;
    stopQuizTimer();
    if (progressArea) progressArea.classList.add('hidden');

    const isAr = window.ui?.lang === 'ar';
    const items = isAr
        ? ['توضيت', 'قلت «بسم الله»', 'قريت سورة الفاتحة', 'صليت على النبي ﷺ', 'دعيت بالتوفيق']
        : ['I made wudu', 'I said "Bismillah"', 'I recited Surah Al-Fatihah', 'I sent blessings on the Prophet ﷺ', 'I prayed for success'];

    // The kind of paper she is about to sit, before she starts it.
    const prepKind = window.examKindFor ? window.examKindFor(currentUser?.gradeId) : 'daily';
    quizArea.innerHTML = `
    <div class="quiz-card prep-card">
      <div class="exam-kind-line"><span class="exam-kind-badge ${prepKind}">${window.examKindLabel(prepKind)}</span></div>
      <h2 class="prep-title">${isAr ? 'قبل ما تبدأ' : 'Before you start'}</h2>
      <p class="text-muted prep-sub">${isAr
        ? 'علّم على الخمسة كلهم، وبعدها زرار البدء هيفتح. الوقت مش بيبدأ غير لما تضغط ابدأ.'
        : 'Tick all five boxes to unlock the start button. The timer starts only when you press start.'}</p>
      <ul class="prep-list">
        ${items.map((label, i) => `
          <li>
            <label class="prep-item">
              <input type="checkbox" class="prep-check" id="prep-check-${i}">
              <span>${label}</span>
            </label>
          </li>`).join('')}
      </ul>
      <button class="btn btn-primary w-100" id="prep-start" disabled>
        ${isAr ? 'ابدأ الامتحان' : 'Start the quiz'}
      </button>
      <div id="prep-reminder" class="mt-4"></div>
    </div>`;

    if (window.Reminders) Reminders.mount(document.getElementById('prep-reminder'), currentUser?.id, { dismissible: true, level: Reminders.maxLevelFor(currentUser?.gradeId) });

    const checks = [...quizArea.querySelectorAll('.prep-check')];
    const startBtn = document.getElementById('prep-start');
    const sync = () => {
        const all = checks.every((c) => c.checked);
        startBtn.disabled = !all;
        startBtn.classList.toggle('is-ready', all);
    };
    checks.forEach((c) => c.addEventListener('change', sync));
    sync();

    startBtn.addEventListener('click', () => {
        if (startBtn.disabled) return;
        prepPending = false;
        startQuizTimer();
        renderQuestion();
    });
}

/* Her teacher's name and photo in the two places she meets them: beside the
 * welcome line, and small on the exam screen. Nothing at all when the teacher
 * has not set a name or a photo. */
function paintTeacherBrand() {
    const home = document.getElementById('teacher-brand');
    if (home) home.innerHTML = window.teacherBrandHTML(44);
    const exam = document.getElementById('exam-teacher');
    if (exam) exam.innerHTML = window.teacherBrandHTML(28);
}

/* Rebuild the student page strings after a language switch: the points chip
 * and the leaderboard link are generated, so translate() cannot reach them. */
window.refreshDynamicContent = function () {
    paintTeacherBrand();
    if (currentUser) {
        const scoreDisplay = document.getElementById('nav-score-display');
        if (scoreDisplay) scoreDisplay.textContent = fmtPoints(currentUser.totalScore);
        const navName = document.getElementById('nav-user-name');
        if (navName) navName.textContent = window.displayName(currentUser);
        const welcomeMsg = document.getElementById('welcome-msg');
        if (welcomeMsg) {
            const ar = window.currentLang() === 'ar';
            welcomeMsg.textContent = ar
                ? `مرحباً، ${currentUser.nameAr || currentUser.nameEn || currentUser.name}`
                : `Hello, ${currentUser.nameEn || currentUser.name}`;
        }
    }

    // Everything the quiz card shows is built from a string table at render
    // time, so translate() cannot reach it: without this the card stayed in the
    // old language until a second toggle forced a rebuild.
    try {
        renderQuizIntro();
        if (!currentUser) return;
        if (currentUser.status === 'pending') { renderPendingScreen(); return; }
        if (quizState === 'playing' && prepPending) {
            const ticked = [...document.querySelectorAll('.prep-check')]
                .map((c, i) => (c.checked ? i : -1))
                .filter((i) => i >= 0);
            showPrepScreen();
            ticked.forEach((i) => {
                const box = document.getElementById('prep-check-' + i);
                if (box) { box.checked = true; box.dispatchEvent(new Event('change')); }
            });
            return;
        }
        if (quizState === 'playing') { renderQuestion(); return; }
        if (quizState === 'completed' && cachedResults) { showAlreadyCompleted(cachedResults); return; }
        if (quizState === 'results' && cachedResults) { showResult(cachedResults.score, cachedResults.total); return; }
    } catch (e) {
        console.warn('Language re-render skipped:', e);
    }
};

/* Answers are compared after this: case, punctuation and extra spaces should
   never decide whether a student was right. Used by the marking and the review,
   so the two can never disagree. */
function normalizeAns(value) {
    return String(value == null ? '' : value)
        .toLowerCase()
        .replace(/[\u2018\u2019\u201B]/g, "'")
        .replace(/[.,!?;:\"'()\[\]\u2014\u2013-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function renderQuestion() {
    if (prepPending) return showPrepScreen();
    if (quizState === 'results' && cachedResults) {
        return showResult(cachedResults.score, cachedResults.total);
    }
    if (quizState === 'completed' && cachedResults) {
        return showAlreadyCompleted(cachedResults);
    }

    const quizArea = document.getElementById('quiz-area');
    const progressArea = document.getElementById('progress-area');
    const qCounter = document.getElementById('q-counter');
    const qBadge = document.getElementById('q-type-badge');
    const bar = document.getElementById('progress-fill');

    if (dailyQuestions.length === 0) {
        stopQuizTimer();
        quizArea.innerHTML = `
            <div class="quiz-card text-center" style="padding:60px 40px;">
                <div class="empty-mark">5</div>
                <h3 data-en="No quiz available yet" data-ar="لا يوجد اختبار متاح بعد">No quiz available yet</h3>
                <p class="text-muted" data-en="Your teacher hasn't published today's exam yet, or the question bank is empty. Please check back later!" data-ar="لم ينشر معلمك امتحان اليوم بعد، أو أن بنك الأسئلة فارغ. تحقق لاحقاً!">Your teacher hasn't published today's exam yet, or the question bank is empty. Please check back later!</p>
            </div>`;
        if (progressArea) progressArea.classList.add('hidden');
        return;
    }

    const q = dailyQuestions[currentQuestionIndex];
    if (!q) return;

    // Update progress UI
    if (progressArea) progressArea.classList.remove('hidden');
    if (qCounter) {
        qCounter.setAttribute('dir', 'ltr');
        qCounter.textContent = `${currentQuestionIndex + 1} / ${dailyQuestions.length}`;
    }
    if (qBadge) {
        qBadge.textContent = typeLabel(q.type);
        qBadge.className = `tag type-${q.type}`;
    }
    const pct = ((currentQuestionIndex + 1) / dailyQuestions.length) * 100;
    if (bar) bar.style.width = pct + '%';

    // Build the answering area for the question's type.
    let optionsHTML = '';

    if (q.type === 'word-box') {
        optionsHTML = wordBoxHTML(q);
    } else if (q.type === 'rewrite') {
        optionsHTML = rewriteHTML(q);
    } else if (q.options && q.options.length > 0) {
        optionsHTML = '<div class="quiz-options">';
        const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
        q.options.forEach((opt, idx) => {
            const isSelected = answers[q.id] === opt;
            optionsHTML += `
                <button class="quiz-option ${isSelected ? 'selected' : ''}" dir="ltr"
                    onclick="selectOption(this, '${q.id}', ${idx})">
                    <span class="option-letter">${letters[idx]}</span>
                    <span class="option-text">${escapeHTML(opt)}</span>
                </button>`;
        });
        optionsHTML += '</div>';
    } else {
        // Free text answer
        optionsHTML = `
            <div class="form-group" style="margin: 24px 0;">
                <input type="text" class="form-input" id="text-answer"
                    placeholder="Type your answer..." data-en="Type your answer..." data-ar="اكتب إجابتك هنا"
                    value="${escapeHTML(answers[q.id] || '')}"
                    oninput="answers['${q.id}']=this.value">
            </div>`;
    }

    const isLast = currentQuestionIndex === dailyQuestions.length - 1;
    const answered = answers[q.id] !== undefined && answers[q.id] !== '';

    quizArea.innerHTML = `
        <div class="quiz-card fade-in">
            <div class="question-text" dir="ltr">${questionBodyHTML(q, window.ui?.lang === 'ar')}</div>
            ${optionsHTML}
            <div class="quiz-actions">
                <button class="btn btn-outline" onclick="prevQuestion()" ${currentQuestionIndex === 0 ? 'disabled' : ''}>
                    ← <span data-en="Back" data-ar="رجوع">Back</span>
                </button>
                <div style="flex-grow:1; text-align:center; color:var(--text-dim); font-size:0.85rem;">
                    <span class="q-mark ${answered ? 'q-mark-ok' : ''}">${answered ? MARK_OK : MARK_DOT}</span> <span dir="ltr">${currentQuestionIndex + 1} / ${dailyQuestions.length}</span>
                </div>
                ${isLast
            ? `<button class="btn btn-primary" onclick="submitQuiz()">
                           <span data-en="Finish ✓" data-ar="إنهاء ✓">Finish ✓</span>
                       </button>`
            : `<button class="btn btn-primary" onclick="nextQuestion()">
                           <span data-en="Next →" data-ar="التالي →">Next →</span>
                       </button>`
        }
            </div>
        </div>`;

    // Re-apply current language translation to the newly injected elements
    if (window.ui) ui.translate(quizArea);
}

/* Read and complete: a passage with four numbered gaps and a word box above it.
 * Tapping a word drops it into the next empty gap, in order; tapping a filled
 * gap gives the word back. The four chosen words are kept in answers[q.id] as
 * "w1|w2|w3|w4", so the existing marking and review work unchanged. */
function wordBoxHTML(q) {
    const isAr = window.ui?.lang === 'ar';
    const words = Array.isArray(q.words) ? q.words : [];
    const gaps = (q.answers || []).length || 4;
    const chosen = String(answers[q.id] || '').split('|');
    const slots = [];
    for (let i = 0; i < gaps; i++) slots.push(chosen[i] ? chosen[i] : '');
    const used = slots.filter(Boolean);

    /* One real input per gap, numbered, sitting in the passage where the gap
       is. The word box above it is a reference she can also tap. */
    const passage = String(q.questionText || '').replace(/\[(\d)\]/g, (m, n) => {
        const i = Number(n) - 1;
        return `<span class="wb-gap-wrap"><span class="wb-gap-num">${n}</span><input
            type="text" class="wb-gap-input" dir="ltr" autocomplete="off" spellcheck="false"
            data-slot="${i}" value="${escapeHTML(slots[i] || '')}"
            oninput="wbGapInput('${q.id}', this)"
            aria-label="${isAr ? 'الفراغ ' + n : 'Gap ' + n}"></span>`;
    });

    const chips = words.map((w) => {
        const isUsed = used.indexOf(w) !== -1;
        return `<button type="button" class="wb-chip ${isUsed ? 'is-used' : ''}" ${isUsed ? 'disabled' : ''}
            onclick="wbPickWord('${q.id}', '${escapeHTML(w)}')">${escapeHTML(w)}</button>`;
    }).join('');

    return `
        <div class="wb-box">
            <span class="wb-box-title">${isAr ? 'صندوق الكلمات' : 'Word box'}</span>
            <div class="wb-chips">${chips}</div>
        </div>
        <div class="wb-passage" dir="ltr">${passage}</div>
        <div class="wb-hint">${isAr
            ? 'اكتب الكلمة في كل فراغ، أو دوس على الكلمة في الصندوق تنزل في الفراغ اللي بعده.'
            : 'Type the word in each gap, or tap a word in the box to drop it in the next gap.'}</div>`;
}

/* Typing in one gap rewrites the whole answer, so the marking always reads the
   four boxes in gap order. The chips update in place: no re-render, no lost
   caret. */
window.wbGapInput = function (qid, el) {
    const q = dailyQuestions.find((i) => i.id === qid);
    if (!q) return;
    const gaps = (q.answers || []).length || 4;
    const vals = [...document.querySelectorAll('.wb-gap-input')].map((i) => i.value.trim());
    while (vals.length < gaps) vals.push('');
    answers[qid] = vals.join('|');
    const taken = vals.filter(Boolean);
    document.querySelectorAll('.wb-chip').forEach((c) => {
        const w = c.textContent.trim();
        const isUsed = taken.indexOf(w) !== -1;
        c.classList.toggle('is-used', isUsed);
        c.disabled = isUsed;
    });
};

/* Rewrite: the original sentence, the word that must be used, and a box for the
 * whole rewritten sentence. */
function rewriteHTML(q) {
    const isAr = window.ui?.lang === 'ar';
    /* The paper sheet's shape: the sentence with the required word in brackets
       at the end of the line, and a dotted line underneath for the whole
       sentence. The answer itself is never shown here. */
    return `
        <div class="rw-line">
            <span class="rw-original">${escapeHTML(q.questionText || '')}</span>
            <span class="rw-word">(${escapeHTML(q.rewriteWord || '')})</span>
        </div>
        <input type="text" class="rw-answer-input" id="text-answer" dir="ltr"
            autocomplete="off" spellcheck="false"
            placeholder="${isAr ? 'اكتب الجملة كاملة' : 'Write the whole sentence'}"
            value="${escapeHTML(answers[q.id] || '')}"
            oninput="answers['${q.id}']=this.value">`;
}

window.wbPickWord = function (qid, word) {
    const q = dailyQuestions.find((i) => i.id === qid);
    if (!q) return;
    const gaps = (q.answers || []).length || 4;
    const slots = [...document.querySelectorAll('.wb-gap-input')].map((el) => el.value.trim());
    while (slots.length < gaps) slots.push('');
    if (slots.indexOf(word) !== -1) return;
    const slot = slots.indexOf('');
    if (slot === -1) return;
    slots[slot] = word;
    answers[qid] = slots.join('|');
    renderQuestion();
};

window.wbClearGap = function (qid, index) {
    const slots = String(answers[qid] || '').split('|');
    if (!slots[index]) return;
    slots[index] = '';
    answers[qid] = slots.join('|');
    renderQuestion();
};

/* The instruction belongs to the student's language; the English material
 * (sentence, words, options) stays untouched and LTR. */
function questionBodyHTML(q, isAr) {
    const text = String(q.questionText || '');
    const type = q.type;

    if (type === 'sentence-ordering') {
        const inside = (text.match(/\[([^\]]+)\]/) || [])[1] || '';
        const words = inside.split('/').map((w) => w.trim()).filter(Boolean).join(' / ');
        const prompt = isAr ? 'أعد ترتيب الكلمات دي:' : 'Put these words in order:';
        return `<div class="q-instruction">${prompt}</div>
                <div class="q-material" dir="ltr">${escapeHTML(words)}</div>`;
    }

    if (type === 'error-correction') {
        const sentence = text.replace(/^\s*Fix the error:\s*/i, '').trim();
        const prompt = isAr ? 'صحّح الخطأ في الجملة:' : 'Fix the error in this sentence:';
        return `<div class="q-instruction">${prompt}</div>
                <div class="q-material" dir="ltr">${escapeHTML(sentence)}</div>`;
    }

    /* A rewrite question and a complete-the-text carry their own material, so
       they get their own instruction and no second copy of the sentence. */
    if (type === 'rewrite') {
        const prompt = isAr
            ? 'أعد كتابة الجملة باستخدام الكلمة اللي بين القوسين:'
            : 'Rewrite the sentence using the word in brackets:';
        return `<div class="q-instruction">${prompt}</div>`;
    }

    if (type === 'word-box') {
        const prompt = isAr
            ? 'أكمل النص بالكلمات من الصندوق:'
            : 'Complete the text with the words from the box:';
        return `<div class="q-instruction">${prompt}</div>`;
    }

    const prompt = isAr ? 'اختر الإجابة الصحيحة:' : 'Choose the correct answer:';
    return `<div class="q-instruction">${prompt}</div>
            <div class="q-material" dir="ltr">${escapeHTML(text)}</div>`;
}

window.renderQuestion = renderQuestion;

window.selectOption = function (el, qid, idx) {
    const q = dailyQuestions.find(i => i.id === qid);
    if (!q || !q.options) return;

    const val = q.options[idx];
    el.parentElement.querySelectorAll('.quiz-option').forEach(o => o.classList.remove('selected'));
    el.classList.add('selected');
    answers[qid] = val;
    console.log(`[Student] Selected index ${idx} for ${qid}: ${val}`);
};

window.nextQuestion = function () {
    if (currentQuestionIndex < dailyQuestions.length - 1) {
        currentQuestionIndex++;
        renderQuestion();
    }
};

window.prevQuestion = function () {
    if (currentQuestionIndex > 0) {
        currentQuestionIndex--;
        renderQuestion();
    }
};

window.submitQuiz = async function (opts = {}) {
    if (isSubmitting) return;
    isSubmitting = true;
    stopQuizTimer();

    const finishBtn = document.querySelector('#quiz-area .btn-primary');
    if (finishBtn) { finishBtn.disabled = true; finishBtn.textContent = 'Submitting...'; }

    const today = getTodayString();
    // Keep the answer sheet with the result: the teacher's review needs to show
    // what the student chose next to the right answer, and the question text is
    // snapshotted so the review survives a later edit of the bank.
    // The answer key never reaches the browser: the sheet carries only what the
    // student chose, and the store marks it against the real answers.
    const answerSheet = dailyQuestions.map((q) => {
        const given = (answers[q.id] || '').toString().trim();
        return {
            qid: q.id,
            questionText: q.questionText,
            type: q.type,
            options: Array.isArray(q.options) ? q.options : [],
            chosen: given,
            words: Array.isArray(q.words) ? q.words : undefined
        };
    });
    const result = {
        score: 0,
        total: dailyQuestions.length,
        timestamp: Date.now(),
        // The grade the paper belonged to. If she moves the student up a year
        // later, this result stays in the grade it was sat in.
        gradeId: currentUser.gradeId || '',
        // Which paper this was. Kept with the result so the certificate she
        // reopens later is the same one she earned.
        kind: window.examKindFor ? window.examKindFor(currentUser.gradeId) : 'daily',
        answers: answerSheet
    };

    // Marking happens on the server, so the card shows a short marking state
    // and then the real score the store kept. A failed save is never hidden.
    hideLoading();
    window.__quizActive = false;
    quizState = 'results';
    showMarking();

    try {
        const data = DB.get();
        if (!data.dailyResults) data.dailyResults = {};
        if (!data.dailyResults[currentUser.id]) data.dailyResults[currentUser.id] = {};
        data.dailyResults[currentUser.id][today] = result;

        const synced = await DB.save(data);
        if (!synced) throw new Error('not-synced');

        const freshStudent = DB.get().users?.students?.[currentUser.id];
        if (freshStudent) currentUser.totalScore = freshStudent.totalScore || 0;
        window.__lastResult = result;

        // The store marked the paper: show its score and its per-question marks.
        const stored = DB.get().dailyResults?.[currentUser.id]?.[today];
        const graded = stored || result;
        cachedResults = {
            score: Number(graded.score) || 0,
            total: Number(graded.total) || dailyQuestions.length,
            answers: Array.isArray(graded.answers) ? graded.answers : [],
            timestamp: graded.timestamp
        };
        quizState = 'results';
        showResult(cachedResults.score, cachedResults.total);
        setSaveStatus('saved');

        // The server keeps the first submission of the day. If another device
        // beat this one, show what was actually stored rather than our copy.
        DB.reloadFromServer().then(() => {
            const stored = DB.get().dailyResults?.[currentUser.id]?.[today];
            if (stored && Number(stored.timestamp) !== Number(result.timestamp)) {
                cachedResults = stored;
                quizState = 'completed';
                showAlreadyCompleted(stored);
            }
        }).catch(() => {});
    } catch (e) {
        console.error('Submit error:', e);
        window.__lastResult = result;
        showSubmitFailed();
    }
};

/* The result card tells the student exactly where the save stands. */
function setSaveStatus(state) {
    const host = document.getElementById('save-status');
    if (!host) return;
    const isAr = window.ui?.lang === 'ar';
    if (state === 'saving') {
        host.className = 'save-status is-saving';
        host.innerHTML = isAr ? 'بيتم حفظ نتيجتك…' : 'Saving your result…';
        return;
    }
    if (state === 'saved') {
        host.className = 'save-status is-saved';
        host.innerHTML = isAr ? '✓ نتيجتك اتسجلت' : '✓ Your result is saved';
        setTimeout(() => { if (host.classList.contains('is-saved')) host.innerHTML = ''; }, 2500);
        return;
    }
    host.className = 'save-status is-failed';
    host.innerHTML = isAr
        ? 'نتيجتك محفوظة على الجهاز ده بس، ولسه ما وصلتش للسيرفر. <button type="button" class="btn btn-outline btn-sm" onclick="retrySaveResult()">جرّب تاني</button>'
        : 'Your result is saved on this device only and has not reached the server. <button type="button" class="btn btn-outline btn-sm" onclick="retrySaveResult()">Try again</button>';
}

window.retrySaveResult = async function () {
    const result = window.__lastResult;
    if (!result || !currentUser) return;
    setSaveStatus('saving');
    try {
        const data = DB.get();
        data.dailyResults = data.dailyResults || {};
        data.dailyResults[currentUser.id] = data.dailyResults[currentUser.id] || {};
        data.dailyResults[currentUser.id][getTodayString()] = result;
        const synced = await DB.save(data);
        if (!synced) throw new Error('not-synced');
        const fresh = DB.get().users?.students?.[currentUser.id];
        if (fresh) currentUser.totalScore = fresh.totalScore || 0;
        const stored = DB.get().dailyResults?.[currentUser.id]?.[getTodayString()];
        if (stored) {
            cachedResults = {
                score: Number(stored.score) || 0,
                total: Number(stored.total) || 0,
                answers: Array.isArray(stored.answers) ? stored.answers : [],
                timestamp: stored.timestamp
            };
            quizState = 'results';
            showResult(cachedResults.score, cachedResults.total);
        }
        setSaveStatus('saved');
    } catch (e) {
        setSaveStatus('failed');
    }
};

/* A result of 80% or more earns the certificate. It is drawn once on a canvas,
   so the picture she downloads and the page she prints are the same thing. */
async function mountCertificate(score, total, kind) {
    if (!window.Certificate || !window.Certificate.eligible(score, total)) return;
    const host = document.getElementById('certificate-block');
    const canvas = document.getElementById('certificate-canvas');
    if (!host || !canvas) return;
    // The certificate is English, so the grade and the signature are taken in
    // English too, whatever language the site around it is showing.
    const grade = (window.getGrades ? window.getGrades() : []).find((g) => g.id === currentUser?.gradeId);
    const signName = typeof window.getTeacherNameEn === 'function'
        ? window.getTeacherNameEn()
        : 'Teacher';
    try {
        const built = await window.Certificate.build({
            // English certificate: prefer her registered Latin name when the
            // record has one, otherwise the name she is actually registered by.
            studentName: String(currentUser?.nameEn || '').trim() || window.displayName(currentUser),
            score,
            total,
            examName: 'Daily Exam',
            examKind: kind === 'final' ? 'final' : 'daily',
            gradeLabel: grade ? (grade.nameEn || '') : '',
            date: window.Certificate.formatDate(),
            teacherName: signName,
            logo: 'img/icon-192.png'
        });
        canvas.width = built.width;
        canvas.height = built.height;
        canvas.getContext('2d').drawImage(built, 0, 0);
        canvas.dataset.student = window.displayName(currentUser);
        host.classList.remove('hidden');
    } catch (e) {
        console.error('Certificate render failed:', e);
    }
}

window.downloadCertificate = function () {
    const canvas = document.getElementById('certificate-canvas');
    if (canvas && window.Certificate) window.Certificate.download(canvas, canvas.dataset.student);
};

window.printCertificate = function () {
    // Printing the page itself would carry the whole results screen onto paper,
    // so we print a clean sheet that holds nothing but the certificate.
    const canvas = document.getElementById('certificate-canvas');
    if (!canvas) return;
    let url;
    try { url = canvas.toDataURL('image/png'); } catch (e) { window.print(); return; }
    const win = window.open('', '_blank');
    if (!win) { window.print(); return; }
    win.document.open();
    win.document.write('<!doctype html><html><head><meta charset="utf-8">'
        + '<title>Certificate of Excellence</title>'
        + '<style>@page{size:A4 landscape;margin:0}html,body{margin:0;padding:0;background:#fff}'
        + 'img{display:block;width:100%;height:auto}</style></head><body>'
        + '<img src="' + url + '" alt="certificate"></body></html>');
    win.document.close();
    win.focus();
    setTimeout(function () { try { win.print(); } catch (e) {} }, 300);
};

/* The paper is on its way to be marked: a short, honest state instead of a
   score the browser cannot work out any more. */
function showMarking() {
    const isAr = window.ui?.lang === 'ar';
    const container = document.getElementById('quiz-area');
    if (!container) return;
    container.innerHTML = `
        <div class="quiz-card text-center fade-in" style="padding:60px 40px;">
            <div id="save-status" class="save-status is-saving"></div>
            <h2 class="hero-title mb-2" style="font-size:1.5rem;" data-en="Marking your answers…" data-ar="بنصحّح إجاباتك…">${isAr ? 'بنصحّح إجاباتك…' : 'Marking your answers…'}</h2>
            <p class="text-muted" data-en="One moment." data-ar="لحظة واحدة.">${isAr ? 'لحظة واحدة.' : 'One moment.'}</p>
        </div>`;
    if (window.ui) ui.translate(container);
}

/* Nothing was marked because nothing reached the store. Say so plainly and
   offer the retry, rather than showing a score that was never saved. */
function showSubmitFailed() {
    const isAr = window.ui?.lang === 'ar';
    const container = document.getElementById('quiz-area');
    if (!container) return;
    container.innerHTML = `
        <div class="quiz-card text-center fade-in" style="padding:60px 40px;">
            <div id="save-status" class="save-status is-failed"></div>
            <h2 class="hero-title mb-2" style="font-size:1.5rem;">${isAr ? 'لسه ما اتسلمتش' : 'Not submitted yet'}</h2>
            <p class="text-muted mb-4">${isAr ? 'إجاباتك محفوظة على الجهاز ده ولسه ما وصلتش للسيرفر، فمافيش نتيجة تتحسب.' : 'Your answers are saved on this device but never reached the server, so there is no score yet.'}</p>
            <button class="btn btn-primary" onclick="retrySaveResult()">${isAr ? 'جرّب تاني' : 'Try again'}</button>
        </div>`;
    if (window.ui) ui.translate(container);
}

function showResult(score, total) {
    const pct = Math.round((score / total) * 100);
    const resultKind = window.examKindFor ? window.examKindFor(currentUser?.gradeId) : 'daily';
    const msg = pct >= 80
        ? { en: 'Strong result.', ar: 'نتيجة ممتازة.' }
        : pct >= 60
            ? { en: 'Good work — keep going.', ar: 'عمل جيد — واصل.' }
            : { en: 'Review the answers below.', ar: 'راجع الإجابات أدناه.' };

    const bar = document.getElementById('progress-fill');
    if (bar) bar.style.width = '100%';

    const container = document.getElementById('quiz-area');
    container.innerHTML = `
        <div class="quiz-card text-center fade-in" style="padding:60px 40px;">
            <div id="result-reminder" class="mb-4"></div>
            <div id="save-status" class="save-status"></div>
            <div class="exam-kind-line"><span class="exam-kind-badge ${resultKind}">${window.examKindLabel(resultKind)}</span></div>
            <div style="font-size:2.5rem; font-weight:700; margin-bottom:20px; color:var(--primary);">${score}/${total}</div>
            <h2 class="hero-title mb-2" style="font-size:1.75rem;" data-en="${msg.en}" data-ar="${msg.ar}">${msg.en}</h2>
            <p class="text-muted mb-4" data-en="Today's quiz is complete." data-ar="اكتمل اختبار اليوم.">Today's quiz is complete.</p>

            <div class="score-ring" style="
                width:140px; height:140px; border-radius:50%;
                background: conic-gradient(var(--primary) ${pct * 3.6}deg, var(--border) 0deg);
                display:flex; align-items:center; justify-content:center;
                margin: 0 auto 32px; position:relative;">
                <div style="width:110px; height:110px; background:var(--bg-card); border-radius:50%;
                    display:flex; flex-direction:column; align-items:center; justify-content:center;">
                    <span style="font-size:1.8rem; font-weight:900; color:var(--primary);">${score}/${total}</span>
                    <span style="font-size:0.75rem; color:var(--text-dim);">${pct}%</span>
                </div>
            </div>

            <div class="quiz-review mb-4" style="text-align:left; max-width:480px; margin:0 auto 32px;">
                ${(cachedResults?.answers?.length
            ? cachedResults.answers
            : (DB.get().dailyResults?.[currentUser?.id]?.[getTodayString()]?.answers || [])).map((a, i) => {
        const q = { questionText: a.questionText || '' };
        const ok = a.ok === true;
        return `
                    <div style="display:flex; justify-content:space-between; align-items:center;
                        padding:12px 16px; margin-bottom:10px; border-radius:12px;
                        background:${ok ? 'rgba(16,185,129,0.06)' : 'rgba(239,68,68,0.06)'};
                        border:1px solid ${ok ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)'};">
                        <span style="font-size:0.9rem; flex:1; font-weight:500; display:flex; gap:8px; align-items:baseline;">
                            <span>${window.currentLang() === 'ar' ? 'س' : 'Q'}${i + 1}:</span>
                            <span class="review-q" dir="ltr">${escapeHTML(q.questionText.substring(0, 40))}${q.questionText.length > 40 ? '...' : ''}</span>
                        </span>
                        <span class="q-mark ${ok ? 'q-mark-ok' : 'q-mark-no'}">${ok ? MARK_OK : MARK_NO}</span>
                    </div>`;
    }).join('')}
            </div>

            <!-- Certificate of appreciation: only for a result of 80% or more. -->
            <div id="certificate-block" class="certificate-block hidden">
                <div class="certificate-frame">
                    <canvas id="certificate-canvas" role="img"
                        aria-label="شهادة تقدير"></canvas>
                </div>
                <div class="certificate-actions">
                    <button class="btn btn-primary" onclick="downloadCertificate()"
                        data-en="Download the certificate" data-ar="تحميل الشهادة (صورة)">تحميل الشهادة (صورة)</button>
                    <button class="btn btn-outline" onclick="printCertificate()"
                        data-en="Print" data-ar="طباعة">طباعة</button>
                </div>
            </div>

            <div class="d-flex gap-3 justify-content-center flex-wrap">
                <a href="leaderboard.html" class="btn btn-primary" data-en="View rankings" data-ar="عرض الترتيب">View rankings</a>
                <button class="btn btn-outline" onclick="location.reload()" data-en="↩ Done" data-ar="↩ تم">↩ Done</button>
            </div>
        </div>`;

    mountCertificate(score, total, resultKind);

    if (window.Reminders) {
        Reminders.mount(document.getElementById('result-reminder'), currentUser?.id, { dismissible: true, level: Reminders.maxLevelFor(currentUser?.gradeId) });
    }

    if (window.ui) ui.translate(container);

    // Update global points display
    const scoreDisplay = document.getElementById('nav-score-display');
    if (scoreDisplay) scoreDisplay.textContent = fmtPoints(currentUser.totalScore);
}

// ── Profile: photo + Arabic/English names ───────────────────────────────
let studentPhotoDraft = {};

function renderStudentProfileCard(user) {
    const host = document.getElementById('student-avatar-preview');
    if (host) host.innerHTML = avatarHTML(user, 96);
    const ar = document.getElementById('profile-name-ar');
    if (ar) ar.value = user?.nameAr || user?.name || '';
    // The English name is its own field, not a copy of the Arabic one: it is
    // what the certificate prints, so it stays empty until she fills it in.
    const en = document.getElementById('profile-name');
    if (en) en.value = user?.nameEn || '';
}

window.changeStudentPhoto = async function (presetUrl) {
    const url = presetUrl || await pickProfilePhoto();
    if (!url) return;
    studentPhotoDraft.photo = url;
    const host = document.getElementById('student-avatar-preview');
    if (host) {
        host.innerHTML = `<img class="avatar-circle avatar-photo" src="${url}" width="96" height="96"
            style="width:96px;height:96px;object-fit:cover;">`;
    }
};

window.removeStudentPhoto = function () {
    studentPhotoDraft.photo = null;
    const host = document.getElementById('student-avatar-preview');
    if (host) host.innerHTML = avatarHTML({ ...currentUser, photo: null }, 96);
};

// Profile update
window.updateProfile = async function () {
    const nameEl = document.getElementById('profile-name');
    const nameArEl = document.getElementById('profile-name-ar');
    const nameEn = nameEl?.value.trim();
    const nameAr = nameArEl?.value.trim();
    if (!nameEn && !nameAr) {
        return showToast(tt('Write at least one name.', 'اكتب اسم واحد على الأقل.'), 'error');
    }

    showLoading();
    try {
        // The two names are kept apart: the Arabic one is how she appears in the
        // app, the English one is what the certificate prints. Either may be
        // empty, and clearing the English name removes it rather than copying
        // the Arabic one into it.
        const patch = {
            nameAr: nameAr || '',
            nameEn: nameEn || '',
            name: nameAr || nameEn || currentUser?.name || ''
        };
        if (studentPhotoDraft.photo !== undefined) patch.photo = studentPhotoDraft.photo;
        await rtdb.ref(`users/students/${currentUser.id}`).update(patch);
        Object.assign(currentUser, patch);
        if (!patch.nameEn) delete currentUser.nameEn;
        if (studentPhotoDraft.photo === null) currentUser.photo = null;
        studentPhotoDraft = {};

        renderStudentProfileCard(currentUser);
        const welcomeMsg = document.getElementById('welcome-msg');
        if (welcomeMsg) {
            welcomeMsg.setAttribute('data-en', `Hello, ${currentUser.nameEn || currentUser.name}`);
            welcomeMsg.setAttribute('data-ar', `مرحباً، ${currentUser.nameAr || currentUser.name}`);
            if (window.ui) ui.translate(welcomeMsg);
        }

        const navName = document.getElementById('nav-user-name');
        if (navName) navName.textContent = window.displayName(currentUser);
        const navAvatar = document.getElementById('nav-avatar');
        if (navAvatar) navAvatar.innerHTML = avatarHTML(currentUser, 32);

        hideLoading();
        showToast(tt('Profile saved.','تم حفظ الملف الشخصي.'), 'success');
    } catch (e) {
        hideLoading();
        showToast(tt('Could not save the profile.','تعذّر حفظ الملف الشخصي.'), 'error');
    }
};

// Tab switching
window.switchTab = function (tab) {
    document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(`${tab}-section`)?.classList.remove('hidden');
    document.getElementById(`tab-${tab}`)?.classList.add('active');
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
