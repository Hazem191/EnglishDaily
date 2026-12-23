/* ========================================
   Authentication Module
   Handles login and registration for
   student and teacher roles.
   ======================================== */

document.addEventListener('DOMContentLoaded', () => {

    // ── If already logged in, redirect immediately ──
    // On the teacher sign-in page a student session must NOT bounce the visitor
    // away: a teacher has to be able to sign in from a shared phone.
    const isTeacherLoginPage = !!document.getElementById('admin-login-form');
    auth.onAuthStateChanged(async (user) => {
        if (!user) { hideLoading(); return; }
        try {
            // Wait for DB to be fully loaded before reading it (race-condition fix)
            await DB.initPromise;
            const data = DB.get();
            const isTeacher = !!(data.users?.admins?.[user.uid] || user.role === 'teacher');
            const isStudent = !!(data.users?.students?.[user.uid] || user.role === 'student');

            if (isTeacherLoginPage && !isTeacher) { hideLoading(); return; }

            if (isTeacher) {
                window.location.href = 'teacher.html'; return;
            }
            if (isStudent) {
                window.location.href = 'student.html'; return;
            }
        } catch (e) { console.error('Auth redirect check:', e); }
        hideLoading();
    });

    // ── Tab Switching ──
    const loginTab = document.getElementById('tab-login');
    // The grade list is hers to edit, so the register form reads it from the
    // server instead of carrying a copy of the three defaults.
    (async () => {
        const sel = document.getElementById('register-grade');
        if (!sel) return;
        let grades = [];
        try {
            const res = await fetch('/api/db', { credentials: 'same-origin' });
            const body = await res.json();
            grades = Array.isArray(body?.config?.grades) ? body.config.grades : [];
        } catch (e) { grades = []; }
        if (!grades.length) {
            grades = [
                { id: 'p1', nameEn: 'First primary', nameAr: 'أولى ابتدائي' },
                { id: 'p2', nameEn: 'Second primary', nameAr: 'تانية ابتدائي' },
                { id: 'p3', nameEn: 'Third primary', nameAr: 'تالتة ابتدائي' },
                { id: 'p4', nameEn: 'Fourth primary', nameAr: 'رابعة ابتدائي' },
                { id: 'p5', nameEn: 'Fifth primary', nameAr: 'خامسة ابتدائي' },
                { id: 'p6', nameEn: 'Sixth primary', nameAr: 'سادسة ابتدائي' },
                { id: 'g1', nameEn: 'First prep', nameAr: 'أولى إعدادي' },
                { id: 'g2', nameEn: 'Second prep', nameAr: 'تانية إعدادي' },
                { id: 'g3', nameEn: 'Third prep', nameAr: 'تالتة إعدادي' }
            ];
        }
        const isAr = window.currentLang ? window.currentLang() === 'ar' : false;
        sel.innerHTML = grades.map((g) => `<option value="${g.id}">${isAr ? (g.nameAr || g.nameEn) : (g.nameEn || g.nameAr)}</option>`).join('');
    })();

    const registerTab = document.getElementById('tab-register');
    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');

    if (loginTab && registerTab) {
        loginTab.addEventListener('click', () => {
            loginTab.classList.add('active');
            registerTab.classList.remove('active');
            loginForm?.classList.remove('hidden');
            registerForm?.classList.add('hidden');
        });
        registerTab.addEventListener('click', () => {
            registerTab.classList.add('active');
            loginTab.classList.remove('active');
            registerForm?.classList.remove('hidden');
            loginForm?.classList.add('hidden');
        });
    }

    // ── Login Form ──
    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('login-email').value.trim();
            const password = document.getElementById('login-password').value;
            const errorEl = document.getElementById('login-error');
            const submitBtn = loginForm.querySelector('button[type="submit"]');

            errorEl.textContent = '';

            if (!email || !password) {
                errorEl.textContent = window.tt ? tt('Please fill in all fields.', 'املأ كل الحقول.') : 'Please fill in all fields.';
                return;
            }

            submitBtn.disabled = true;
            submitBtn.innerHTML = '<div class="spinner spinner-sm"></div><span>'
                + (window.ui?.lang === 'ar' ? 'جاري الدخول…' : 'Signing in…')
                + '</span>';

            try {
                await DB.initPromise;

                if (!DB.serverReachable && DB.lastSyncError) {
                    console.warn('Server sync issue:', DB.lastSyncError);
                }

                const credential = await auth.signInWithEmailAndPassword(email, password);
                const role = credential.role || credential.user?.role;

                if (role === 'teacher') {
                    showToast(tt('Signed in.','تم تسجيل الدخول.'), 'success');
                    setTimeout(() => window.location.href = 'teacher.html', 600);
                    return;
                }

                if (role === 'student') {
                    const name = credential.user?.name || 'Student';
                    showToast(`Welcome back, ${name}.`, 'success');
                    setTimeout(() => window.location.href = 'student.html', 600);
                    return;
                }

                errorEl.textContent = window.tt ? tt('Incorrect email or password.', 'البريد أو كلمة المرور غير صحيحة.') : 'Incorrect email or password.';
                localStorage.removeItem('logged_user');
                auth.currentUser = null;
            } catch (error) {
                console.error('Login error:', error);
                const isAr = window.ui?.lang === 'ar';
                const en = (ar, e) => (isAr ? ar : e);
                const msgs = {
                    'auth/suspended': window.ui?.lang === 'ar'
                        ? 'حسابك موقوف. كلّم المعلمة.'
                        : 'Your account is suspended. Talk to your teacher.',
                    'auth/wrong-password': en('البريد أو كلمة المرور غير صحيحة.', 'Incorrect email or password.'),
                    'auth/invalid-email': en('البريد الإلكتروني غير صحيح.', 'Invalid email address.'),
                    'auth/too-many-requests': en('محاولات كتير. جرّب بعد شوية.', 'Too many attempts. Try again later.'),
                    'auth/invalid-credential': en('البريد أو كلمة المرور غير صحيحة.', 'Incorrect email or password.'),
                    'auth/user-not-found': en('البريد أو كلمة المرور غير صحيحة.', 'Incorrect email or password.'),
                    'auth/network': window.ui?.lang === 'ar'
                        ? 'تعذر الاتصال بالسيرفر. تحقق من الإنترنت وحاول مرة أخرى.'
                        : 'Cannot reach server. Check your internet connection.',
                    'auth/server-error': window.ui?.lang === 'ar'
                        ? 'خطأ من السيرفر. حاول مرة أخرى بعد قليل.'
                        : 'Server error. Please try again.',
                    'auth/unsupported': window.ui?.lang === 'ar'
                        ? 'افتح الموقع عبر HTTPS (الرابط الرسمي على Vercel).'
                        : 'Open the site via HTTPS (official Vercel link).',
                };
                errorEl.textContent = msgs[error.code] || en('البريد أو كلمة المرور غير صحيحة.', 'Incorrect email or password.');
            } finally {
                /* Put the button back exactly as it was: the login button says
                   "Sign in" / "دخول", never the landing-page call to action. */
                submitBtn.disabled = false;
                submitBtn.innerHTML = '';
                submitBtn.textContent = (window.ui?.lang === 'ar')
                    ? (submitBtn.dataset.ar || 'دخول')
                    : (submitBtn.dataset.en || 'Sign in');
            }
        });
    }

    // ── Register Form ──
    if (registerForm) {
        registerForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const name = document.getElementById('register-name').value.trim();
            const email = document.getElementById('register-email').value.trim();
            const password = document.getElementById('register-password').value;
            const confirmPassword = document.getElementById('register-confirm-password')?.value;
            const errorEl = document.getElementById('register-error');
            const submitBtn = registerForm.querySelector('button[type="submit"]');

            errorEl.textContent = '';

            // Validate fields
            if (!name || !email || !password) {
                errorEl.textContent = window.tt ? tt('Please fill in all fields.', 'املأ كل الحقول.') : 'Please fill in all fields.';
                return;
            }

            if (password.length < 6) {
                errorEl.textContent = window.ui?.lang === 'ar'
                    ? 'يجب أن تكون كلمة المرور 6 أحرف على الأقل.'
                    : 'Password must be at least 6 characters.';
                return;
            }

            if (confirmPassword !== undefined && password !== confirmPassword) {
                errorEl.textContent = window.ui?.lang === 'ar'
                    ? 'كلمتا المرور غير متطابقتين.'
                    : 'Passwords do not match.';
                return;
            }

            submitBtn.disabled = true;
            submitBtn.innerHTML = '<div class="spinner spinner-sm"></div> Creating account...';

            try {
                await DB.initPromise;

                const gradeId = document.getElementById('register-grade')?.value || '';
                if (!gradeId) {
                    if (errorEl) errorEl.textContent = window.ui?.lang === 'ar' ? 'اختر صفك الأول.' : 'Choose your grade first.';
                    return;
                }
                const classCode = (document.getElementById('register-class-code')?.value || '').trim();
                if (!classCode) {
                    if (errorEl) errorEl.textContent = window.ui?.lang === 'ar' ? 'اكتب كود الفصل اللي معلمتك ادتهولك.' : 'Enter the class code your teacher gave you.';
                    return;
                }
                const response = await serverAuthRequest({ action: 'register', name, email, password, gradeId, classCode });

                if (response.ok) {
                    const user = await response.json();
                    auth.currentUser = { uid: user.uid, email: user.email, role: user.role, name: user.name };
                    localStorage.setItem('logged_user', JSON.stringify(auth.currentUser));
                    await DB.reloadFromServer();
                    showToast('Account created. Redirecting…', 'success');
                    setTimeout(() => window.location.href = 'student.html', 800);
                    return;
                }

                const errBody = await response.json().catch(() => ({}));
                const isAr = window.ui?.lang === 'ar';
                const say = (ar, en) => { errorEl.textContent = isAr ? ar : en; };
                const detail = errBody.message || errBody.error || ('HTTP ' + response.status);

                if (response.status === 403 && errBody.error === 'class-code') {
                    say('كود الفصل غير صحيح. اطلبه من معلمتك واكتبه زي ما هو.',
                        'That class code is not right. Ask your teacher and copy it exactly.');
                } else if (response.status === 403 && errBody.rejected) {
                    say('الإيميل ده اترفض قبل كده. كلّم معلمتك.',
                        'This email was rejected before. Talk to your teacher.');
                } else if (response.status === 409) {
                    say('الإيميل ده متسجل بالفعل. جرّب تسجيل الدخول بدل التسجيل.',
                        'That email is already registered. Try signing in instead.');
                } else if (response.status === 400) {
                    say(detail || 'البيانات ناقصة. راجع الحقول.', detail || 'Some fields are missing.');
                } else if (response.status === 429) {
                    say('محاولات كتير. استنى شوية وجرّب تاني.', 'Too many attempts. Wait a moment and try again.');
                } else {
                    say('حصل خطأ على السيرفر: ' + detail, 'Server error: ' + detail);
                }
            } catch (error) {
                console.error('Registration error:', error);
                errorEl.textContent = window.ui?.lang === 'ar'
                    ? 'تعذر الاتصال بالسيرفر. تحقق من الإنترنت وحاول مرة أخرى.'
                    : 'Cannot reach server. Check your internet connection.';
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<span data-en="Create My Account" data-ar="إنشاء حسابي">Create My Account</span>';
                if (window.ui) ui.translate(submitBtn);
            }
        });
    }
});

// ── Password toggle helper (kept for older markup) ──
// The button itself is built by js/ui-sync.js on every password field; this
// just forwards to it so an old onclick still works.
window.togglePasswordView = function (inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const wrap = input.closest('.pass-wrapper');
    const button = wrap ? wrap.querySelector('.pass-toggle') : (btn || null);
    if (button) button.click();
    else input.type = input.type === 'password' ? 'text' : 'password';
};
