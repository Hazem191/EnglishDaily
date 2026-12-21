const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

/**
 * Local development server.
 *
 * Serves the static pages and mounts the same serverless handlers that run on
 * Vercel (api/db.js, api/auth.js, api/health.js), so the local app behaves like
 * production: signed session cookies, server-side merge, real persistence.
 *
 * Storage: Upstash/Vercel KV when the env vars are set, otherwise a local JSON
 * file at data/db.local.json (seeded from db.json on first run).
 */

app.use(express.json({ limit: '50mb' }));

const dbHandler = require('./api/db');
const authHandler = require('./api/auth');
const healthHandler = require('./api/health');

app.all('/api/db', (req, res) => dbHandler(req, res));
app.all('/api/auth', (req, res) => authHandler(req, res));
app.all('/api/health', (req, res) => healthHandler(req, res));
// Legacy path kept so the client's fallback probe works locally too.
app.all('/api.php', (req, res) => dbHandler(req, res));

app.use(express.static(__dirname, { extensions: ['html'] }));

app.listen(PORT, () => {
  const { storeKind, LOCAL_DB_FILE } = require('./lib/db-store');
  const where = storeKind() === 'redis' ? 'Upstash / Vercel KV' : LOCAL_DB_FILE;
  console.log(`Daily English running at http://localhost:${PORT}`);
  console.log(`Data store: ${where}`);
});
