// Password hashing, cookie sessions, CSRF guard and the requireAuth middleware.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { get, run } from './db.js';
import { HttpError } from './util.js';

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 30;
export const SESSION_COOKIE = 'eb_sid';

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, saltB64, keyB64] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

function cookieOptions(req, maxAgeSeconds, path = '/') {
  const secure = req.secure || process.env.COOKIE_SECURE === 'true';
  return [`Path=${path}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`, secure ? 'Secure' : ''].filter(Boolean).join('; ');
}

export function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  run("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  run('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, expires);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieOptions(req, SESSION_DAYS * 86400)}`);
}

export function endSession(req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) run('DELETE FROM sessions WHERE id = ?', sha256(token));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; ${cookieOptions(req, 0)}`);
}

export function sessionUser(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  return get(
    `SELECT u.id, u.name, u.email, u.business_id, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    sha256(token),
  ) || null;
}

export function requireAuth(req, res, next) {
  const user = sessionUser(req);
  if (!user) return next(new HttpError(401, 'Please sign in to continue.', { code: 'UNAUTHENTICATED' }));
  req.user = user;
  req.businessId = user.business_id;
  next();
}

/** Everything but the team's view of the jobs (routes/view.js) is for the owner's login; a team login gets 403. */
export function ownerOnly(req, res, next) {
  if (req.user.role !== 'owner') return next(new HttpError(403, 'This login can only see the jobs in Tracking.', { code: 'TEAM_LOGIN' }));
  next();
}

/**
 * State-changing API calls must carry a custom header. Browsers refuse to send
 * custom headers cross-site without a CORS preflight (which we never approve),
 * so this blocks cross-site request forgery.
 */
export function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'fetch') {
    return next(new HttpError(403, 'Request blocked for security reasons. Please reload the page.', { code: 'CSRF' }));
  }
  next();
}

// A browser that has signed in to a login before gets a device cookie for it (OWASP's "device cookies"), so
// failures made elsewhere never make the owner wait on their own computer or phone. Its MAC is keyed by the
// login's password hash: only this server can make one, and a new password retires them all. Sign out forgets it.
const DEVICE_COOKIE = 'eb_dev';
const DEVICE_DAYS = 60; // each sign-in renews it
const DEVICE_LOGINS = 5; // logins one browser remembers
// One remembered login: userId.expires.mac, the MAC being 43 base64url characters (an HMAC-SHA256).
const DEVICE_PART = /^\d+\.\d+\.[\w-]{43}$/;

function deviceMac(user, expires) {
  return crypto.createHmac('sha256', String(user.password_hash)).update(`device|${user.id}|${expires}`).digest('base64url');
}

/** This browser's id for `user` ({ id, password_hash }) if it has signed in to that login before, else null. */
export function knownDevice(req, user) {
  const value = parseCookies(req.headers.cookie)[DEVICE_COOKIE];
  if (!user || !value || value.length > 1000) return null;
  for (const part of value.split('~')) {
    // Only well-formed parts are compared, so both MACs are plain ASCII of the same length (timingSafeEqual
    // throws on buffers of different lengths, which a made-up cookie with other characters would give).
    if (!DEVICE_PART.test(part)) continue;
    const [id, expires, mac] = part.split('.');
    if (id !== String(user.id) || !(Number(expires) * 1000 > Date.now())) continue;
    if (crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(deviceMac(user, expires)))) return mac;
  }
  return null;
}

/** The logins other than `userId` that this browser remembers (well-formed entries only). */
function otherDevices(req, userId) {
  return (parseCookies(req.headers.cookie)[DEVICE_COOKIE] || '').split('~')
    .filter((part) => DEVICE_PART.test(part) && part.split('.')[0] !== String(userId));
}

function deviceCookie(req, parts) {
  return parts.length
    ? `${DEVICE_COOKIE}=${parts.join('~')}; ${cookieOptions(req, DEVICE_DAYS * 86400, '/api/auth')}`
    : `${DEVICE_COOKIE}=; ${cookieOptions(req, 0, '/api/auth')}`;
}

/** Remember this browser for `user`; call after startSession, which sets the session cookie. */
export function rememberDevice(req, res, user) {
  const expires = String(Math.floor(Date.now() / 1000) + DEVICE_DAYS * 86400);
  const parts = [`${user.id}.${expires}.${deviceMac(user, expires)}`, ...otherDevices(req, user.id).slice(0, DEVICE_LOGINS - 1)];
  res.append('Set-Cookie', deviceCookie(req, parts));
}

/** On Sign out: this browser stops being remembered for `userId` (a shared computer keeps no way past the wait). */
export function forgetDevice(req, res, userId) {
  if (!parseCookies(req.headers.cookie)[DEVICE_COOKIE]) return;
  res.append('Set-Cookie', deviceCookie(req, otherDevices(req, userId)));
}

