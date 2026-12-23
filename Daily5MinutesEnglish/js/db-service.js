/* ========================================
   JSON-Based Data Service (v8)
   — SHA-256 Password Hashing
   — API Secret Token on every request
   — 30-second server polling (real-time)
   — MockRef.off() for listener cleanup
   — requireAuth race condition fixed
   ======================================== */

const DB_KEY = 'daily_english_db';
const DB_VERSION = '14';  // session-cookie auth + server-authoritative saves
const DB_VER_KEY = 'daily_english_db_version';
const API_TIMEOUT_MS = 25000;
const API_RETRIES = 3;

let _resolvedApiUrl = null;

function safeStorageGet(key) {
    try {
        return localStorage.getItem(key);
    } catch (e) {
        console.warn('localStorage read blocked:', e);
        return null;
    }
}

function safeStorageSet(key, value) {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch (e) {
        console.error('localStorage write blocked:', e);
        return false;
    }
}

function safeStorageRemove(key) {
    try {
        localStorage.removeItem(key);
    } catch (_) { /* ignore */ }
}

async function getApiUrl() {
    if (_resolvedApiUrl) return _resolvedApiUrl;
    const candidates = ['/api/db', 'api.php'];
    for (const url of candidates) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 8000);
            const response = await fetch(url, {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                signal: controller.signal
            });
            clearTimeout(timer);
            if (response.ok) {
                _resolvedApiUrl = url;
                return url;
            }
        } catch (_) { /* try next */ }
    }
    _resolvedApiUrl = 'api.php';
    return _resolvedApiUrl;
}

async function fetchWithRetry(url, options = {}, retries = API_RETRIES) {
    let lastError;
    for (let attempt = 1; attempt <= retries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
        try {
            const response = await fetch(url, {
                ...options,
                cache: 'no-store',
                signal: controller.signal
            });
            clearTimeout(timer);
            return response;
        } catch (err) {
            clearTimeout(timer);
            lastError = err;
            if (attempt < retries) {
                await new Promise((r) => setTimeout(r, 800 * attempt));
            }
        }
    }
    throw lastError || new Error('Network request failed');
}

