import express from 'express';
import { get, run, tx } from '../db.js';
import * as v from '../util.js';
import {
  hashPassword, verifyPassword, startSession, endSession, sessionUser, requireAuth, ownerOnly,
  checkLoginAllowed, recordLoginFailure, clearLoginFailures, knownDevice, rememberDevice, forgetDevice,
  knownAddress, rememberAddress,
} from '../auth.js';
import { getBusiness, serializeBusiness } from '../services/business.js';
import { seedDemoCatalog, DEMO_ACCOUNT, demoAccountEnabled } from '../seed.js';
import { dashboardPrefs } from '../../shared/dashboard.js';

/** A login's saved choices; only the parts this app knows are kept. */
function readPreferences(value) {
  let saved = {};
  try {
    saved = JSON.parse(value || '{}') || {};
  } catch {
    // Damaged choices fall back to the defaults.
  }
  return { dashboard: dashboardPrefs(saved.dashboard) };
}

const router = express.Router();

/**
 * Sign-up is closed unless ALLOW_SIGNUP=true, on an empty database too: the owner sets it for the one sign-up
 * that makes their account, then removes it. Logins that already exist, team logins and the demo login don't need it.
 */
export function signupAllowed() {
  return process.env.ALLOW_SIGNUP === 'true';
}

export function password(value, field = 'password', label = 'Password') {
  if (typeof value !== 'string' || value.length < 8) throw v.badRequest(`${label} must be at least 8 characters.`, field);
  if (value.length > 200) throw v.badRequest(`${label} is too long.`, field);
  return value;
}

export function mePayload(userId) {
  const user = get('SELECT id, name, email, business_id, role, preferences FROM users WHERE id = ?', userId);
  const business = serializeBusiness(getBusiness(user.business_id));
  if (user.role === 'team') {
    // A team login sees the jobs only, so it gets just the business's name, logo and currency.
    return {
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      business: {
        id: business.id, name: business.name, currency: business.currency, has_logo: business.has_logo,
        logo_url: business.has_logo ? `/api/view/logo?v=${encodeURIComponent(business.logo_updated_at || '')}` : null,
      },
      has_demo_data: false,
    };
  }
  const demo = get(
    `SELECT (SELECT COUNT(*) FROM products WHERE business_id = ? AND is_demo = 1)
          + (SELECT COUNT(*) FROM customers WHERE business_id = ? AND is_demo = 1)
          + (SELECT COUNT(*) FROM bills WHERE business_id = ? AND is_demo = 1)
          + (SELECT COUNT(*) FROM day_entries WHERE business_id = ? AND is_demo = 1)
          + (SELECT COUNT(*) FROM bookings WHERE business_id = ? AND is_demo = 1)
          + (SELECT COUNT(*) FROM team_members WHERE business_id = ? AND is_demo = 1) AS n`,
    ...Array(6).fill(user.business_id),
  );
  return {
    user: { id: user.id, name: user.name, email: user.email, role: user.role, preferences: readPreferences(user.preferences) },
    business,
    has_demo_data: demo.n > 0,
  };
}

let demoCheck = { hash: null, isPublic: false };

/**
 * Whether the demo login still has its published password. Once the owner changes it (their real bills may be in
 * that login), the sign-in page stops offering "Use demo account", which would only fail and count against them.
 * Checked once per stored hash, since the check is slow.
 */
export async function demoPasswordStillPublic() {
  const user = get('SELECT password_hash FROM users WHERE email = ?', DEMO_ACCOUNT.email);
  if (!user) return false;
  if (demoCheck.hash !== user.password_hash) {
    demoCheck = { hash: user.password_hash, isPublic: await verifyPassword(DEMO_ACCOUNT.password, user.password_hash) };
  }
  return demoCheck.isPublic;
}

router.get('/config', async (req, res) => {
  const demo = demoAccountEnabled() && (await demoPasswordStillPublic());
  res.json({
    demo: demo ? { email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password } : null,
    signup: signupAllowed(),
  });
});

router.post('/register', async (req, res) => {
  // Before anything sent is looked at, so a closed server says nothing about which emails have logins.
  if (!signupAllowed()) {
    throw new v.HttpError(403, 'Sign-up is closed. Ask the owner for a login.', { code: 'SIGNUP_CLOSED' });
  }
  const b = req.body || {};
  const businessName = v.text(b.business_name, 'business_name', 'Business name', { max: 120, required: true });
  const name = v.text(b.name, 'name', 'Your name', { max: 80, required: true });
  const email = v.email(b.email, 'email', 'Email', { required: true });
  const pw = password(b.password);
  if (get('SELECT 1 FROM users WHERE email = ?', email)) {
    throw v.conflict('An account with this email already exists. Sign in instead.', { field: 'email' });
  }
  const hash = await hashPassword(pw);
  const userId = tx(() => {
    const biz = run('INSERT INTO businesses (name, email) VALUES (?, ?)', businessName, email);
    const businessId = Number(biz.lastInsertRowid);
    const user = run('INSERT INTO users (business_id, name, email, password_hash) VALUES (?, ?, ?, ?)', businessId, name, email, hash);
    const uid = Number(user.lastInsertRowid);
    if (v.bool(b.load_demo)) seedDemoCatalog(businessId, uid);
    return uid;
  });
  startSession(req, res, userId);
  rememberDevice(req, res, { id: userId, password_hash: hash });
  rememberAddress({ ip: req.ip, email });
  res.status(201).json(mePayload(userId));
});

