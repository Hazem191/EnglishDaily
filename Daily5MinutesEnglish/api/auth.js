const crypto = require('crypto');
const { loadDatabase, saveDatabase, readSeed } = require('../lib/db-store');
const { readSession, setSession, clearSession } = require('../lib/session');
const { getStore } = require('../lib/db-store');
const { DEFAULT_CLASS_CODE } = require('../lib/db-merge');

/* ── Login rate limiting ────────────────────────────────────────────────────
   Eight wrong passwords in a quarter of an hour locks that email for the rest
   of the window, so a teacher's password cannot be guessed through the login
   form. Counters live in the same store as the data, so every instance agrees. */
const MAX_FAILURES = 8;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

function failureKey(email) {
  return `login_failures:${String(email || '').toLowerCase().slice(0, 120)}`;
}

async function readFailures(email) {
  try {
    const store = getStore();
    if (!store || typeof store.get !== 'function') return null;
    const rec = await store.get(failureKey(email));
    if (!rec || typeof rec !== 'object') return null;
    if (!rec.first || Date.now() - rec.first > FAILURE_WINDOW_MS) return null;
    return rec;
  } catch (_) {
    return null;
  }
}

async function recordFailure(email) {
  try {
    const store = getStore();
    if (!store || typeof store.set !== 'function') return;
    const rec = await readFailures(email);
    const next = rec
      ? { count: (Number(rec.count) || 0) + 1, first: rec.first }
      : { count: 1, first: Date.now() };
    await store.set(failureKey(email), next);
  } catch (_) { /* a missing counter must never block a real sign-in */ }
}

async function clearFailures(email) {
  try {
    const store = getStore();
    if (store && typeof store.del === 'function') await store.del(failureKey(email));
  } catch (_) { /* ignore */ }
}


function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

function isHashed(str) {
  return typeof str === 'string' && str.length === 64 && /^[0-9a-f]+$/i.test(str);
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return null;
}

function findUser(data, email) {
  const admins = data?.users?.admins || {};
  const students = data?.users?.students || {};
  const wanted = String(email || '').trim().toLowerCase();
  for (const [uid, user] of Object.entries(admins)) {
    if ((user.email || '').trim().toLowerCase() === wanted) return { uid, user, role: 'teacher' };
  }
  for (const [uid, user] of Object.entries(students)) {
    if ((user.email || '').trim().toLowerCase() === wanted) return { uid, user, role: 'student' };
  }
  return null;
}

function publicUser(uid, user, role) {
  return { uid, email: user.email || '', name: user.name || '', role };
}

async function handleLogin(body, res) {
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password required' });
  }

  const failures = await readFailures(email);
  if (failures && Number(failures.count) >= MAX_FAILURES) {
    const minutes = Math.max(1, Math.ceil((FAILURE_WINDOW_MS - (Date.now() - failures.first)) / 60000));
    return res.status(429).json({ error: 'too-many-requests', retryAfterMinutes: minutes });
  }

  const data = await loadDatabase();
  if (!data?.users) {
    return res.status(500).json({ error: 'Database unavailable' });
  }

  const match = findUser(data, email);
  if (!match) {
    await recordFailure(email);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const { uid, user, role } = match;

  // A suspended student cannot sign in at all. The teacher can resume them.
  if (role === 'student' && user.suspended === true) {
    return res.status(403).json({ error: 'suspended', suspended: true });
  }

  let stored = user.password || '';
  const hashedInput = hashPassword(password);

  // A record without a password (older broken admin creation) is repaired from the seed.
  if (!stored) {
    const seed = readSeed();
    const seedUsers = { ...(seed?.users?.admins || {}), ...(seed?.users?.students || {}) };
    const seedMatch = Object.values(seedUsers).find(
      (u) => (u.email || '').trim().toLowerCase() === email && u.password
    );
    if (seedMatch?.password) {
      stored = seedMatch.password;
      const upgraded = JSON.parse(JSON.stringify(data));
      if (role === 'teacher') upgraded.users.admins[uid].password = stored;
      else upgraded.users.students[uid].password = stored;
      try {
        await saveDatabase(upgraded);
      } catch (err) {
        console.error('Could not persist restored password:', err.message);
      }
    }
  }

  if (!stored) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const ok = isHashed(stored) ? stored === hashedInput : stored === password;
  if (!ok) {
    await recordFailure(email);
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  await clearFailures(email);

  if (!isHashed(stored)) {
    const upgraded = JSON.parse(JSON.stringify(data));
    if (role === 'teacher') upgraded.users.admins[uid].password = hashedInput;
    else upgraded.users.students[uid].password = hashedInput;
    await saveDatabase(upgraded);
  }

  const payload = publicUser(uid, user, role);
  setSession(res, payload);
  return res.status(200).json(payload);
}

/* Grades live in the data, so a registration may only name one that exists. */
function resolveGradeId(data, wanted) {
  const list = Array.isArray(data?.config?.grades) && data.config.grades.length
    ? data.config.grades
    : [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }, { id: 'p5' }, { id: 'p6' }, { id: 'g1' }, { id: 'g2' }, { id: 'g3' }];
  const ids = list.map((g) => g && g.id).filter(Boolean);
  return ids.includes(wanted) ? wanted : (ids[0] || 'g1');
}

