/**
 * Signed session cookies.
 *
 * The browser never holds the API secret any more: /api/auth issues an
 * HMAC-signed, HttpOnly cookie and /api/db authorises every request from it.
 */
const crypto = require('crypto');

const COOKIE_NAME = 'de_session';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 14; // 14 days

let devSecret = null;

/**
 * The cookie signing key.
 *
 * In production it must come from the environment. With nothing configured the
 * app still runs, but on a random key for this process only: sessions do not
 * survive a restart, and - unlike a constant kept in this file - nobody can
 * read the source and mint their own cookie.
 */
function secret() {
  const configured = process.env.SESSION_SECRET || process.env.API_SECRET;
  if (configured) return configured;
  if (!devSecret) {
    devSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[session] SESSION_SECRET is not set: using a random key for this process only.');
  }
  return devSecret;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64');
}

function sign(payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = b64url(crypto.createHmac('sha256', secret()).update(body).digest());
  return `${body}.${mac}`;
}

function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = b64url(crypto.createHmac('sha256', secret()).update(body).digest());
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(fromB64url(body).toString('utf8'));
    if (!payload?.uid || !payload?.role) return null;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function readSession(req) {
  const cookies = parseCookies(req.headers?.cookie);
  return verify(cookies[COOKIE_NAME]);
}

function sessionCookie(payload) {
  const token = sign({ ...payload, exp: Date.now() + MAX_AGE_SECONDS * 1000 });
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_SECONDS}${secure}`;
}

function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function setSession(res, payload) {
  res.setHeader('Set-Cookie', sessionCookie(payload));
}

function clearSession(res) {
  res.setHeader('Set-Cookie', clearCookie());
}

module.exports = { readSession, setSession, clearSession, verify, sign, COOKIE_NAME };