/* ── Password Hashing (SHA-256 via built-in Web Crypto API) ── */
async function hashPassword(password) {
    if (!window.isSecureContext || !window.crypto?.subtle) {
        throw {
            code: 'auth/unsupported',
            message: 'Open the site with HTTPS (not http) to sign in on mobile.'
        };
    }
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

/** Check whether a string looks like a hex SHA-256 hash */
function isHashed(str) {
    return typeof str === 'string' && str.length === 64 && /^[0-9a-f]+$/i.test(str);
}

/* ── Empty local shape ──
 * Deliberately empty: this used to hold five "sample" questions and a second
 * admin account, which every browser merged into the shared database and then
 * saved back to the server. Defaults must never invent content. */
const defaultData = {
    users: { admins: {}, students: {} },
    questions: {},
    dailyResults: {},
    config: {
        quizSize: 5,
        currentExamDate: null,
        currentExamQuestions: [],
        examSeed: null,
        // Grades are a school's own thing, so the list lives in the data and she
        // can rename, add or remove entries from her settings tab.
        grades: [
            { id: 'p1', nameEn: 'First primary', nameAr: 'أولى ابتدائي' },
            { id: 'p2', nameEn: 'Second primary', nameAr: 'تانية ابتدائي' },
            { id: 'p3', nameEn: 'Third primary', nameAr: 'تالتة ابتدائي' },
            { id: 'p4', nameEn: 'Fourth primary', nameAr: 'رابعة ابتدائي' },
            { id: 'p5', nameEn: 'Fifth primary', nameAr: 'خامسة ابتدائي' },
            { id: 'p6', nameEn: 'Sixth primary', nameAr: 'سادسة ابتدائي' },
            { id: 'g1', nameEn: 'First prep', nameAr: 'أولى إعدادي' },
            { id: 'g2', nameEn: 'Second prep', nameAr: 'تانية إعدادي' },
            { id: 'g3', nameEn: 'Third prep', nameAr: 'تالتة إعدادي' }
        ],
        // One published exam per grade: { g1: { date, questionIds, durationMinutes } }
        exams: {}
    }
};

/* ── High-level DB Controller ── */
const DB = {
    listeners: [],
    initPromise: null,
    _pollInterval: null,
    serverReachable: false,
    lastSyncError: null,

    async init() {
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            const storedVersion = safeStorageGet(DB_VER_KEY);
            if (storedVersion !== DB_VERSION) {
                console.warn(`⚠️ DB version changed (${storedVersion} → ${DB_VERSION}). Refreshing cache...`);
                safeStorageRemove(DB_KEY);
            }

            const localData = safeStorageGet(DB_KEY);
            let remoteData = null;

            try {
                const apiUrl = await getApiUrl();
                const response = await fetchWithRetry(apiUrl, {
                    credentials: 'same-origin'
                });
                if (response.ok) {
                    const text = await response.text();
                    try {
                        remoteData = JSON.parse(text);
                        this.serverReachable = true;
                        this.lastSyncError = null;
                        console.log('📂 Synced with server (' + apiUrl + ')');
                    } catch (e) {
                        console.warn('API returned non-JSON content.');
                        this.lastSyncError = 'invalid-json';
                    }
                } else {
                    this.lastSyncError = `HTTP ${response.status}`;
                    console.warn('API GET failed:', response.status);
                    if (response.status === 404) {
                        this.serverReachable = true;
                    }
                }
            } catch (e) {
                this.serverReachable = false;
                this.lastSyncError = e?.name === 'AbortError' ? 'timeout' : 'network';
                console.warn('Server sync unavailable:', e?.message || e);
            }

            let finalData;
            const currentLocal = localData ? JSON.parse(localData) : null;

            if (remoteData && !remoteData.error) {
                // Server is the source of truth when reachable (fixes phone/laptop drift)
                finalData = _applyRemoteData(remoteData, currentLocal);
            } else if (currentLocal) {
                finalData = _deepMergeDefaults(currentLocal, defaultData);
            } else {
                finalData = JSON.parse(JSON.stringify(defaultData));
            }
            this.lastRemoteWasPublic = Boolean(remoteData?.publicView);

            if (!remoteData && this.lastSyncError === 'HTTP 404') {
                try {
                    const seeded = await this.syncWithServer(finalData);
                    if (seeded && await this.reloadFromServer()) {
                        finalData = this.get();
                    }
                } catch (e) {
                    console.warn('Could not seed empty server:', e);
                }
            }

            _ensureSeedAccounts(finalData);
            const upgraded = await _upgradePlaintextPasswords(finalData);
            if (!safeStorageSet(DB_KEY, JSON.stringify(finalData))) {
                showToast(
                    window.ui?.lang === 'ar'
                        ? 'تعذر حفظ البيانات محلياً. أغلق وضع التصفح الخاص أو اسمح بالتخزين.'
                        : 'Could not save data locally. Disable private browsing or allow storage.',
                    'error'
                );
            }
            safeStorageSet(DB_VER_KEY, DB_VERSION);
            if (upgraded) {
                try { await DB.save(finalData, { silent: true }); } catch (e) { console.warn('Password upgrade sync failed:', e); }
            }
            this.notify();
        })();

        return this.initPromise;
    },

    get() {
        const raw = safeStorageGet(DB_KEY);
        return raw ? JSON.parse(raw) : defaultData;
    },

    async save(data, options = {}) {
        if (!safeStorageSet(DB_KEY, JSON.stringify(data))) {
            throw new Error('localStorage blocked');
        }
        this.notify();
        const synced = await this.syncWithServer(data);
        if (!synced && !options.silent) {
            const isAr = window.ui?.lang === 'ar';
            if (this.sessionExpired) {
                // Saying "check your connection" here sent people looking in the
                // wrong place: the account is simply signed out, and the same save
                // works once they sign in again.
                showToast(
                    isAr
                        ? 'انتهت جلستك. سجّل الدخول من جديد ثم أعد المحاولة.'
                        : 'Your session has ended. Sign in again, then try once more.',
                    'error'
                );
                setTimeout(() => { window.location.href = 'login.html'; }, 1800);
                return false;
            }
            showToast(
                isAr
                    ? 'تعذر الحفظ على السيرفر. تحقق من الإنترنت وحاول مرة أخرى.'
                    : 'Could not save to server. Check your connection and try again.',
                'error'
            );
        }
        return synced;
    },

    /** Pull latest data from server into localStorage (use after login or manual refresh). */
    async reloadFromServer() {
        try {
            const apiUrl = await getApiUrl();
            const response = await fetchWithRetry(apiUrl, {
                credentials: 'same-origin'
            });
            if (!response.ok) {
                this.serverReachable = false;
                this.lastSyncError = `HTTP ${response.status}`;
                return false;
            }
            const remoteData = JSON.parse(await response.text());
            if (!remoteData || remoteData.error) return false;

            const currentLocal = this.get();
            const finalData = _applyRemoteData(remoteData, currentLocal);
            safeStorageSet(DB_KEY, JSON.stringify(finalData));
            safeStorageSet(DB_VER_KEY, DB_VERSION);
            this.serverReachable = true;
            this.lastSyncError = null;
            this.notify();
            return true;
        } catch (e) {
            this.serverReachable = false;
            this.lastSyncError = e?.name === 'AbortError' ? 'timeout' : 'network';
            return false;
        }
    },

    async syncWithServer(data) {
        try {
            const apiUrl = await getApiUrl();
            const headers = { 'Content-Type': 'application/json' };

            const response = await fetchWithRetry(apiUrl, {
                method: 'POST',
                headers,
                credentials: 'same-origin',
                body: JSON.stringify(_prepareSyncPayload(data))
            });

            if (!response.ok) {
                this.serverReachable = false;
                this.lastSyncError = `HTTP ${response.status}`;
                // 401 means the session cookie is gone or was refused, not a
                // connection problem: remember it so the caller can say so.
                this.sessionExpired = response.status === 401;
                return false;
            }
            this.sessionExpired = false;

            // The server is authoritative: it applies its own merge rules
            // (role gates, first-submit-wins, recomputed totals) and returns
            // the saved state. Adopt it so the page shows what was really stored.
            try {
                const body = await response.json();
                if (body?.data && typeof body.data === 'object') {
                    const merged = _applyRemoteData(body.data, null);
                    safeStorageSet(DB_KEY, JSON.stringify(merged));
                    this.notify();
                }
            } catch (_) { /* non-JSON response: keep local copy */ }

            this.serverReachable = true;
            this.lastSyncError = null;
            return true;
        } catch (e) {
            this.serverReachable = false;
            this.lastSyncError = e?.name === 'AbortError' ? 'timeout' : 'network';
            console.warn('Sync failed:', e?.message || e);
            return false;
        }
    },

    notify() {
        this.listeners.forEach(l => l.callback(this.snap(l.path)));
    },

    listenToStorage() {
        window.addEventListener('storage', (e) => {
            if (e.key === DB_KEY) this.notify();
        });
    },

    /**
     * Start polling the server every `intervalMs` ms.
     * Only triggers notify() when dailyResults or students actually changed.
     * This gives real-time-like behaviour for multi-user shared hosting.
     */
    startPolling(intervalMs = 8000) {
        if (this._pollInterval) clearInterval(this._pollInterval);
        this._pollInterval = setInterval(async () => {
            try {
                const apiUrl = await getApiUrl();
                const response = await fetchWithRetry(apiUrl, {
                    credentials: 'same-origin'
                }, 1);
                if (!response.ok) return;
                const remoteData = JSON.parse(await response.text());
                if (!remoteData || remoteData.error) return;

                const currentLocal = this.get();
                const snapshot = (d) => JSON.stringify({
                    students: d.users?.students,
                    dailyResults: d.dailyResults,
                    questions: d.questions,
                    config: d.config
                });
                const remoteSnap = snapshot(remoteData);
                const localSnap = snapshot(currentLocal);

                if (remoteSnap !== localSnap) {
                    const merged = _applyRemoteData(remoteData, currentLocal);
                    safeStorageSet(DB_KEY, JSON.stringify(merged));
                    this.serverReachable = true;
                    this.notify();
                    console.log('🔄 Synced from server');
                }
            } catch (e) { /* silent — server unreachable */ }
        }, intervalMs);
    },

    stopPolling() {
        if (this._pollInterval) { clearInterval(this._pollInterval); this._pollInterval = null; }
    },

    resolvePath(data, path) {
        if (!path || path === '/') return data;
        const parts = path.split('/').filter(p => p);
        let cur = data;
        for (const p of parts) {
            if (cur === null || typeof cur !== 'object' || !(p in cur)) return null;
            cur = cur[p];
        }
        return cur;
    },

    setPath(data, path, value) {
        const parts = path.split('/').filter(p => p);
        let cur = data;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!cur[parts[i]]) cur[parts[i]] = {};
            cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = value;
    },

    snap(path) {
        const fullData = this.get();
        const val = this.resolvePath(fullData, path);
        return {
            val: () => val,
            exists: () => val !== null && val !== undefined,
            numChildren: () => (typeof val === 'object' && val !== null) ? Object.keys(val).length : 0,
            key: path ? path.split('/').pop() : '',
            forEach: (cb) => {
                if (typeof val === 'object' && val !== null) {
                    Object.entries(val).forEach(([k, v]) => {
                        cb({ key: k, val: () => v, exists: () => true });
                    });
                }
            }
        };
    }
};