router.post('/login', async (req, res) => {
  const b = req.body || {};
  const email = v.email(b.email, 'email', 'Email', { required: true });
  if (typeof b.password !== 'string' || !b.password) throw v.badRequest('Password is required.', 'password');
  const user = get('SELECT id, password_hash FROM users WHERE email = ?', email);
  const attempt = { ip: req.ip, email, device: knownDevice(req, user), known: knownAddress(req.ip, email) };
  checkLoginAllowed(attempt);
  // Counted as a failure before the password check, which is slow: tries sent at the same moment would otherwise
  // all pass the limits before the first one is counted. The right password takes it off again below.
  recordLoginFailure(attempt);
  const ok = user ? await verifyPassword(b.password, user.password_hash) : await verifyPassword(b.password, 'scrypt$AAAA$AAAA');
  if (!user || !ok) throw new v.HttpError(401, 'Incorrect email or password.', { code: 'BAD_CREDENTIALS' });
  // With the demo login off (online), its published password never opens it: the owner's real bills are in that business.
  if (!demoAccountEnabled() && email === DEMO_ACCOUNT.email && b.password === DEMO_ACCOUNT.password) {
    throw new v.HttpError(403, 'This login still has the public demo password. On your own computer, sign in and change it in Settings → Account, then upload the database again.', { code: 'DEMO_PASSWORD' });
  }
  clearLoginFailures(attempt);
  rememberAddress(attempt);
  startSession(req, res, user.id);
  rememberDevice(req, res, user);
  res.json(mePayload(user.id));
});

router.post('/logout', (req, res) => {
  const user = sessionUser(req);
  endSession(req, res);
  if (user) forgetDevice(req, res, user.id);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json(mePayload(req.user.id));
});

/** Save this login's choices: { dashboard: { widgets: [{ key, show }], actions: [...], stats: [...] } }. */
router.put('/preferences', requireAuth, ownerOnly, (req, res) => {
  const body = req.body || {};
  if (!body.dashboard || typeof body.dashboard !== 'object') throw v.badRequest('Nothing to save.', 'dashboard');
  const current = readPreferences(get('SELECT preferences FROM users WHERE id = ?', req.user.id).preferences);
  const next = { ...current, dashboard: dashboardPrefs(body.dashboard) };
  run('UPDATE users SET preferences = ? WHERE id = ?', JSON.stringify(next), req.user.id);
  res.json(mePayload(req.user.id));
});

// A team login's password is set by the owner (Settings → Team login), so only the owner changes their own here.
router.post('/password', requireAuth, ownerOnly, async (req, res) => {
  const b = req.body || {};
  if (typeof b.current_password !== 'string' || !b.current_password) {
    throw v.badRequest('Current password is required.', 'current_password');
  }
  const next = password(b.new_password, 'new_password', 'New password');
  const user = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
  if (!(await verifyPassword(b.current_password, user.password_hash))) {
    throw v.badRequest('Current password is incorrect.', 'current_password');
  }
  const hash = await hashPassword(next);
  run('UPDATE users SET password_hash = ? WHERE id = ?', hash, req.user.id);
  // Sign out other devices, keep this session. The new password retires every remembered browser but this one.
  endSession(req, res);
  run('DELETE FROM sessions WHERE user_id = ?', req.user.id);
  startSession(req, res, req.user.id);
  rememberDevice(req, res, { id: req.user.id, password_hash: hash });
  res.json({ ok: true });
});

// The email the owner signs in with (Settings → Account), checked with their password. Not the business's email on
// bills. A team login's email is changed by the owner, by adding the login again.
router.post('/email', requireAuth, ownerOnly, async (req, res) => {
  const b = req.body || {};
  const email = v.email(b.email, 'email', 'New login email', { required: true });
  if (typeof b.current_password !== 'string' || !b.current_password) {
    throw v.badRequest('Current password is required.', 'current_password');
  }
  const user = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
  if (!(await verifyPassword(b.current_password, user.password_hash))) {
    throw v.badRequest('Current password is incorrect.', 'current_password');
  }
  const taken = () => v.conflict('This email is already used to sign in. Choose another one.', { field: 'email' });
  if (get('SELECT 1 FROM users WHERE email = ? AND id <> ?', email, req.user.id)) throw taken();
  try {
    run('UPDATE users SET email = ? WHERE id = ?', email, req.user.id);
  } catch (err) {
    // Taken by someone else while the password was being checked.
    if (/UNIQUE constraint failed: users\.email/.test(err.message)) throw taken();
    throw err;
  }
  res.json(mePayload(req.user.id));
});

export default router;
