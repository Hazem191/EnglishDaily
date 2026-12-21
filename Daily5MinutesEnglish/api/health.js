const { loadDatabase, hasRedisEnv, storeKind, storeSource, storeProtocol, configuredSources } = require('../lib/db-store');
const { readSession } = require('../lib/session');

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const data = await loadDatabase();
    const students = data?.users?.students ? Object.keys(data.users.students).length : 0;
    const questions = data?.questions ? Object.keys(data.questions).length : 0;
    const session = readSession(req);

    return res.status(200).json({
      ok: true,
      store: storeKind(),
      storeSource: storeSource(),
      storeProtocol: storeProtocol(),
      storeCandidates: configuredSources(),
      redis: hasRedisEnv(),
      database: Boolean(data),
      students,
      questions,
      signedIn: session ? session.role : null,
      time: new Date().toISOString()
    });
  } catch (err) {
    console.error('health check failed:', err);
    return res.status(500).json({
      ok: false,
      store: storeKind(),
      storeSource: storeSource(),
      storeProtocol: storeProtocol(),
      storeCandidates: configuredSources(),
      error: err.message || 'Health check failed'
    });
  }
}

module.exports = handler;