function _prepareSyncPayload(data) {
    const payload = JSON.parse(JSON.stringify(data));
    if (!payload.users) return payload;

    // Send student/admin profiles (scores, names) but never passwords
    for (const role of ['admins', 'students']) {
        const bucket = payload.users[role];
        if (!bucket) continue;
        for (const id of Object.keys(bucket)) {
            if (bucket[id]) delete bucket[id].password;
        }
    }

    return payload;
}

function _mergeDailyResults(remote, local) {
    const result = JSON.parse(JSON.stringify(remote || {}));
    if (!local || typeof local !== 'object') return result;
    for (const [uid, dates] of Object.entries(local)) {
        if (!dates || typeof dates !== 'object') continue;
        if (!result[uid]) result[uid] = {};
        for (const [date, res] of Object.entries(dates)) {
            const existing = result[uid][date];
            const localTs = res?.timestamp || 0;
            const remoteTs = existing?.timestamp || 0;
            if (!existing || localTs >= remoteTs) {
                result[uid][date] = res;
            }
        }
    }
    return result;
}

function _applyRemoteData(remoteData, localData = null) {
    const finalData = _deepMergeDefaults(remoteData, defaultData);
    if (localData?.dailyResults) {
        finalData.dailyResults = _mergeDailyResults(finalData.dailyResults, localData.dailyResults);
    }
    return finalData;
}

/* Merge only the top-level shape. Nested maps (questions, users, results) are
 * owned by the server; filling them from local defaults is what created phantom
 * questions and a phantom admin account in the shared database. */
function _fillMissingTopLevel(target, defaults) {
    const result = { ...target };
    for (const key of Object.keys(defaults)) {
        if (!(key in result) || result[key] === null || result[key] === undefined) {
            result[key] = JSON.parse(JSON.stringify(defaults[key]));
        }
    }
    return result;
}

function _deepMergeDefaults(target, defaults) {
    const result = _fillMissingTopLevel(target, defaults);
    // Only the config object is filled key-by-key (quizSize and friends have
    // safe defaults). Users, questions and results are never invented here.
    if (result.config && typeof result.config === 'object') {
        result.config = { ...defaults.config, ...result.config };
    }
    return result;
}

/** Keep local user accounts when merging with server (important on mobile) */
function _deepMergeUsers(local, remote) {
    const result = _deepMergeDefaults(remote, defaultData);
    if (local.users?.students) {
        result.users = result.users || {};
        result.users.students = { ...(result.users.students || {}), ...local.users.students };
    }
    if (local.users?.admins) {
        result.users = result.users || {};
        result.users.admins = { ...(result.users.admins || {}), ...local.users.admins };
    }
    if (local.dailyResults) {
        result.dailyResults = { ...(result.dailyResults || {}), ...local.dailyResults };
    }
    return result;
}

function _ensureSeedAccounts(data) {
    if (!data.users) data.users = {};
    if (!data.users.admins) data.users.admins = {};
    if (!data.users.students) data.users.students = {};
    if (!data.config) data.config = { quizSize: 5, currentExamDate: null, currentExamQuestions: [] };
    if (!data.dailyResults) data.dailyResults = {};
}

/** Hash any legacy plain-text passwords in user records at load time */
async function _upgradePlaintextPasswords(data) {
    if (!data.users) return false;
    let upgraded = false;
    const upgradeUser = async (user) => {
        if (user?.password && !isHashed(user.password)) {
            user.password = await hashPassword(user.password);
            upgraded = true;
        }
    };
    for (const u of Object.values(data.users.admins || {})) await upgradeUser(u);
    for (const u of Object.values(data.users.students || {})) await upgradeUser(u);
    return upgraded;
}

window.resetDB = async function () {
    localStorage.removeItem(DB_KEY);
    localStorage.removeItem(DB_VER_KEY);
    localStorage.removeItem('logged_user');
    DB.initPromise = null;
    await DB.init();
    showToast('Database reset successfully!', 'success');
};

/* ── Mock Realtime Database Reference ── */
class MockRef {
    constructor(path = '') { this.path = path; }

    ref(subPath) { return new MockRef(this.path ? `${this.path}/${subPath}` : subPath); }

    async once(type) {
        if (type !== 'value') return null;
        await DB.initPromise;
        return DB.snap(this.path);
    }

    /**
     * Subscribe to value changes. Returns the callback reference so it can
     * be passed to off() later (matching real Firebase behaviour).
     */
    on(type, callback) {
        if (type !== 'value') return callback;
        // Deduplicate: remove any previous subscription for the exact same path+callback
        DB.listeners = DB.listeners.filter(l => !(l.path === this.path && l.callback === callback));
        DB.listeners.push({ path: this.path, callback });
        callback(DB.snap(this.path)); // immediate first call
        return callback; // return ref for off()
    }

