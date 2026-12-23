/**
 * Server-side merge rules.
 *
 * One document holds the whole class. Every write is a partial view of it from
 * one browser, so the server decides what each caller is allowed to change:
 *
 *  - teacher  : questions, exam config, student profiles, results, new admins
 *  - student  : own profile (name) and own result for today (first submit wins)
 *  - anyone   : nothing else. Totals are always recomputed here, never trusted.
 */


/* ── Role-scoped reads ──────────────────────────────────────────────────────
   The store holds the whole class. A browser must only ever receive the slice
   its own role needs: the teacher gets everything, a student gets their own
   record, their own results and today's paper with the answers stripped. */

const DEFAULT_CLASS_CODE = 'ENGLISH-2026';

/** The same comparison the marking has always used, now on the server. */
function normalizeAns(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[.,!?;:"'()\[\]\u2014\u2013-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The class is in Egypt: "today" is the Cairo date, whatever the server clock. */
function todayString(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/* Identical to the browser's seeded shuffle, so the server can work out which
   paper a grade is sitting today without trusting the client for it. */
function seededShuffle(array, seed) {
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

/** The question ids this grade is sitting today. */
function paperIdsFor(state, gradeId, today = todayString()) {
  const cfg = state.config || {};
  const questions = state.questions || {};
  const published = gradeId ? cfg.exams?.[gradeId] : null;
  if (published && published.date === today && Array.isArray(published.questionIds) && published.questionIds.length) {
    return published.questionIds.filter((id) => questions[id]);
  }
  const allIds = Object.keys(questions);
  if (!allIds.length) return [];
  const size = cfg.quizSize || 5;
  const seed = `${today}|${cfg.examSeed || ''}|${gradeId || ''}`;
  return seededShuffle(allIds, seed).slice(0, Math.min(size, allIds.length));
}

/**
 * What a signed-in student may see: their own record, their own results, the
 * paper in front of them without a single answer key, a minimal teacher card
 * and the public settings. No other student's email, no question bank.
 */
function studentView(state, uid, today = todayString()) {
  const src = normalise(state);
  const me = src.users.students[uid];
  if (!me) {
    return { users: { admins: {}, students: {} }, questions: {}, dailyResults: {}, config: { grades: src.config?.grades || [] } };
  }
  const gradeId = me.gradeId || null;
  const ids = paperIdsFor(src, gradeId, today);

  const questions = {};
  for (const id of ids) {
    const q = src.questions[id];
    if (!q) continue;
    const { correctAnswer, ...rest } = q;
    questions[id] = rest;
  }

  const students = {};
  for (const [id, s] of Object.entries(src.users.students)) {
    students[id] = id === uid
      ? { ...s, password: undefined }
      : {
          id,
          name: s.name || 'Student',
          totalScore: s.totalScore || 0,
          level: s.level || null,
          status: s.status || 'active'
        };
  }
  delete students[uid].password;

  const teacher = Object.values(src.users.admins)[0];
  const admins = teacher
    ? {
        [teacher.id || 'admin']: {
          id: teacher.id,
          name: teacher.name,
          nameAr: teacher.nameAr,
          nameEn: teacher.nameEn,
          photo: teacher.photo,
          role: 'teacher'
        }
      }
    : {};

  const exams = {};
  if (gradeId && ids.length) {
    const published = src.config?.exams?.[gradeId] || {};
    exams[gradeId] = {
      date: today,
      questionIds: ids,
      durationMinutes: published.durationMinutes || src.config?.examDurationMinutes || 5,
      kind: published.kind || 'daily'
    };
  }

  return {
    users: { admins, students },
    questions,
    dailyResults: { [uid]: src.dailyResults[uid] || {} },
    config: { ...src.config, exams },
    studentView: true
  };
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function emptyState() {
  return {
    users: { admins: {}, students: {} },
    questions: {},
    dailyResults: {},
    config: { quizSize: 5, currentExamDate: null, currentExamQuestions: [], examSeed: null }
  };
}

function normalise(state) {
  const out = state && typeof state === 'object' ? state : emptyState();
  out.users = out.users && typeof out.users === 'object' ? out.users : {};
  out.users.admins = out.users.admins && typeof out.users.admins === 'object' ? out.users.admins : {};
  out.users.students = out.users.students && typeof out.users.students === 'object' ? out.users.students : {};
  out.questions = out.questions && typeof out.questions === 'object' ? out.questions : {};
  out.dailyResults = out.dailyResults && typeof out.dailyResults === 'object' ? out.dailyResults : {};
  out.config = out.config && typeof out.config === 'object' ? out.config : {};
  return out;
}

function mergeUserRecord(existing, incoming, role) {
  const merged = { ...(existing || {}), ...(incoming || {}), role };
  const incomingPassword = incoming?.password;
  const hasIncomingPassword = typeof incomingPassword === 'string' && incomingPassword.length > 0;
  if (!hasIncomingPassword && existing?.password) merged.password = existing.password;
  if (!merged.name && existing?.name) merged.name = existing.name;
  if (!merged.email && existing?.email) merged.email = existing.email;
  if (!merged.createdAt && existing?.createdAt) merged.createdAt = existing.createdAt;
  // Profile photo: a client-downscaled JPEG data URL, or nothing. Cap it so a
  // crafted request cannot stuff megabytes into the KV store.
  if (typeof merged.photo === 'string' && merged.photo.startsWith('data:image/') && merged.photo.length <= 200000) {
    // keep it
  } else if (existing?.photo && merged.photo === undefined) {
    merged.photo = existing.photo;
  } else {
    delete merged.photo;
  }
  if (merged.status !== 'pending') merged.status = 'active';
  for (const key of ['nameAr', 'nameEn']) {
    if (merged[key] === undefined) continue;
    const v = String(merged[key]).trim().slice(0, 80);
    if (v) merged[key] = v; else delete merged[key];
  }
  delete merged.totalScore; // never trusted from a client; recomputed below
  return merged;
}

/** Total points = sum of the student's saved daily scores. */
function recomputeTotals(state) {
  for (const [uid, student] of Object.entries(state.users.students)) {
    const results = state.dailyResults[uid] || {};
    let total = 0;
    for (const res of Object.values(results)) {
      const score = Number(res?.score);
      if (Number.isFinite(score) && score > 0) total += score;
    }
    student.totalScore = total;
  }
}

function mergeResults(state, incomingResults, { keepNewest = true } = {}) {
  if (!incomingResults || typeof incomingResults !== 'object') return;
  for (const [uid, dates] of Object.entries(incomingResults)) {
    // A result whose student no longer exists is never merged back in, whatever
    // a stale client still holds in its local copy.
    if (!state.users?.students?.[uid]) continue;
    if (!dates || typeof dates !== 'object') continue;
    if (!state.dailyResults[uid]) state.dailyResults[uid] = {};
    for (const [date, res] of Object.entries(dates)) {
      if (!res || typeof res !== 'object') continue;
      const existing = state.dailyResults[uid][date];
      if (!existing) {
        state.dailyResults[uid][date] = res;
        continue;
      }
      if (!keepNewest) continue;
      const incomingTs = Number(res.timestamp) || 0;
      const existingTs = Number(existing.timestamp) || 0;
      if (incomingTs >= existingTs) state.dailyResults[uid][date] = res;
    }
  }
}

function mergeDatabase(currentState, inputData, actor = {}) {
  const state = normalise(clone(currentState) || emptyState());
  const input = inputData && typeof inputData === 'object' ? inputData : {};
  const isTeacher = actor.role === 'teacher';

  if (input.wipeResults === true && isTeacher) {
    state.dailyResults = {};
    for (const student of Object.values(state.users.students)) student.totalScore = 0;
    recomputeTotals(state);
    return state;
  }

  // Students: profiles may be updated by anyone holding a teacher session, and
  // by the student themselves through mergeStudentData — never here.
  const removed = new Set(state.removedStudentIds || []);
  if (isTeacher && input.users?.students) {
    for (const [id, user] of Object.entries(input.users.students)) {
      if (removed.has(id)) continue; // deleted for good
      state.users.students[id] = mergeUserRecord(state.users.students[id], user, 'student');
    }
  }

  if (isTeacher && input.users?.admins) {
    for (const [id, admin] of Object.entries(input.users.admins)) {
      state.users.admins[id] = mergeUserRecord(state.users.admins[id], admin, 'teacher');
    }
  }

  if (isTeacher && input.questions) {
    state.questions = input.questions;
  }

  // The copy of the bank kept when a teacher wipes it, so the wipe can be
  // undone later, from any device. An explicit null clears it.
  if (isTeacher && Object.prototype.hasOwnProperty.call(input, 'questionsBackup')) {
    state.questionsBackup = input.questionsBackup || null;
  }

  if (isTeacher && input.config) {
    state.config = { ...state.config, ...input.config };
  }

  // Tombstones: a removed student id stays removed, whatever a stale client sends later.
  if (isTeacher && Array.isArray(input.removedStudentIds)) {
    const set = new Set([...(state.removedStudentIds || []), ...input.removedStudentIds]);
    state.removedStudentIds = [...set].slice(-1000);
  }

  if (isTeacher && Array.isArray(input.blockedStudentEmails)) {
    const set = new Set([...(state.blockedStudentEmails || []), ...input.blockedStudentEmails]);
    state.blockedStudentEmails = [...set].slice(-500);
  }

  mergeResults(state, input.dailyResults, { keepNewest: true });

  // Permanent removal has to run AFTER the results merge: the client's payload
  // still carries the deleted student's results, and merging them back would
  // resurrect a record for an account that no longer exists.
  if (isTeacher && Array.isArray(input.removedStudentIds)) {
    for (const id of input.removedStudentIds.slice(0, 200)) {
      if (typeof id !== 'string' || !id) continue;
      delete state.users.students[id];
      delete state.dailyResults[id];
    }
  }

  recomputeTotals(state);
  return state;
}

/**
 * A student may only write their own name/email and their own result for a day
 * that has no result yet. First submit wins, so two open tabs cannot double-count.
 */
function mergeStudentData(currentState, inputData, actor = {}) {
  const state = normalise(clone(currentState) || emptyState());
  const input = inputData && typeof inputData === 'object' ? inputData : {};
  const uid = actor.uid;
  if (!uid) return state;

  // A suspended student cannot write anything: no profile changes, no results.
  if (state.users.students[uid]?.suspended === true) return state;
  // Neither can one who is still waiting for the teacher's approval.
  if (state.users.students[uid]?.status === 'pending') return state;

  const incomingStudent = input.users?.students?.[uid];
  if (incomingStudent) {
    const existing = state.users.students[uid] || {};
    const next = { ...existing };
    if (typeof incomingStudent.name === 'string' && incomingStudent.name.trim()) next.name = incomingStudent.name.trim();
    if (typeof incomingStudent.email === 'string' && incomingStudent.email.trim()) next.email = incomingStudent.email.trim();
    // Profile fields a student owns: their two names and their photo.
    for (const key of ['nameAr', 'nameEn']) {
      if (typeof incomingStudent[key] !== 'string') continue;
      const v = incomingStudent[key].trim().slice(0, 80);
      if (v) next[key] = v; else delete next[key];
    }
    if (incomingStudent.photo === null) {
      delete next.photo;
    } else if (typeof incomingStudent.photo === 'string'
      && incomingStudent.photo.startsWith('data:image/')
      && incomingStudent.photo.length <= 200000) {
      next.photo = incomingStudent.photo;
    }
    next.id = uid;
    next.role = 'student';
    state.users.students[uid] = next;
  }

  const incomingResult = input.dailyResults?.[uid];
  if (incomingResult && typeof incomingResult === 'object') {
    if (!state.dailyResults[uid]) state.dailyResults[uid] = {};
    for (const [date, res] of Object.entries(incomingResult)) {
      if (!res || typeof res !== 'object') continue;
      if (state.dailyResults[uid][date]) continue; // already submitted today
      // The score is never taken from the browser: the sheet it sent is marked
      // here against the stored answer key, and that is what gets saved.
      const answers = Array.isArray(res.answers)
        ? res.answers.slice(0, 50).map((a) => {
            const qid = String(a?.qid || '').slice(0, 40);
            const stored = state.questions?.[qid];
            const correct = stored && stored.correctAnswer != null ? String(stored.correctAnswer) : '';
            const chosen = String(a?.chosen || '').slice(0, 200);
            return {
              qid,
              questionText: String(a?.questionText || stored?.questionText || '').slice(0, 500),
              type: String(a?.type || stored?.type || '').slice(0, 40),
              options: Array.isArray(a?.options)
                ? a.options.slice(0, 6).map((o) => String(o).slice(0, 200))
                : (Array.isArray(stored?.options) ? stored.options.slice(0, 6).map((o) => String(o).slice(0, 200)) : []),
              chosen,
              correct,
              ok: Boolean(correct) && normalizeAns(chosen) === normalizeAns(correct)
            };
          })
        : [];
      const score = answers.filter((a) => a.ok).length;

      // Which paper this was. Taken from the exam the teacher published for
      // that grade on that day when the store has it, so the certificate the
      // student reopens is the one the paper actually was.
      const gid = res.gradeId ? String(res.gradeId).slice(0, 20) : '';
      const published = gid ? state.config?.exams?.[gid] : null;
      const kind = (published && published.date === date && published.kind === 'final')
        ? 'final'
        : (res.kind === 'final' ? 'final' : 'daily');

      state.dailyResults[uid][date] = {
        score,
        total: answers.length || Number(res.total) || 0,
        timestamp: Number(res.timestamp) || Date.now(),
        kind,
        ...(gid ? { gradeId: gid } : {}),
        ...(answers.length ? { answers } : {})
      };
    }
  }

  recomputeTotals(state);
  return state;
}

/** What an anonymous visitor may read: the public leaderboard, nothing else. */
function publicView(state) {
  const src = normalise(state);
  const students = {};
  for (const [id, student] of Object.entries(src.users.students)) {
    students[id] = {
      id,
      name: student.name || 'Student',
      totalScore: student.totalScore || 0,
      level: student.level || null
    };
  }
  return {
    users: { admins: {}, students },
    questions: {},
    dailyResults: {},
    // The register form needs the grade list before anyone is signed in.
    config: { grades: Array.isArray(src.config?.grades) ? src.config.grades : [] },
    publicView: true
  };
}

module.exports = {
  mergeDatabase,
  mergeStudentData,
  mergeUserRecord,
  recomputeTotals,
  publicView,
  studentView,
  paperIdsFor,
  normalizeAns,
  todayString,
  normalise,
  emptyState,
  DEFAULT_CLASS_CODE
};

// build marker: 1797873321
