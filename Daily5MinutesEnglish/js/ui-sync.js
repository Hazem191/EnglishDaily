/* ========================================
   Global UI Sync (Theme & Language)
   Fully covers all pages & dynamic content
   ======================================== */

// Arabic by default everywhere: she reads Arabic, and the students who arrive
// from her link do too. The toggle always wins once it has been used, and a
// saved choice persists across pages.
const ARABIC_BY_DEFAULT = true;

const UI = {
    theme: localStorage.getItem('theme') || 'dark',
    lang: localStorage.getItem('lang') || (ARABIC_BY_DEFAULT ? 'ar' : 'en'),

    init() {
        this.applyTheme(this.theme);
        this.applyLang(this.lang);

        // React to storage changes from other tabs
        window.addEventListener('storage', (e) => {
            if (e.key === 'theme') this.applyTheme(e.newValue);
            if (e.key === 'lang') this.applyLang(e.newValue);
        });

        // Wire up buttons once DOM is ready
        const onReady = () => {
            const themeBtn = document.getElementById('theme-toggle');
            const langBtn = document.getElementById('lang-toggle');
            if (themeBtn) themeBtn.onclick = () => this.toggleTheme();
            if (langBtn) langBtn.onclick = () => this.toggleLang();

            // Smart Home/Brand Navigation
            this.setupSmartHomeLinks();

            // Tables turn into cards on a phone (css/style.css); the cards need
            // each column's name beside its value.
            TABLE_LABELS.start();

            // Password fields get their reveal button here, so it works on every
            // page that loads this file, including fields built later.
            PASSWORD_TOGGLES.start();
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', onReady);
        } else {
            onReady();
        }
    },

    setupSmartHomeLinks() {
        const user = JSON.parse(localStorage.getItem('logged_user'));
        if (!user) return;

        // Find all links to index.html or with .brand class or .nav-link saying Home
        const links = document.querySelectorAll('a[href="index.html"], a.brand, a.nav-link');
        links.forEach(a => {
            const txt = a.textContent.toLowerCase().trim();
            const isHome = (txt === 'home' || txt === 'الرئيسية' || a.classList.contains('brand')) && !a.hasAttribute('data-force-index');
            const path = window.location.pathname;

            if (isHome && !path.includes('login.html')) {
                // Determine dashboard based on role from DB
                const data = JSON.parse(localStorage.getItem('daily_english_db') || '{}');
                const isAdmin = data.users?.admins?.[user.uid];
                const target = isAdmin ? 'teacher.html' : 'student.html';

                // Point "Home" at the dashboard but keep its label: the navbar
                // already has a Dashboard button on some pages.
                a.href = target;
            }
        });
    },

    toggleTheme() {
        this.theme = this.theme === 'dark' ? 'light' : 'dark';
        this.applyTheme(this.theme);
        localStorage.setItem('theme', this.theme);
    },

    toggleLang() {
        this.lang = this.lang === 'en' ? 'ar' : 'en';
        this.applyLang(this.lang);
        localStorage.setItem('lang', this.lang);
    },

    applyTheme(t) {
        document.documentElement.setAttribute('data-theme', t);
        const btn = document.getElementById('theme-toggle');
        if (!btn) return;
        // A sun and a moon, drawn as SVG so they cannot render as tofu. The
        // button shows the theme you would switch TO, and says so out loud.
        const isAr = this.lang === 'ar';
        const sun = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></g></svg>';
        const moon = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.7 8.7 0 1 0 11.1 11.1z" fill="currentColor"/></svg>';
        btn.innerHTML = t === 'dark' ? sun : moon;
        const label = t === 'dark'
            ? (isAr ? 'الوضع الفاتح' : 'Switch to light mode')
            : (isAr ? 'الوضع الغامق' : 'Switch to dark mode');
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
    },

    applyLang(l) {
        this.lang = l;
        document.documentElement.setAttribute('lang', l);
        document.documentElement.setAttribute('dir', l === 'ar' ? 'rtl' : 'ltr');
        document.body.setAttribute('dir', l === 'ar' ? 'rtl' : 'ltr');
        document.body.classList.toggle('lang-ar', l === 'ar');

        const langBtn = document.getElementById('lang-toggle');
        if (langBtn) {
            // The button names the language you switch TO, in that language.
            langBtn.textContent = l === 'ar' ? 'English' : 'العربية';
            langBtn.setAttribute('aria-label', l === 'ar' ? 'Switch to English' : 'التبديل إلى العربية');
            langBtn.setAttribute('title', l === 'ar' ? 'Switch to English' : 'التبديل إلى العربية');
        }

        const brandLogo = document.getElementById('brand-logo');
        if (brandLogo) {
            brandLogo.alt = l === 'ar' ? 'ديلي إنجلش' : 'Daily English';
        }

        // 1. Translate static content
        this.translate(document.body);

        // 2. Notify dynamic modules: anything rendered from a template has to
        // be rebuilt, or its generated strings stay in the old language.
        if (window.renderQuestion) window.renderQuestion();
        if (typeof window.refreshDynamicContent === 'function') window.refreshDynamicContent();
        if (window.initPage) window.initPage();
        if (window.TABLE_LABELS) window.TABLE_LABELS.run();
        if (window.PASSWORD_TOGGLES) window.PASSWORD_TOGGLES.run();
    },

    translate(root = document.body) {
        const l = this.lang;
        root.querySelectorAll('[data-en]').forEach(el => {
            const val = el.getAttribute(`data-${l}`);
            if (!val) return;
            if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') el.placeholder = val;
            else if (el.tagName === 'OPTION' || el.tagName === 'IMG') { if (el.tagName === 'IMG') el.alt = val; else el.textContent = val; }
            else el.textContent = val;

            const title = el.getAttribute(`data-${l}-title`);
            if (title) el.title = title;
        });
    }
};