    /**
     * Unsubscribe from value changes.
     * off('value', callback) removes that specific callback.
     * off()  or  off('value') removes ALL callbacks for this path.
     */
    off(type, callback) {
        if (!callback) {
            DB.listeners = DB.listeners.filter(l => l.path !== this.path);
        } else {
            DB.listeners = DB.listeners.filter(l => !(l.path === this.path && l.callback === callback));
        }
    }

    async set(value) {
        const data = DB.get();
        DB.setPath(data, this.path, value);
        await DB.save(data);
    }

    async update(updates) {
        const data = DB.get();
        let target = DB.resolvePath(data, this.path);
        if (!target) { DB.setPath(data, this.path, {}); target = DB.resolvePath(data, this.path); }
        Object.assign(target, updates);
        await DB.save(data);
    }

    async push(value) {
        const id = 'ID_' + Math.random().toString(36).substr(2, 9);
        const data = DB.get();
        let list = DB.resolvePath(data, this.path);
        if (!list || typeof list !== 'object') { DB.setPath(data, this.path, {}); list = DB.resolvePath(data, this.path); }
        list[id] = value;
        await DB.save(data);
        return { key: id };
    }

    async remove() {
        const data = DB.get();
        const parts = this.path.split('/').filter(p => p);
        if (parts.length === 0) return;
        const parentPath = parts.slice(0, -1).join('/');
        const key = parts[parts.length - 1];
        const parent = DB.resolvePath(data, parentPath);
        if (parent && parent[key] !== undefined) {
            delete parent[key];
            await DB.save(data);
        }
    }
}

/* ── Mock Auth Module ── */
function readLoggedUser() {
    try {
        return JSON.parse(safeStorageGet('logged_user') || 'null');
    } catch {
        return null;
    }
}

const MockAuth = {
    get currentUser() {
        return readLoggedUser();
    },
    set currentUser(value) {
        if (value) safeStorageSet('logged_user', JSON.stringify(value));
        else safeStorageRemove('logged_user');
    },

    onAuthStateChanged(callback) {
        const local = readLoggedUser();
        if (local) {
            setTimeout(() => callback(local), 0);
            return;
        }
        // No cached user: ask the server whether the session cookie is still valid.
        fetchSession()
            .then((user) => callback(user))
            .catch(() => callback(null));
    },

    async signInWithEmailAndPassword(email, password) {
        await DB.initPromise;

        try {
            const response = await serverAuthRequest({ action: 'login', email, password });

            if (response.ok) {
                const user = await response.json();
                this.currentUser = {
                    uid: user.uid,
                    email: user.email,
                    role: user.role,
                    name: user.name || ''
                };
                safeStorageSet('logged_user', JSON.stringify(this.currentUser));
                await DB.reloadFromServer();
                DB.serverReachable = true;
                DB.lastSyncError = null;
                return { user: this.currentUser, role: user.role };
            }

            const errBody = await response.json().catch(() => ({}));

            if (response.status === 401) {
                throw { code: 'auth/wrong-password', message: 'Incorrect email or password.' };
            }

            if (response.status === 403 && errBody.suspended) {
                throw { code: 'auth/suspended', message: 'Your account is suspended.' };
            }

            throw {
                code: 'auth/server-error',
                message: errBody.error || `Login failed (HTTP ${response.status}).`
            };
        } catch (e) {
            if (e?.code) throw e;
            console.warn('Server auth unavailable:', e?.message || e);

            const isLocalDev = ['localhost', '127.0.0.1'].includes(location.hostname);
            if (isLocalDev && !DB.serverReachable) {
                return this._localSignIn(email, password);
            }

            throw {
                code: 'auth/network',
                message: 'Cannot reach server. Check your internet connection.'
            };
        }
    },

    async _localSignIn(email, password) {
        const fullData = DB.get();
        const allUsers = {
            ...(fullData.users?.admins || {}),
            ...(fullData.users?.students || {})
        };

        // Find by email (case-insensitive)
        const entry = Object.entries(allUsers).find(([, u]) =>
            u.email?.toLowerCase().trim() === email.toLowerCase().trim()
        );
        if (!entry) throw { code: 'auth/user-not-found', message: 'No account found with this email.' };

        const [uid, user] = entry;
        const storedPw = user.password || '';
        const hashedInput = await hashPassword(password);

        // Support both hashed (64-char hex) and legacy plain-text passwords
        const isLegacyPlain = !isHashed(storedPw);
        const passwordMatch = isLegacyPlain ? storedPw === password : storedPw === hashedInput;

        if (!passwordMatch) throw { code: 'auth/wrong-password', message: 'Incorrect email or password.' };

        // Auto-upgrade legacy plain-text password to SHA-256 hash
        if (isLegacyPlain && storedPw.length > 0) {
            try {
                const upgradeData = DB.get();
                if (upgradeData.users?.admins?.[uid]) {
                    upgradeData.users.admins[uid].password = hashedInput;
                } else if (upgradeData.users?.students?.[uid]) {
                    upgradeData.users.students[uid].password = hashedInput;
                }
                await DB.save(upgradeData);
                console.log('🔒 Password auto-upgraded to hash for:', email);
            } catch (e) {
                console.warn('Password upgrade failed (non-critical):', e);
            }
        }

        this.currentUser = { uid, email: user.email };
        safeStorageSet('logged_user', JSON.stringify(this.currentUser));
        return { user: this.currentUser };
    },

    async createUserWithEmailAndPassword(email, password) {
        await DB.initPromise;
        const fullData = DB.get();
        const allUsers = {
            ...(fullData.users?.admins || {}),
            ...(fullData.users?.students || {})
        };
        if (Object.values(allUsers).find(u => u.email?.toLowerCase() === email.toLowerCase())) {
            throw { code: 'auth/email-already-in-use', message: 'Email already registered.' };
        }
        const uid = 'u-' + Math.random().toString(36).substr(2, 9);
        this.currentUser = { uid, email };
        safeStorageSet('logged_user', JSON.stringify(this.currentUser));
        return { user: this.currentUser };
    },

    async signOut() {
        this.currentUser = null;
        safeStorageRemove('logged_user');
        try {
            await fetch('/api/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ action: 'logout' })
            });
        } catch (_) { /* offline: local sign-out still applies */ }
        window.location.href = 'login.html';
    },

    Persistence: { LOCAL: 'local' },
    setPersistence: () => Promise.resolve()
};

