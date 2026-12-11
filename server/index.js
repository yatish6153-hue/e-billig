import './env.js'; // first: settings from .env, before anything reads them
import { openDb, get, resolveDbPath } from './db.js';
import { createApp } from './app.js';
import { ensureDemoAccount, demoAccountEnabled, DEMO_ACCOUNT } from './seed.js';
import { signupAllowed, demoPasswordStillPublic } from './routes/auth.js';
import { startBackupEmails } from './services/backup-email.js';
import { mailReady } from './services/mail.js';

// A port number, or the socket path some hosts hand over in PORT.
const PORT = process.env.PORT || 3000;
// The address to listen on, when the host gives each app its own (alwaysdata sets IP); otherwise every address.
const HOST = String(process.env.IP || '').trim();
const DB_PATH = resolveDbPath();

openDb(DB_PATH);
await ensureDemoAccount();

const app = createApp();
const listening = (callback) => (HOST ? app.listen(PORT, HOST, callback) : app.listen(PORT, callback));

listening(async () => {
  console.log(HOST ? `eBilling is running on ${HOST} port ${PORT}` : `eBilling is running at http://localhost:${PORT}`);
  console.log(`Database: ${DB_PATH}`);
  // Only while the demo login still has its public password: once the owner changes it, there is nothing to show.
  if (demoAccountEnabled() && (await demoPasswordStillPublic())) {
    console.log(`Demo login: ${DEMO_ACCOUNT.email} / ${DEMO_ACCOUNT.password}  (set DEMO_ACCOUNT=false to disable; off by default when NODE_ENV=production or PUBLIC_URL is online)`);
  }
  if (signupAllowed()) {
    console.log('Sign-up is open (ALLOW_SIGNUP=true): anyone who opens this page can make an account. Remove it once yours is made.');
  } else if (!get('SELECT 1 FROM users LIMIT 1')) {
    console.log('No logins yet and sign-up is closed. Start once with ALLOW_SIGNUP=true, make your account, then remove it.');
  }
  if (process.env.TRUST_PROXY === 'true') {
    console.warn('TRUST_PROXY=true believes any address a visitor writes in X-Forwarded-For, so sign-in limits can be dodged.'
      + ' Set it to the number of proxies in front of eBilling instead (1 on Hostinger).');
  }
  console.log(mailReady() ? 'Backup emails: on (SMTP in .env)' : 'Backup emails: off until an email account is set in .env (see .env.example)');
});
startBackupEmails();