/* ========================================
   Table labels
   Below 700px a table row becomes a card, so each cell has to say which
   column it came from. The header text is copied onto the cells as
   data-label, and re-copied whenever a table re-renders or the language
   changes, since both rebuild the markup.
   ======================================== */
const TABLE_LABELS = (() => {
    let queued = false;

    function labelTable(table) {
        const heads = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
        if (!heads.length) return;
        table.querySelectorAll('tbody tr').forEach((tr) => {
            Array.from(tr.children).forEach((cell, i) => {
                const label = heads[i] || '';
                if (!label) {
                    cell.removeAttribute('data-label');
                } else if (cell.getAttribute('data-label') !== label) {
                    cell.setAttribute('data-label', label);
                }
            });
        });
    }

    function run() {
        queued = false;
        document.querySelectorAll('table.students-table, table.leaderboard-table').forEach(labelTable);
    }

    function schedule() {
        if (queued) return;
        queued = true;
        requestAnimationFrame(run);
    }

    function start() {
        run();
        // Only markup changes matter; writing data-label does not fire these.
        new MutationObserver(schedule).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
        });
    }

    return { run, schedule, start };
})();

/* ============================================================
   Password reveal buttons
   Every password field gets one drawn eye that turns into a
   crossed-out eye while the password is visible. The icon is
   inline SVG, so no icon font or emoji can render it as a
   mangled glyph, and the button carries a real Arabic or
   English name for screen readers plus a 44px tap target.
   ============================================================ */
const PASSWORD_TOGGLES = (() => {
    const EYE =
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
        'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
        '<path d="M2.2 12s3.7-6.6 9.8-6.6S21.8 12 21.8 12s-3.7 6.6-9.8 6.6S2.2 12 2.2 12z"/>' +
        '<circle cx="12" cy="12" r="3.1"/></svg>';
    const EYE_OFF =
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
        'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
        '<path d="M2.2 12s3.7-6.6 9.8-6.6S21.8 12 21.8 12s-3.7 6.6-9.8 6.6S2.2 12 2.2 12z"/>' +
        '<circle cx="12" cy="12" r="3.1"/>' +
        '<path d="M4.2 19.8L19.8 4.2"/></svg>';

    const arabic = () => (document.documentElement.getAttribute('lang') || 'ar') === 'ar';

    function label(visible) {
        if (arabic()) return visible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
        return visible ? 'Hide password' : 'Show password';
    }

    /* Only touch the DOM when something actually changed: the mutation
       observer below watches the whole body, and a repaint on every pass
       would feed itself forever. */
    function paint(btn, input) {
        const visible = input.type === 'text';
        const key = (visible ? 'v' : 'h') + (arabic() ? 'ar' : 'en');
        if (btn.dataset.iconKey === key) return;
        btn.dataset.iconKey = key;
        btn.innerHTML = visible ? EYE_OFF : EYE;
        const text = label(visible);
        btn.setAttribute('aria-label', text);
        btn.setAttribute('title', text);
        btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    }

    function enhance(input) {
        if (!input || input.dataset.passToggle === 'on') return;
        input.dataset.passToggle = 'on';

        let wrap = input.parentElement;
        if (!wrap || !wrap.classList.contains('pass-wrapper')) {
            wrap = document.createElement('div');
            wrap.className = 'pass-wrapper';
            input.parentNode.insertBefore(wrap, input);
            wrap.appendChild(input);
        }
        // Older hand-written buttons go, so the field ends up with exactly one.
        wrap.querySelectorAll('.pass-toggle').forEach((b) => b.remove());

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pass-toggle';
        if (input.id) btn.setAttribute('aria-controls', input.id);
        btn.addEventListener('click', () => {
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            paint(btn, input);
            input.focus({ preventScroll: true });
        });
        wrap.appendChild(btn);
        paint(btn, input);
    }

    function run() {
        document.querySelectorAll('input[type="password"], input[data-pass-toggle="on"]').forEach(enhance);
        document.querySelectorAll('.pass-wrapper').forEach((wrap) => {
            const input = wrap.querySelector('input');
            const btn = wrap.querySelector('.pass-toggle');
            if (input && btn) paint(btn, input);
        });
    }

    let queued = false;
    function schedule() {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; run(); });
    }

    function start() {
        run();
        new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }

    return { run, schedule, start };
})();

window.PASSWORD_TOGGLES = PASSWORD_TOGGLES;

window.TABLE_LABELS = TABLE_LABELS;

UI.init();
window.ui = UI;