async function handleRegister(body, res) {
  const name = (body.name || '').trim();
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';

  if (!name || !email || !password) {
    return res.status(400).json({ error: 'missing-fields', message: 'Name, email and password are all required' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'weak-password', message: 'Password must be at least 6 characters' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'invalid-email', message: 'Enter a valid email address' });
  }

  const data = (await loadDatabase()) || { users: { admins: {}, students: {} }, questions: {}, dailyResults: {}, config: {} };
  data.users = data.users || { admins: {}, students: {} };
  data.users.students = data.users.students || {};

  // Registration needs the class code the teacher can see in her dashboard.
  data.config = data.config && typeof data.config === 'object' ? data.config : {};
  if (!data.config.classCode) data.config.classCode = DEFAULT_CLASS_CODE;
  const expectedCode = String(data.config.classCode || '').trim().toLowerCase();
  const givenCode = String(body.classCode || '').trim().toLowerCase();
  if (expectedCode && givenCode !== expectedCode) {
    return res.status(403).json({ error: 'class-code', message: 'Class code is wrong' });
  }

  if (findUser(data, email)) {
    return res.status(409).json({ error: 'email-taken', message: 'That email is already registered' });
  }

  // A registration the teacher rejected cannot come back with the same email.
  const blocked = Array.isArray(data.blockedStudentEmails) ? data.blockedStudentEmails : [];
  if (blocked.includes(email)) {
    return res.status(403).json({ error: 'rejected', rejected: true, message: 'This email was rejected by the teacher' });
  }

  const uid = 'u-' + crypto.randomBytes(6).toString('hex');
  data.users.students[uid] = {
    id: uid,
    name,
    email,
    password: hashPassword(password),
    role: 'student',
    totalScore: 0,
    createdAt: Date.now(),
    // The grade the student picked at registration. She can move them later.
    gradeId: resolveGradeId(data, body.gradeId),
    // New accounts wait for the teacher. She approves or rejects them.
    status: 'pending'
  };

  await saveDatabase(data);

  const payload = { uid, email, name, role: 'student', gradeId: data.users.students[uid].gradeId };
  setSession(res, payload);
  return res.status(201).json(payload);
}

