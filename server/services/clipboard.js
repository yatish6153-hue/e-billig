// A bill's PDF put on the clipboard of the computer eBilling runs on, the way File Explorer's Copy does, so that
// Ctrl+V in a WhatsApp chat attaches it: a link to a WhatsApp chat can't carry a file. Only when the browser is on that same
// computer (clipboardReady), and only on Windows, through PowerShell's Set-Clipboard (no dependency).
import { execFile } from 'node:child_process';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadInvoice, getLogo } from './billing.js';
import { invoicePdfBuffer, pdfFilename } from './pdf.js';
import { HttpError, badRequest } from '../util.js';

const DEFAULT_DIR = path.join(os.tmpdir(), 'ebilling-clipboard');
const KEEP_MS = 2 * 24 * 60 * 60 * 1000; // copies older than two days are deleted

/** Windows' own Copy for one file. The path goes in through the environment, never into the command. */
function windowsCopy(file) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $env:EBILLING_CLIPBOARD_FILE'],
      { env: { ...process.env, EBILLING_CLIPBOARD_FILE: file }, windowsHide: true, timeout: 20000 },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

let copier = null;
let dir = DEFAULT_DIR;

/** Tests swap the copy for a function given the file's path, and the folder for one of their own; null puts them back. */
export function setClipboardCopier(fn, { folder } = {}) {
  copier = fn || null;
  dir = folder || DEFAULT_DIR;
}

const copyFile = () => copier || (process.platform === 'win32' ? windowsCopy : null);

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether the browser making this request is on the computer eBilling runs on, so that computer's clipboard is the
 * user's: the request comes from and is addressed to this computer itself. Behind a proxy (TRUST_PROXY) every request
 * comes from this computer, so never then.
 */
export function isSameComputer(req) {
  if (process.env.TRUST_PROXY) return false;
  return LOOPBACK_IPS.has(req.socket?.remoteAddress) && LOOPBACK_HOSTS.has(req.hostname);
}

export const clipboardReady = (req) => Boolean(copyFile()) && isSameComputer(req);

async function removeOldCopies(now = Date.now()) {
  const names = await readdir(dir).catch(() => []);
  await Promise.all(names.map(async (name) => {
    const old = path.join(dir, name);
    try {
      if (now - (await stat(old)).mtimeMs > KEEP_MS) await rm(old, { recursive: true, force: true });
    } catch {
      // gone already
    }
  }));
}

/** Put a created (not draft) bill's PDF on the clipboard. Returns its file name. */
export async function copyBillPdf(billRow) {
  if (billRow.status === 'draft') throw badRequest('Create the bill first: a draft has no number yet.');
  const copy = copyFile();
  if (!copy) throw new HttpError(409, 'The PDF can be copied only on the computer eBilling runs on.', { code: 'NO_CLIPBOARD' });
  const data = loadInvoice(billRow);
  const pdf = await invoicePdfBuffer(data, getLogo(billRow.business_id));
  await removeOldCopies();
  // A folder per bill, so the file keeps the bill's own name (what WhatsApp shows) and no other bill overwrites it.
  const folder = path.join(dir, `bill-${billRow.id}`);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, pdfFilename(billRow));
  await writeFile(file, pdf);
  try {
    await copy(file);
  } catch {
    throw new HttpError(500, 'The PDF couldn’t be copied to the clipboard.', { code: 'COPY_FAILED' });
  }
  return { file: path.basename(file) };
}