/* ── Global Exports ── */
DB.initPromise = DB.init();
DB.listenToStorage();

// Start polling once init is done (8s interval → cross-device sync)
DB.initPromise.then(() => {
    DB.startPolling(8000);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || window.__quizActive) return;
        DB.reloadFromServer().then((ok) => { if (ok) DB.notify(); });
    });
});

window.firebase = { initializeApp: () => { }, auth: () => MockAuth, database: () => new MockRef() };
window.auth = MockAuth;
window.rtdb = new MockRef();
window.hashPassword = hashPassword; // expose for auth.js

window.serverAuthRequest = (body) => fetchWithRetry('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
});

/* Localised number + unit. Arabic puts the number first and the unit after it;
 * a bare "4 pts" inside an RTL line renders as "pts 4", so the unit has to be
 * translated, not just mirrored. */
/* Question type labels, shared by the student quiz badge and the teacher's
 * question bank / exam picker. */
const TYPE_LABELS = {
    en: {
        'vocabulary': 'Vocabulary',
        'grammar': 'Grammar',
        'sentence-ordering': 'Sentence order',
        'multiple-choice': 'Multiple choice',
        'error-correction': 'Error correction',
        'word-box': 'Complete the text',
        'rewrite': 'Rewrite'
    },
    ar: {
        'vocabulary': 'مفردات',
        'grammar': 'قواعد',
        'sentence-ordering': 'ترتيب الجملة',
        'multiple-choice': 'اختيار من متعدد',
        'error-correction': 'تصحيح الخطأ',
        'word-box': 'أكمل النص',
        'rewrite': 'إعادة صياغة'
    }
};

window.typeLabel = (type) => {
    const lang = window.currentLang() === 'ar' ? 'ar' : 'en';
    return TYPE_LABELS[lang][type] || type;
};

window.currentLang = () => (window.ui?.lang || safeStorageGet('lang') || 'en');
window.fmtPoints = (n) => (currentLang() === 'ar' ? `${Number(n) || 0} نقاط` : `${Number(n) || 0} pts`);
window.fmtCount = (n, en, ar) => (currentLang() === 'ar' ? `${n} ${ar}` : `${n} ${en}`);

/* Local calendar day (not UTC): the quiz day must roll over at local midnight,
 * otherwise a student working after midnight is locked out until 02:00/03:00. */
window.getTodayString = (date = new Date()) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};


/* ── Grades ──
 * A grade is a real object in the data, not a hard-coded pair of names: the
 * teacher edits the list from her settings tab. Every exam, student and result
 * carries a gradeId, so a first-prep student is never ranked against a third. */
const DEFAULT_GRADES = [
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

window.defaultGrades = () => DEFAULT_GRADES.map((g) => ({ ...g }));

window.getGrades = () => {
    let cfg = {};
    try { cfg = DB.get()?.config || {}; } catch (e) { cfg = {}; }
    const list = Array.isArray(cfg.grades) ? cfg.grades.filter((g) => g && typeof g.id === 'string' && g.id) : [];
    return list.length ? list : DEFAULT_GRADES.map((g) => ({ ...g }));
};

window.gradeLabel = (id) => {
    if (!id) return '';
    const g = window.getGrades().find((x) => x.id === id);
    if (!g) return '';
    const isAr = (window.currentLang ? window.currentLang() : window.ui?.lang) === 'ar';
    return isAr ? (g.nameAr || g.nameEn || '') : (g.nameEn || g.nameAr || '');
};

/* ── Exam kinds ──
 * She publishes either the ordinary daily paper or a final. The kind is part
 * of the published exam, so the student sees it before starting, the result
 * keeps it, and the certificate is drawn in the matching register. */
window.EXAM_KINDS = {
    daily: { ar: 'امتحان يومي', en: 'Daily exam' },
    final: { ar: 'امتحان فاينل', en: 'Final exam' }
};

window.examKindLabel = (kind) => {
    const k = window.EXAM_KINDS[kind] || window.EXAM_KINDS.daily;
    const isAr = (window.currentLang ? window.currentLang() : window.ui?.lang) === 'ar';
    return isAr ? k.ar : k.en;
};

/* Today's kind for a grade. Anything published before kinds existed is daily. */
window.examKindFor = (gradeId) => {
    const today = getTodayString();
    const exam = gradeId ? DB.get()?.config?.exams?.[gradeId] : null;
    return (exam && exam.date === today && exam.kind === 'final') ? 'final' : 'daily';
};

window.gradeOptions = (selectedId, { allLabel } = {}) => {
    const list = window.getGrades();
    const opts = list.map((g) => {
        const label = window.gradeLabel(g.id);
        return `<option value="${g.id}" ${g.id === selectedId ? 'selected' : ''}>${label}</option>`;
    }).join('');
    if (allLabel) {
        return `<option value="all" ${!selectedId || selectedId === 'all' ? 'selected' : ''}>${allLabel}</option>` + opts;
    }
    return opts;
};

/* The exam published for a grade today, or null. */
window.examForGrade = (gradeId) => {
    if (!gradeId) return null;
    let cfg = {};
    try { cfg = DB.get()?.config || {}; } catch (e) { return null; }
    const exam = cfg.exams?.[gradeId];
    if (!exam || exam.date !== window.getTodayString()) return null;
    return Array.isArray(exam.questionIds) && exam.questionIds.length ? exam : null;
};

/* Ask the server who is signed in (the session cookie is the source of truth).
 * Keeps a login alive after localStorage is cleared and across browsers. */
window.fetchSession = async () => {
    try {
        const response = await fetchWithRetry('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ action: 'session' })
        }, 1);
        if (!response.ok) return null;
        const body = await response.json();
        const user = body?.user || null;
        if (user) safeStorageSet('logged_user', JSON.stringify(user));
        return user;
    } catch (_) {
        return null;
    }
};