async function handleChangePassword(body, req, res) {
  const session = readSession(req);
  if (!session || !session.uid) {
    return res.status(401).json({ error: 'Sign in first' });
  }

  const current = String(body.currentPassword || '');
  const next = String(body.newPassword || '');
  const confirm = body.confirmPassword === undefined ? next : String(body.confirmPassword || '');

  if (!current || !next) return res.status(400).json({ error: 'Fill in every field' });
  if (next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  if (next !== confirm) return res.status(400).json({ error: 'The two new passwords do not match' });
  if (next === current) return res.status(400).json({ error: 'Choose a password different from the current one' });

  const data = await loadDatabase();
  if (!data) return res.status(500).json({ error: 'Database unavailable' });
  const bucket = session.role === 'teacher' ? data?.users?.admins : data?.users?.students;
  const user = bucket?.[session.uid];
  if (!user) return res.status(404).json({ error: 'Account not found' });

  const stored = String(user.password || '');
  const ok = isHashed(stored) ? stored === hashPassword(current) : stored === current;
  if (!ok) return res.status(401).json({ error: 'Current password is wrong' });

  user.password = hashPassword(next);
  user.passwordUpdatedAt = Date.now();
  await saveDatabase(data);
  return res.status(200).json({ ok: true });
}

async function handleCreateStudent(body, req, res) {
  const session = readSession(req);
  if (!session || session.role !== 'teacher') {
    return res.status(403).json({ error: 'Only a signed-in teacher can add a student' });
  }

  const name = (body.name || '').trim();
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';

  if (!name || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });

  const data = await loadDatabase();
  if (!data) return res.status(500).json({ error: 'Database unavailable' });
  data.users = data.users || { admins: {}, students: {} };
  data.users.students = data.users.students || {};

  if (findUser(data, email)) return res.status(409).json({ error: 'Email already registered' });

  const uid = 'u-' + crypto.randomBytes(6).toString('hex');
  data.users.students[uid] = {
    id: uid,
    name,
    email,
    password: hashPassword(password),
    role: 'student',
    totalScore: 0,
    createdAt: Date.now(),
    status: 'active',
    gradeId: resolveGradeId(data, body.gradeId),
    addedByTeacher: true
  };
  await saveDatabase(data);
  return res.status(201).json({ uid, email, name, role: 'student', status: 'active', gradeId: data.users.students[uid].gradeId });
}

async function handleCreateTeacher(body, req, res) {
  const session = readSession(req);
  if (!session || session.role !== 'teacher') {
    return res.status(403).json({ error: 'Only a signed-in teacher can add a teacher' });
  }

  const name = (body.name || '').trim();
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';

  if (!name || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });

  const data = await loadDatabase();
  if (!data) return res.status(500).json({ error: 'Database unavailable' });
  data.users = data.users || { admins: {}, students: {} };
  data.users.admins = data.users.admins || {};

  if (findUser(data, email)) return res.status(409).json({ error: 'Email already registered' });

  const uid = 'admin-' + crypto.randomBytes(5).toString('hex');
  data.users.admins[uid] = {
    id: uid,
    name,
    email,
    password: hashPassword(password),
    role: 'teacher',
    createdAt: Date.now()
  };
  await saveDatabase(data);
  return res.status(201).json({ uid, email, name, role: 'teacher' });
}

async function handleSession(req, res) {
  const session = readSession(req);
  if (!session) return res.status(200).json({ user: null });

  const data = await loadDatabase();
  const bucket = session.role === 'teacher' ? data?.users?.admins : data?.users?.students;
  const user = bucket?.[session.uid];
  if (!user) {
    clearSession(res);
    return res.status(200).json({ user: null });
  }
  return res.status(200).json({ user: publicUser(session.uid, user, session.role) });
}

async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = parseBody(req);
  if (!body?.action) {
    return res.status(400).json({ error: 'Missing action' });
  }

  try {
    switch (body.action) {
      case 'login':
        return await handleLogin(body, res);
      case 'register':
        return await handleRegister(body, res);
      case 'logout':
        clearSession(res);
        return res.status(200).json({ ok: true });
      case 'session':
        return await handleSession(req, res);
      case 'create-teacher':
        return await handleCreateTeacher(body, req, res);
      case 'create-student':
        return await handleCreateStudent(body, req, res);
      case 'change-password':
        return await handleChangePassword(body, req, res);
      default:
        return res.status(400).json({ error: 'Unknown action' });
    }
  } catch (err) {
    console.error('auth error:', err);
    return res.status(500).json({ error: err.message || 'Authentication failed' });
  }
}

handler.config = {
  maxDuration: 15,
  api: {
    bodyParser: {
      sizeLimit: '1mb'
    }
  }
};

module.exports = handler;
