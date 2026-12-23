/* ========================================
   Reminders — short, sourced texts shown to the student around the exam and
   to the teacher in her settings.

   Every item carries its reference. Nothing here is paraphrased or invented:
   the bank is generated from a cited source (Quran surah and ayah, or Sahih
   al-Bukhari with its number). If an item has no reference, it is not shown.

   Two rules the bank obeys:
   - The text is picked fresh on every page load, at random, so two visits do
     not show the same line, and the pick moves on day to day.
   - A young student never sees a long or heavy text. Each item has a level
     (1 short and simple, 2 medium, 3 longer) and the student's grade decides
     the highest level they are shown.
   ======================================== */
(function () {
    let cache = null;
    let loading = null;

    async function load() {
        if (cache) return cache;
        if (loading) return loading;
        loading = (async () => {
            try {
                const res = await fetch('reminders.json', { cache: 'no-cache' });
                const list = await res.json();
                cache = Array.isArray(list)
                    ? list.filter((i) => i && i.text && i.source && i.source.ref
                        && (!i.sharh || (i.sharh.text && i.sharh.source && i.sharh.source.ref)))
                        .map((i) => ({ ...i, level: Number(i.level) || 2 }))
                    : [];
            } catch (e) {
                cache = [];
            }
            return cache;
        })();
        return loading;
    }

    const seenKey = (uid) => `ed_reminders_seen_${uid || 'anon'}`;
    const lastKey = (uid) => `ed_reminders_last_${uid || 'anon'}`;

    function seen(uid) {
        try {
            const raw = JSON.parse(localStorage.getItem(seenKey(uid)) || '[]');
            return Array.isArray(raw) ? raw : [];
        } catch (e) {
            return [];
        }
    }

    function markSeen(uid, id) {
        const list = seen(uid);
        if (!list.includes(id)) {
            list.push(id);
            try { localStorage.setItem(seenKey(uid), JSON.stringify(list)); } catch (e) { /* storage full or blocked */ }
        }
    }

    /* Highest level a grade may be shown. First to third primary gets the short,
       easy texts only; fourth to sixth primary adds the medium ones; prep gets
       the whole bank. No grade means "show me everything" (the teacher panel). */
    function maxLevelFor(gradeId) {
        const g = String(gradeId || '');
        if (/^p[1-3]$/.test(g)) return 1;
        if (/^p[4-6]$/.test(g)) return 2;
        if (/^g[1-3]$/.test(g)) return 3;
        return 3;
    }

    function pick(items) {
        return items[Math.floor(Math.random() * items.length)];
    }

    /* A fresh line on every load: random among the ones this person has not
       seen yet, never the same one twice in a row. Once the pool for their
       level is used up it starts over rather than going blank. */
    async function next(uid, opts = {}) {
        const all = await load();
        if (!all.length) return null;
        const level = opts.level || 3;
        const pool = all.filter((i) => i.level <= level);
        if (!pool.length) return null;

        let last = '';
        try { last = localStorage.getItem(lastKey(uid)) || ''; } catch (e) { last = ''; }

        const used = seen(uid);
        let fresh = pool.filter((i) => !used.includes(i.id) && i.id !== last);
        if (!fresh.length) {
            // Everything at this level has been shown: reset and start again,
            // still avoiding an immediate repeat.
            try { localStorage.removeItem(seenKey(uid)); } catch (e) { /* ignore */ }
            fresh = pool.filter((i) => i.id !== last);
            if (!fresh.length) fresh = pool;
        }
        return pick(fresh);
    }

    async function mount(host, uid, opts = {}) {
        if (!host) return null;
        const item = await next(uid, { level: opts.level });
        if (!item) return null;
        const isAr = (document.documentElement.getAttribute('lang') || 'en').toLowerCase().startsWith('ar');
        host.innerHTML = `
            <div class="reminder-card${opts.className ? ' ' + opts.className : ''}">
                <div class="reminder-head">
                    <span class="reminder-label">${isAr ? 'تذكير' : 'A reminder'}</span>
                    ${opts.dismissible ? `<button type="button" class="reminder-close" aria-label="${isAr ? 'إغلاق' : 'Dismiss'}">&times;</button>` : ''}
                </div>
                <p class="reminder-text" dir="rtl" lang="ar">${item.text}</p>
                <p class="reminder-source" dir="rtl" lang="ar">${item.source.ref}</p>
                ${item.sharh && item.sharh.text ? `
                <div class="reminder-sharh">
                    <span class="reminder-sharh-label">${isAr ? 'الشرح' : 'Explanation'}</span>
                    <p class="reminder-sharh-text" dir="rtl" lang="ar">${item.sharh.text}</p>
                    <p class="reminder-sharh-source" dir="rtl" lang="ar">${item.sharh.source && item.sharh.source.ref ? item.sharh.source.ref : ''}</p>
                </div>` : ''}
            </div>`;
        const close = host.querySelector('.reminder-close');
        if (close) close.addEventListener('click', () => { host.innerHTML = ''; });
        markSeen(uid, item.id);
        try { localStorage.setItem(lastKey(uid), item.id); } catch (e) { /* ignore */ }
        return item;
    }

    window.Reminders = { load, next, mount, markSeen, seen, maxLevelFor };
})();