// Sign-in limits, kept in memory (a restart forgets them). An attempt is { ip, email, device, known }, where
// device is knownDevice()'s id or null, and known says whether this address has signed in to that login lately.
// - One address (or one remembered browser) and one email: 10 failures in 15 minutes, then wait out the 15 minutes.
// - One email from anywhere: after 5 failures, each further try waits twice as long as the one before
//   (1 s, 2 s, 4 s … up to 15 minutes), so guessing from many addresses at once stays slow. A remembered
//   browser, or any browser on an address that has signed in to that login in the last 30 days, skips this wait,
//   and its failures don't add to it: strangers can't keep the owner out of a new phone on the studio's connection.
// The route counts every try as a failure before the (slow) password check and clears it when the password is
// right, so tries sent at the same moment can't all slip past the limits.
// Entries go once they no longer matter. Past maxEntries the fewest failures go first, so a flood of
// one-off failures can't push out the count for a login under attack.
export const LOGIN_LIMITS = {
  windowMs: 15 * 60_000,
  maxFailures: 10,
  freeFailures: 5,
  firstWaitMs: 1000,
  maxWaitMs: 15 * 60_000,
  forgetMs: 24 * 3600_000, // an email's count clears after a day without failures
  knownMs: 30 * 86400_000, // how long an address that signed in to a login skips that email's wait
  maxEntries: 10_000,
};
const bySource = new Map(); // `ip:… or device:…|email` → { count, first, last }
const byEmail = new Map(); // email → { count, first, last }
const knownAddresses = new Map(); // `ip|email` → time of the last successful sign-in from that address
const sourceExpired = (entry, now) => now - entry.first >= LOGIN_LIMITS.windowMs;
const emailExpired = (entry, now) => now - entry.last >= LOGIN_LIMITS.forgetMs;
const sourceKey = ({ ip, email, device }) => `${device ? `device:${device}` : `ip:${ip}`}|${email}`;
const skipsEmailWait = (attempt) => Boolean(attempt.device || attempt.known);

/** How long the next try must wait after the last failure, once an email has `count` failures. */
export function emailWaitMs(count) {
  if (count < LOGIN_LIMITS.freeFailures) return 0;
  return Math.min(LOGIN_LIMITS.firstWaitMs * 2 ** (count - LOGIN_LIMITS.freeFailures), LOGIN_LIMITS.maxWaitMs);
}

function tooMany(ms) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  const minutes = Math.ceil(seconds / 60);
  const wait = seconds < 60 ? `${seconds} second${seconds === 1 ? '' : 's'}` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return new HttpError(429, `Too many failed sign-ins. Try again in ${wait}.`, { code: 'TOO_MANY_TRIES' });
}

function current(map, key, expired, now) {
  const entry = map.get(key);
  if (entry && expired(entry, now)) {
    map.delete(key);
    return null;
  }
  return entry || null;
}

function addFailure(map, key, expired, now) {
  const entry = current(map, key, expired, now) || { count: 0, first: now, last: now };
  entry.count++;
  entry.last = now;
  map.delete(key); // re-added, so the Map stays in order of the latest failure
  map.set(key, entry);
  if (map.size > LOGIN_LIMITS.maxEntries) prune(map, expired, now);
}

function prune(map, expired, now) {
  for (const [key, entry] of map) if (expired(entry, now)) map.delete(key);
  const extra = map.size - Math.floor(LOGIN_LIMITS.maxEntries * 0.9);
  if (extra <= 0) return;
  const order = [...map].sort(([, a], [, b]) => a.count - b.count || a.last - b.last);
  for (const [key] of order.slice(0, extra)) map.delete(key);
}

/** Throws 429 while this attempt has to wait. */
export function checkLoginAllowed(attempt, now = Date.now()) {
  const source = current(bySource, sourceKey(attempt), sourceExpired, now);
  if (source && source.count >= LOGIN_LIMITS.maxFailures) throw tooMany(LOGIN_LIMITS.windowMs - (now - source.first));
  if (skipsEmailWait(attempt)) return;
  const email = current(byEmail, attempt.email, emailExpired, now);
  const wait = email ? emailWaitMs(email.count) - (now - email.last) : 0;
  if (wait > 0) throw tooMany(wait);
}

export function recordLoginFailure(attempt, now = Date.now()) {
  addFailure(bySource, sourceKey(attempt), sourceExpired, now);
  if (!skipsEmailWait(attempt)) addFailure(byEmail, attempt.email, emailExpired, now);
}

export function clearLoginFailures(attempt) {
  bySource.delete(sourceKey(attempt));
  byEmail.delete(attempt.email);
}

/** Whether `ip` has signed in to `email` in the last LOGIN_LIMITS.knownMs. */
export function knownAddress(ip, email, now = Date.now()) {
  const key = `${ip}|${email}`;
  const at = knownAddresses.get(key);
  if (at === undefined) return false;
  if (now - at < LOGIN_LIMITS.knownMs) return true;
  knownAddresses.delete(key);
  return false;
}

/** After a successful sign-in (or sign-up): this address skips that email's wait for a while. */
export function rememberAddress({ ip, email }, now = Date.now()) {
  const key = `${ip}|${email}`;
  knownAddresses.delete(key); // re-added, so the Map stays in order of the latest sign-in
  knownAddresses.set(key, now);
  if (knownAddresses.size > LOGIN_LIMITS.maxEntries) {
    for (const old of knownAddresses.keys()) {
      if (knownAddresses.size <= LOGIN_LIMITS.maxEntries * 0.9) break;
      knownAddresses.delete(old); // the longest ago first
    }
  }
}

/** For tests: how many entries the limits hold, and a way to start again. */
export function loginLimitSizes() {
  return { bySource: bySource.size, byEmail: byEmail.size, knownAddresses: knownAddresses.size };
}

export function resetLoginLimits() {
  bySource.clear();
  byEmail.clear();
  knownAddresses.clear();
}