window.showToast = (message, type = 'info') => {
    let c = document.getElementById('toast-container');
    if (!c) {
        c = document.createElement('div');
        c.id = 'toast-container';
        c.className = 'toast-container';
        document.body.appendChild(c);
    }
    const t = document.createElement('div');
    // Bootstrap ships `.toast:not(.show){display:none}`, which silently hid
    // every toast. The `show` class and the CSS override in style.css keep ours visible.
    t.className = `toast show ${type}`;
    const icons = { success: '✓', error: '✕', info: 'ℹ' };
    t.innerHTML = `<span>${icons[type] || 'ℹ'}</span><span>${message}</span>`;
    c.appendChild(t);
    setTimeout(() => { t.classList.add('exit'); setTimeout(() => t.remove(), 300); }, 3500);
};

// Bilingual toast text: every user-facing toast names the action in the
// language the page is in.
window.tt = (en, ar) => {
    const lang = (document.documentElement.getAttribute('lang') || 'en').toLowerCase();
    return lang.startsWith('ar') ? ar : en;
};

window.showConfirmDialog = ({
    title = 'Confirm',
    message = '',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    danger = false
} = {}) => new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
        <div class="confirm-dialog" role="dialog" aria-modal="true">
            <h3>${escapeHTML(title)}</h3>
            <p>${escapeHTML(message)}</p>
            <div class="confirm-actions">
                <button type="button" class="btn btn-outline" data-action="cancel">${escapeHTML(cancelText)}</button>
                <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm">${escapeHTML(confirmText)}</button>
            </div>
        </div>`;

    const close = (result) => {
        overlay.remove();
        document.removeEventListener('keydown', onKeyDown);
        resolve(result);
    };

    const onKeyDown = (e) => {
        if (e.key === 'Escape') close(false);
    };

    overlay.querySelector('[data-action="cancel"]').addEventListener('click', () => close(false));
    overlay.querySelector('[data-action="confirm"]').addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(overlay);
    overlay.querySelector('[data-action="confirm"]').focus();
});

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

window.showLoading = () => {
    let o = document.getElementById('loading-overlay');
    if (!o) {
        o = document.createElement('div');
        o.id = 'loading-overlay';
        o.className = 'spinner-overlay';
        o.innerHTML = '<div class="spinner"></div>';
        document.body.appendChild(o);
    }
    o.style.display = 'flex';
};

window.hideLoading = () => {
    const o = document.getElementById('loading-overlay');
    if (o) o.style.display = 'none';
};

window.getInitials = (n) => !n ? '?' : n.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);

// ── Names and avatars ────────────────────────────────────────────────────
// Every account can carry an Arabic name, an English name and a photo. The
// UI always shows the name that matches the page language.
window.displayName = (user, lang) => {
    const u = user || {};
    const ar = String(u.nameAr || '').trim();
    const en = String(u.nameEn || u.name || '').trim();
    const code = String(lang || document.documentElement.getAttribute('lang') || 'en').toLowerCase();
    return code.startsWith('ar') ? (ar || en) : (en || ar);
};

// A photo is either the base64 she saved from her settings or a file shipped
// with the site (the default avatar below).
window.isPhotoValue = (v) => typeof v === 'string' && (v.startsWith('data:image/') || /^(img\/|\/)/.test(v));

window.avatarHTML = (user, size) => {
    const u = user || {};
    const px = Number(size) || 36;
    const name = window.displayName(u);
    if (window.isPhotoValue(u.photo)) {
        return `<img class="avatar-circle avatar-photo" src="${u.photo}" alt="" width="${px}" height="${px}"
            style="width:${px}px;height:${px};object-fit:cover;">`;
    }
    return `<div class="avatar-circle" style="width:${px}px;height:${px};font-size:${Math.round(px * 0.36)}px;">${escapeHTML(window.getInitials(name))}</div>`;
};

/* The teacher's own name and photo, as her students see them. Read from her
   admin record, so anything she changes in her settings shows up for students
   with no second place to keep in sync. Until she sets her own, the site's
   shipped default stands in, so the student never sees an empty slot. */
window.TEACHER_DEFAULT = {
    nameAr: 'اسم المعلمة',
    nameEn: 'Your teacher',
    photo: 'img/teacher-avatar.jpg'
};

window.getTeacherBrand = () => {
    const admins = Object.values((typeof DB !== 'undefined' && DB.get()?.users?.admins) || {});
    const hasPhoto = (a) => a && window.isPhotoValue(a.photo);
    const pick = admins.find(hasPhoto)
        || admins.find((a) => a && (a.nameAr || a.nameEn || a.name))
        || null;
    const D = window.TEACHER_DEFAULT;
    const ar = pick ? String(pick.nameAr || '').trim() : '';
    const en = pick ? String(pick.nameEn || pick.name || '').trim() : '';
    const isAr = String(document.documentElement.getAttribute('lang') || 'ar').toLowerCase().startsWith('ar');
    // Each language falls back on its own, so an Arabic screen never shows a
    // half-filled record's English name in place of her Arabic one.
    const name = isAr ? (ar || D.nameAr || en) : (en || D.nameEn || ar);
    const photo = hasPhoto(pick) ? pick.photo : '';
    return {
        name,
        photo: photo || D.photo,
        fromSettings: !!(ar && photo)
    };
};

/* Her name as it belongs on an English certificate: the Latin form of her
   record, without the honorific, and never the Arabic one. */
window.getTeacherNameEn = () => {
    const admins = Object.values((typeof DB !== 'undefined' && DB.get()?.users?.admins) || {});
    const hasPhoto = (a) => a && window.isPhotoValue(a.photo);
    const pick = admins.find(hasPhoto)
        || admins.find((a) => a && (a.nameAr || a.nameEn || a.name))
        || null;
    const raw = pick ? String(pick.nameEn || pick.name || '').trim() : '';
    const cleaned = raw.replace(/^(ms|mrs|mr|miss|dr)\.?\s+/i, '').trim();
    return cleaned || window.TEACHER_DEFAULT.nameEn;
};

window.teacherBrandHTML = (size, opts) => {
    const b = window.getTeacherBrand();
    if (!b) return '';
    const px = Number(size) || 32;
    const withLabel = !opts || opts.label !== false;
    const isAr = (document.documentElement.getAttribute('lang') || 'ar') === 'ar';
    const who = isAr ? 'معلمتك' : 'Your teacher';
    return `<div class="teacher-chip">
        ${window.avatarHTML({ nameAr: b.name, nameEn: b.name, photo: b.photo || undefined }, px)}
        ${withLabel ? `<span class="teacher-chip-text"><span class="teacher-chip-label">${who}</span><span class="teacher-chip-name">${escapeHTML(b.name)}</span></span>` : ''}
    </div>`;
};

// Square crop, 256x256, JPEG. Anything still over 100 KB after compression is
// refused instead of being pushed into the KV store.
window.PHOTO_MAX_BYTES = 220 * 1024;
// Turns an image File into the 256x256 JPEG the store accepts (or null).
window.downscaleImageFile = (file) => new Promise((resolve) => {
    if (!file || !/^image\//.test(file.type || '')) {
        showToast(tt('That file is not an image.', 'الملف ده مش صورة.'), 'error');
        return resolve(null);
    }
    const reader = new FileReader();
    reader.onload = () => {
        const img = new Image();
        img.onload = () => {
            // Big enough to stay sharp in the largest place a photo is shown
            // (the profile card), on a retina screen, without turning into mush.
            const S = 512;
            const canvas = document.createElement('canvas');
            canvas.width = S; canvas.height = S;
            const g = canvas.getContext('2d');
            const side = Math.min(img.width, img.height) || S;
            g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
            let quality = 0.92;
            let url = canvas.toDataURL('image/jpeg', quality);
            while (url.length > window.PHOTO_MAX_BYTES && quality > 0.6) {
                quality -= 0.06;
                url = canvas.toDataURL('image/jpeg', quality);
            }
            if (url.length > window.PHOTO_MAX_BYTES) {
                showToast(tt('That photo is still too large after resizing. Pick another one.',
                    'الصورة لسه كبيرة بعد التصغير. اختار صورة تانية.'), 'error');
                return resolve(null);
            }
            resolve(url);
        };
        img.onerror = () => {
            showToast(tt('That image could not be read.', 'تعذّر قراءة الصورة.'), 'error');
            resolve(null);
        };
        img.src = reader.result;
    };
    reader.readAsDataURL(file);
});

window.pickProfilePhoto = () => new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
        const file = input.files && input.files[0];
        if (!file) return resolve(null);
        resolve(await window.downscaleImageFile(file));
    };
    input.click();
});

/** Merge session login data with stored DB profile (server may only have scores). */
window.mergeUserProfile = function mergeUserProfile(session, stored) {
    const s = stored && typeof stored === 'object' ? stored : {};
    const id = session.id || session.uid || s.id;
    return {
        ...session,
        ...s,
        id,
        name: s.name || session.name || '',
        email: s.email || session.email || '',
        role: session.role || s.role || 'student'
    };
};

/** Write missing name/email from session back into local DB + server. */
window.repairStudentProfile = async function repairStudentProfile(user) {
    if (!user?.id) return;
    const data = DB.get();
    const student = data.users?.students?.[user.id];
    if (!student) return;

    let changed = false;
    if (!student.name && user.name) {
        student.name = user.name;
        changed = true;
    }
    if (!student.email && user.email) {
        student.email = user.email;
        changed = true;
    }
    if (changed) await DB.save(data, { silent: true });
};

/**
 * requireAuth — Fixed race condition:
 * Always awaits DB.initPromise before reading user data so the DB is
 * guaranteed to be populated before role checks run.
 */
window.requireAuth = (role, cb) => {
    showLoading();
    auth.onAuthStateChanged(async (u) => {
        if (!u) { window.location.href = 'login.html'; return; }

        await DB.initPromise;

        let d = DB.get();
        let isAdmin = !!d.users?.admins?.[u.uid];
        let isStudent = !!d.users?.students?.[u.uid];

        if (!isAdmin && !isStudent) {
            await DB.reloadFromServer();
            d = DB.get();
            isAdmin = !!d.users?.admins?.[u.uid];
            isStudent = !!d.users?.students?.[u.uid];
        }

        const sessionRole =
            u.role === 'teacher' ? 'teacher' :
            u.role === 'student' ? 'student' : null;
        if (isStudent && d.users.students[u.uid]?.suspended === true) {
            await auth.signOut();
            window.location.href = 'login.html';
            return;
        }

        const actualRole = isAdmin ? 'teacher' : (isStudent ? 'student' : sessionRole);

        if (!actualRole) {
            auth.currentUser = null;
            window.location.href = 'login.html';
            return;
        }

        if (role && actualRole !== role) {
            window.location.href = actualRole === 'teacher' ? 'teacher.html' : 'student.html';
            return;
        }

        const dbUser = actualRole === 'teacher' ? d.users?.admins?.[u.uid] : d.users?.students?.[u.uid];
        const userData = mergeUserProfile(
            { id: u.uid, email: u.email || '', name: u.name || '', role: actualRole },
            dbUser
        );

        hideLoading();
        cb(userData);
    });
};

window.exportDB = () => {
    const d = DB.get();
    const blob = new Blob([JSON.stringify(d, null, 4)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'db.json'; a.click();
    URL.revokeObjectURL(url);
};

window.getOrGenerateDailyExam = async (gradeId) => {
    await DB.initPromise;
    const d = DB.get();
    const today = getTodayString();
    const cfg = d.config || {};
    const allQsMap = d.questions || {};
    const grade = gradeId || null;

    // The exam the teacher published for this grade today wins.
    const published = grade ? cfg.exams?.[grade] : null;
    if (published && published.date === today && Array.isArray(published.questionIds) && published.questionIds.length) {
        const valid = published.questionIds
            .map(id => allQsMap[id] ? { id, ...allQsMap[id] } : null)
            .filter(q => q);
        if (valid.length > 0) return valid;
    }

    const allIds = Object.keys(allQsMap);
    if (allIds.length === 0) return [];
    const size = cfg.quizSize || 5;

    // Students never write the shared exam config: they derive the same set
    // deterministically. The grade is part of the seed, so each grade gets its
    // own exam from the same bank and nobody sits another grade's paper.
    const seed = `${today}|${cfg.examSeed || ''}|${grade || ''}`;
    const shuffled = _seededShuffle(allIds, seed);
    const selected = shuffled.slice(0, Math.min(size, allIds.length));
    return selected.map(id => ({ id, ...allQsMap[id] }));
};

function _seededShuffle(array, seed) {
    const copy = [...array];
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h << 5) - h + seed.charCodeAt(i) | 0;
    const rand = () => { h ^= h << 13; h ^= h >> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

window.setDailyExam = async (ids, gradeId, durationMinutes, kind) => {
    const d = DB.get();
    d.config = d.config || {};
    const gid = gradeId || (window.getGrades()[0] || {}).id || 'g1';
    const mins = Number(durationMinutes) || window.examDurationMinutes(gid) || 5;
    const examKind = kind === 'final' ? 'final' : 'daily';
    d.config.exams = d.config.exams || {};
    // Each grade keeps its own paper for the day; publishing one grade's exam
    // never touches another grade's.
    d.config.exams[gid] = { date: getTodayString(), questionIds: [...ids], durationMinutes: mins, kind: examKind };
    // Kept in step for older readers of the single-exam fields.
    d.config.currentExamDate = getTodayString();
    d.config.currentExamQuestions = [...ids];
    d.config.currentExamDurationMinutes = mins;
    d.config.currentExamGrade = gid;
    d.config.currentExamKind = examKind;
    await DB.save(d);
    const label = window.gradeLabel(gid);
    showToast(window.tt(
        label ? `Exam published for ${label}.` : 'Exam published.',
        label ? `تم نشر امتحان ${label}.` : 'تم نشر الامتحان.'
    ), 'success');
};

window.setQuizSize = async (n) => {
    const d = DB.get();
    d.config = d.config || {};
    d.config.quizSize = parseInt(n) || 5;
    await DB.save(d);
};

// Exam duration in minutes. It sticks with the exam that is set today, so the
// student countdown uses the teacher's number, not a fixed five minutes.
window.setExamDuration = async (minutes, gradeId) => {
    const d = DB.get();
    d.config = d.config || {};
    const m = Math.min(10080, Math.max(1, parseInt(minutes) || 5));
    d.config.examDurationMinutes = m;
    const today = window.getTodayString();
    if (gradeId && d.config.exams?.[gradeId]?.date === today) {
        d.config.exams[gradeId].durationMinutes = m;
    }
    if (d.config.currentExamDate === today) {
        d.config.currentExamDurationMinutes = m;
    }
    await DB.save(d);
};

window.examDurationMinutes = (gradeId) => {
    let cfg = {};
    try { cfg = DB.get()?.config || {}; } catch (e) { cfg = {}; }
    const today = window.getTodayString();
    const exam = gradeId ? cfg.exams?.[gradeId] : null;
    const forGrade = exam && exam.date === today ? Number(exam.durationMinutes) : NaN;
    const legacyGrade = cfg.currentExamGrade || null;
    const legacyApplies = !gradeId || !legacyGrade || legacyGrade === gradeId;
    const forToday = cfg.currentExamDate === today && legacyApplies ? Number(cfg.currentExamDurationMinutes) : NaN;
    const base = Number.isFinite(forGrade) && forGrade > 0 ? forGrade
        : (Number.isFinite(forToday) && forToday > 0 ? forToday : Number(cfg.examDurationMinutes));
    const mins = Number.isFinite(base) && base > 0 ? base : 5;
    return Math.min(10080, Math.max(1, Math.round(mins)));
};

/* Grade on a saved result: the exam it was sat under. Moving a student up a
 * year later never rewrites which grade their old results belong to. */
window.resultGrade = (uid, result) => {
    if (result && typeof result.gradeId === 'string' && result.gradeId) return result.gradeId;
    let students = {};
    try { students = DB.get()?.users?.students || {}; } catch (e) { students = {}; }
    return students[uid]?.gradeId || '';
};

/* One-time move to grades: every student, the exam already published and every
 * saved result get a grade, so nothing is left ungraded. Idempotent. */
window.migrateGrades = async (defaultGradeId = 'g1') => {
    const d = DB.get();
    d.config = d.config || {};
    let changed = false;

    if (!Array.isArray(d.config.grades) || d.config.grades.length === 0) {
        d.config.grades = window.defaultGrades();
        changed = true;
    } else if (!d.config.grades.some((g) => /^p[1-6]$/.test(g.id))) {
        // The first list only had the three prep years. Widen it to the full
        // range in order, keeping the prep ids so nobody's grade moves.
        const seeded = window.defaultGrades();
        const isUntouchedDefault = d.config.grades.length === 3
            && d.config.grades.every((g, i) => g.id === seeded[i + 6].id);
        if (isUntouchedDefault) {
            d.config.grades = seeded;
            changed = true;
        }
    }
    const ids = new Set(d.config.grades.map((g) => g.id));
    const fallback = ids.has(defaultGradeId) ? defaultGradeId : [...ids][0];

    for (const student of Object.values(d.users?.students || {})) {
        if (!student.gradeId || !ids.has(student.gradeId)) {
            student.gradeId = fallback;
            changed = true;
        }
    }

    d.config.exams = d.config.exams && typeof d.config.exams === 'object' ? d.config.exams : {};
    if (Object.keys(d.config.exams).length === 0
        && d.config.currentExamDate
        && Array.isArray(d.config.currentExamQuestions)
        && d.config.currentExamQuestions.length) {
        d.config.exams[fallback] = {
            date: d.config.currentExamDate,
            questionIds: [...d.config.currentExamQuestions],
            durationMinutes: Number(d.config.currentExamDurationMinutes) || Number(d.config.examDurationMinutes) || 5
        };
        d.config.currentExamGrade = fallback;
        changed = true;
    }

    for (const [uid, byDate] of Object.entries(d.dailyResults || {})) {
        const gid = d.users?.students?.[uid]?.gradeId || fallback;
        for (const result of Object.values(byDate || {})) {
            if (result && typeof result === 'object' && !result.gradeId) {
                result.gradeId = gid;
                changed = true;
            }
        }
    }

    if (changed) await DB.save(d, { silent: true });
    return changed;
};

console.log('🚀 DB Service v13 — Cross-device sync | Server polling 8s');
