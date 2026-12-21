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
      const score = Number(res.score);
      if (!Number.isFinite(score) || score < 0) continue;
      // Keep the answer sheet the student submitted: the teacher's per-student
      // review needs it, and it must survive the server-side merge. Capped and
      // field-checked so a client cannot push arbitrary data into the store.
      const answers = Array.isArray(res.answers)
        ? res.answers.slice(0, 50).map((a) => ({
            qid: String(a?.qid || '').slice(0, 40),
            questionText: String(a?.questionText || '').slice(0, 500),
            type: String(a?.type || '').slice(0, 40),
            options: Array.isArray(a?.options) ? a.options.slice(0, 6).map((o) => String(o).slice(0, 200)) : [],
            chosen: String(a?.chosen || '').slice(0, 200),
            correct: String(a?.correct || '').slice(0, 200),
            ok: Boolean(a?.ok)
          }))
        : [];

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
        total: Number(res.total) || 0,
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
  normalise,
  emptyState
};

// build marker: 1797873321
