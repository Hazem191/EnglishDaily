const fs = require('fs');
const path = require('path');

const KV_KEY = 'daily_english_db';
const BACKUP_PREFIX = 'daily_english_backup:';
const MAX_BACKUPS = 5;

/* ────────────────────────── Redis (production) ────────────────────────── */

/**
 * Store precedence, highest first: an Upstash REST store, then a Vercel KV REST
 * store, then a raw REDIS_URL connection string. Each name is looked up bare and
 * with the prefixes a Vercel integration adds (the store name in front of the
 * key), because a store connected from the dashboard arrives as e.g.
 * ENGLISHDAILYSTORAGE_KV_REST_API_URL while the bare names are empty or stale.
 */
const PREFIXES = ['', 'ENGLISHDAILYSTORAGE_', 'ENGLISHDAILY_'];

function envAny(suffix) {
  for (const prefix of PREFIXES) {
    const key = prefix + suffix;
    if (process.env[key]) return { key, value: process.env[key] };
  }
  return null;
}

const REST_PAIRS = [
  ['upstash_rest', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
  ['kv_rest', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']
];

function candidates() {
  const out = [];
  for (const prefix of PREFIXES) {
    const upUrl = process.env[prefix + 'UPSTASH_REDIS_REST_URL'];
    const upToken = process.env[prefix + 'UPSTASH_REDIS_REST_TOKEN'];
    if (upUrl && upToken) {
      out.push({ source: 'upstash_rest', urlKey: prefix + 'UPSTASH_REDIS_REST_URL', tokenKey: prefix + 'UPSTASH_REDIS_REST_TOKEN', url: upUrl, token: upToken });
    }
    const kvUrl = process.env[prefix + 'KV_REST_API_URL'];
    const kvToken = process.env[prefix + 'KV_REST_API_TOKEN'];
    if (kvUrl && kvToken) {
      out.push({ source: 'kv_rest', urlKey: prefix + 'KV_REST_API_URL', tokenKey: prefix + 'KV_REST_API_TOKEN', url: kvUrl, token: kvToken });
    }
  }
  for (const prefix of PREFIXES) {
    const redisUrl = process.env[prefix + 'REDIS_URL'];
    if (redisUrl) out.push({ source: 'redis_url', urlKey: prefix + 'REDIS_URL', url: redisUrl });
  }
  return out;
}

function configuredSources() {
  return candidates().map((c) => c.urlKey);
}

function hasUpstashRestEnv() {
  return candidates().some((c) => c.source !== 'redis_url');
}

function hasRedisUrlEnv() {
  return candidates().some((c) => c.source === 'redis_url');
}

function hasRedisEnv() {
  return hasUpstashRestEnv() || hasRedisUrlEnv();
}

function readBundledSeed() {
  try {
    return require('./seed-data.json');
  } catch {
    return null;
  }
}

function readSeedFromDisk() {
  const candidates = [
    path.join(__dirname, 'seed-data.json'),
    path.join(process.cwd(), 'db.json'),
    path.join(__dirname, '..', 'db.json')
  ];
  for (const seedPath of candidates) {
    if (!fs.existsSync(seedPath)) continue;
    try {
      return JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    } catch {
      /* try next */
    }
  }
  return null;
}

function readSeed() {
  return readSeedFromDisk() || readBundledSeed();
}

function hasPassword(value) {
  return typeof value === 'string' && value.length > 0;
}

/** Restore passwords wiped by an old client sync (GET stripped them, POST merged without them). */
function repairPasswordsFromSeed(data) {
  const seed = readSeed();
  if (!seed?.users || !data?.users) return false;

  let changed = false;

  const repairBucket = (dataBucket, seedBucket) => {
    if (!dataBucket || !seedBucket) return;

    for (const [id, user] of Object.entries(dataBucket)) {
      if (hasPassword(user?.password)) continue;

      if (hasPassword(seedBucket[id]?.password)) {
        user.password = seedBucket[id].password;
        changed = true;
        continue;
      }

      const email = (user.email || '').trim().toLowerCase();
      const seedMatch = Object.values(seedBucket).find(
        (s) => (s.email || '').trim().toLowerCase() === email && hasPassword(s.password)
      );
      if (seedMatch) {
        user.password = seedMatch.password;
        changed = true;
      }
    }
  };

  repairBucket(data.users.admins, seed.users.admins);
  repairBucket(data.users.students, seed.users.students);
  return changed;
}

function getRestAdapter(cand) {
  const base = String(cand.url).replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${cand.token}`,
    'Content-Type': 'application/json'
  };

  async function command(cmd) {
    const res = await fetch(base, {
      method: 'POST',
      headers,
      body: JSON.stringify(cmd),
      signal: AbortSignal.timeout(8000)
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: text };
    }
    if (!res.ok || (body && body.error)) {
      throw new Error(`REST ${res.status}: ${(body && body.error) || text}`);
    }
    return body ? body.result : null;
  }

  return {
    kind: 'redis',
    source: cand.urlKey,
    protocol: 'rest',
    async get(key) {
      const raw = await command(['GET', key]);
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== 'string') return raw;
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    },
    async set(key, value) {
      await command(['SET', key, JSON.stringify(value)]);
    },
    async keys(pattern) {
      const result = await command(['KEYS', pattern]);
      return Array.isArray(result) ? result : [];
    },
    async del(...keys) {
      if (keys.length) await command(['DEL', ...keys]);
    }
  };
}

/**
 * One short-lived connection per call.
 *
 * The client must fail fast: with the default reconnect strategy a wrong or
 * unreachable REDIS_URL keeps retrying forever, which used to make /api/db hang
 * until the browser gave up instead of returning an error we can read.
 */
async function withUrlClient(url, fn) {
  const { createClient } = require('redis');
  const client = createClient({
    url,
    socket: {
      connectTimeout: 8000,
      reconnectStrategy: () => false
    }
  });
  let lastError = null;
  client.on('error', (err) => {
    lastError = err;
    console.error('Redis error:', err.message);
  });

  const run = async () => {
    await client.connect();
    try {
      return await fn(client);
    } finally {
      try {
        await client.quit();
      } catch {
        /* ignore */
      }
    }
  };

  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(lastError?.message || 'Redis connection timed out after 10s')), 10000);
  });

  try {
    return await Promise.race([run(), guard]);
  } finally {
    clearTimeout(timer);
  }
}

function getUrlAdapter(cand) {
  return {
    kind: 'redis',
    source: cand.urlKey,
    async get(key) {
      return withUrlClient(cand.url, async (client) => {
        const raw = await client.get(key);
        if (!raw) return null;
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      });
    },
    async set(key, value) {
      return withUrlClient(cand.url, async (client) => {
        await client.set(key, JSON.stringify(value));
      });
    },
    async keys(pattern) {
      return withUrlClient(cand.url, (client) => client.keys(pattern));
    },
    async del(...keys) {
      if (!keys.length) return;
      return withUrlClient(cand.url, (client) => client.del(keys));
    }
  };
}

/* ────────────────────────── Local file (development) ────────────────────────── */

const LOCAL_DATA_DIR = process.env.LOCAL_DATA_DIR || path.join(__dirname, '..', 'data');
const LOCAL_DB_FILE = path.join(LOCAL_DATA_DIR, 'db.local.json');

function getFileAdapter() {
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(LOCAL_DB_FILE, 'utf8'));
    } catch {
      return null;
    }
  };
  const write = (value) => {
    fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
    const tmp = `${LOCAL_DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, LOCAL_DB_FILE);
  };
  return {
    kind: 'file',
    async get(key) {
      if (key === KV_KEY) return read();
      const backups = readBackups();
      const entry = backups.find((b) => b.key === key);
      return entry ? entry.value : null;
    },
    async set(key, value) {
      if (key === KV_KEY) return write(value);
      const backups = readBackups();
      backups.push({ key, value, at: Date.now() });
      backups.sort((a, b) => a.at - b.at);
      while (backups.length > MAX_BACKUPS) backups.shift();
      fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
      fs.writeFileSync(LOCAL_BACKUP_FILE, JSON.stringify(backups), 'utf8');
    },
    async keys(pattern) {
      const prefix = String(pattern || '*').replace(/\*$/, '');
      const out = [];
      if (`${KV_KEY}`.startsWith(prefix)) out.push(KV_KEY);
      for (const b of readBackups()) if (b.key.startsWith(prefix)) out.push(b.key);
      return out;
    },
    async del(...keys) {
      const backups = readBackups().filter((b) => !keys.includes(b.key));
      fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
      fs.writeFileSync(LOCAL_BACKUP_FILE, JSON.stringify(backups), 'utf8');
    }
  };
}

const LOCAL_BACKUP_FILE = path.join(LOCAL_DATA_DIR, 'backups.local.json');

function readBackups() {
  try {
    return JSON.parse(fs.readFileSync(LOCAL_BACKUP_FILE, 'utf8'));
  } catch {
    return [];
  }
}

/** The source that actually answered last, or the first one configured. */
let activeSource = null;

function isRedisProtocolUrl(url) {
  return /^rediss?:\/\//i.test(String(url || '').trim());
}

/**
 * The URL decides the protocol. A REST store is an https:// host and is spoken to
 * over HTTP with a bearer token; only a redis:// or rediss:// URL opens a Redis
 * client, and then the credentials come from that URL. Handing a REST host to a
 * Redis client is what produced WRONGPASS against a perfectly good store.
 */
function adapterFor(cand) {
  if (!cand) return getFileAdapter();
  if (isRedisProtocolUrl(cand.url)) return getUrlAdapter(cand);
  return getRestAdapter(cand);
}

function activeCandidate() {
  const list = candidates();
  if (activeSource) {
    const found = list.find((c) => c.urlKey === activeSource);
    if (found) return found;
  }
  return list[0] || null;
}

function storeSource() {
  const cand = activeCandidate();
  return cand ? cand.urlKey : 'file';
}

function getStore() {
  return adapterFor(activeCandidate());
}

/** 'rest' for an https:// REST store, 'redis' for a redis:// connection, 'file' in dev. */
function storeProtocol() {
  const cand = activeCandidate();
  if (!cand) return 'file';
  return isRedisProtocolUrl(cand.url) ? 'redis' : 'rest';
}

function storeKind() {
  return configuredSources().length ? 'redis' : 'file';
}

async function loadFrom(store, source) {
  let data = await store.get(KV_KEY);

  if (!data) {
    const seed = readSeed();
    if (seed) {
      await store.set(KV_KEY, seed);
      data = seed;
      console.log(`Seeded ${source} store from bundled seed-data.json`);
    }
  } else if (repairPasswordsFromSeed(data)) {
    try {
      await store.set(KV_KEY, data);
      console.log('Repaired missing account passwords from seed');
    } catch (err) {
      console.error('Password repair save failed:', err.message);
    }
  }
  return data || null;
}

/**
 * Walk the configured stores in precedence order and use the first one that
 * answers. A store that is configured but unreachable no longer hides the ones
 * below it; every failure is kept so /api/health can name them.
 */
async function loadDatabase() {
  const list = candidates();
  if (!list.length) return loadFrom(adapterFor(null), 'file');

  const first = activeCandidate();
  const order = first ? [first, ...list.filter((c) => c.urlKey !== first.urlKey)] : list;

  const failures = [];
  for (const cand of order) {
    try {
      const data = await loadFrom(adapterFor(cand), cand.urlKey);
      if (activeSource !== cand.urlKey) {
        console.log(`Database store in use: ${cand.source} via ${cand.urlKey}`);
        activeSource = cand.urlKey;
      }
      return data;
    } catch (err) {
      failures.push(`${cand.urlKey}: ${err.message}`);
      console.error(`${cand.source} store failed:`, err.message);
    }
  }
  throw new Error(failures.join(' | '));
}

async function saveDatabase(data) {
  const store = getStore();

  const backupKey = `${BACKUP_PREFIX}${Date.now()}`;
  const current = await store.get(KV_KEY);
  if (current) {
    await store.set(backupKey, current);
    const keys = await store.keys(`${BACKUP_PREFIX}*`);
    if (keys.length > MAX_BACKUPS) {
      const sorted = keys.sort();
      const toDelete = sorted.slice(0, keys.length - MAX_BACKUPS);
      if (toDelete.length) await store.del(...toDelete);
    }
  }

  await store.set(KV_KEY, data);
  return true;
}

module.exports = {
  loadDatabase,
  saveDatabase,
  hasRedisEnv,
  storeKind,
  storeSource,
  storeProtocol,
  configuredSources,
  getStore,
  readSeed,
  KV_KEY,
  LOCAL_DB_FILE
};
