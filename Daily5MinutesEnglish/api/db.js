const { mergeDatabase, mergeStudentData, publicView, studentView, DEFAULT_CLASS_CODE } = require('../lib/db-merge');
const { loadDatabase, saveDatabase } = require('../lib/db-store');
const { stripSensitiveFields } = require('../lib/sanitize-db');
const { readSession } = require('../lib/session');

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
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

async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const session = readSession(req);

  if (req.method === 'GET') {
    try {
      const data = await loadDatabase();
      if (!data) {
        return res.status(404).json({ status: 'error', message: 'Database not found' });
      }
      // Signed-out visitors get the public leaderboard only.
      if (!session) return res.status(200).json(publicView(data));
      // The teacher owns the store; a student only ever receives their own slice.
      if (session.role === 'teacher') {
        if (data?.config && !data.config.classCode) data.config.classCode = DEFAULT_CLASS_CODE;
        return res.status(200).json(stripSensitiveFields(data, { keepQuestionsBackup: true }));
      }
      return res.status(200).json(studentView(data, session.uid));
    } catch (err) {
      console.error('GET /api/db failed:', err);
      return res.status(500).json({ error: 'Could not read database' });
    }
  }

  if (req.method === 'POST') {
    if (!session) {
      return res.status(401).json({ error: 'Sign in to save' });
    }

    const inputData = parseBody(req);
    if (!inputData) {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }

    try {
      const currentState = (await loadDatabase()) || {};

      // A teacher emptying the bank in one go: keep what was there first, so the
      // wipe can be undone later, from any device or after a reload.
      const incomingQuestions = inputData && typeof inputData.questions === 'object' ? inputData.questions : null;
      const storedQuestions = currentState && typeof currentState.questions === 'object' ? currentState.questions : {};
      if (
        session.role === 'teacher' &&
        incomingQuestions &&
        Object.keys(incomingQuestions).length === 0 &&
        Object.keys(storedQuestions).length > 0
      ) {
        inputData.questionsBackup = {
          at: Date.now(),
          count: Object.keys(storedQuestions).length,
          questions: storedQuestions
        };
      }

      const merged =
        session.role === 'teacher'
          ? mergeDatabase(currentState, inputData, { role: 'teacher', uid: session.uid })
          : mergeStudentData(currentState, inputData, { role: 'student', uid: session.uid });

      await saveDatabase(merged);

      const view = session.role === 'teacher'
        ? stripSensitiveFields(merged, { keepQuestionsBackup: true })
        : studentView(merged, session.uid);
      if (session.role === 'teacher' && view?.config && !view.config.classCode) {
        view.config.classCode = DEFAULT_CLASS_CODE;
      }
      return res.status(200).json({
        status: 'success',
        synced_at: Math.floor(Date.now() / 1000),
        data: view
      });
    } catch (err) {
      console.error('POST /api/db failed:', err);
      return res.status(500).json({ error: err.message || 'Could not save database' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

handler.config = {
  maxDuration: 30,
  api: {
    bodyParser: {
      sizeLimit: '4mb'
    }
  }
};

module.exports = handler;
