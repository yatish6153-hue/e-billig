// The server's daily backup: a consistent one-file copy of the database, one per weekday, so the last 7 days are kept.
//   DB_PATH=... node server/backup.js [folder]     (folder: ebilling-backups beside the database's folder)
// It opens the database read-only, so the app keeps running, and writes <file>.partial before moving it into place.
// It lives in server/ so it travels in the upload zip; on alwaysdata a daily scheduled task runs it.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveDbPath } from './db.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const source = path.resolve(resolveDbPath());
if (!fs.existsSync(source)) {
  console.error(`No database at ${source}. Set DB_PATH.`);
  process.exit(1);
}
const folder = path.resolve(process.argv[2] || path.join(path.dirname(source), '..', 'ebilling-backups'));
fs.mkdirSync(folder, { recursive: true });
const target = path.join(folder, `ebilling-${DAYS[new Date().getDay()]}.db`);
const partial = `${target}.partial`;
fs.rmSync(partial, { force: true });

const db = new DatabaseSync(source, { readOnly: true });
try {
  db.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
} finally {
  db.close();
}
fs.renameSync(partial, target);
console.log(`Backed up ${source} to ${target} (${Math.round(fs.statSync(target).size / 1024)} KB)`);
