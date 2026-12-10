'use strict';
/**
 * Spawn local CLIs (Cursor `agent`/`cursor`, Gemini `gemini`) without logging secrets.
 * Extra PATH dirs cover common user-local installs (e.g. ~/.local/bin).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { maskText } = require('./mask');

const STRIP_KEYS = ['CURSOR_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

function extraBinDirs() {
  const home = os.homedir();
  return [
    path.join(home, '.local', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    path.join(home, 'bin'),
  ];
}

function findBin(names) {
  const list = Array.isArray(names) ? names : [names];
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...extraBinDirs()];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const name of list) {
      if (!name) continue;
      const base = path.isAbsolute(name) ? name : path.join(dir, name);
      for (const candidate of binCandidates(base)) {
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
          const st = fs.statSync(candidate);
          if (st.isFile() || st.isSymbolicLink()) return candidate;
        } catch { /* next */ }
      }
      if (path.isAbsolute(name)) break;
    }
  }
  return null;
}

const WIN = process.platform === 'win32';
const WIN_EXTS = ['.exe', '.cmd', '.bat', '.com'];

/** Windows starts programs by extension; a file without one is a POSIX shell script and cannot be spawned. */
function binCandidates(base) {
  if (!WIN) return [base];
  if (path.extname(base)) return [base];
  return WIN_EXTS.map((ext) => base + ext);
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function winArg(arg, double) {
  let a = String(arg).replace(/\r?\n/g, ' ');
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');
  a = `"${a}"`.replace(CMD_META, '^$1');
  return double ? a.replace(CMD_META, '^$1') : a;
}

/**
 * spawn() that also starts Windows .cmd / .bat launchers (npx, npm shims, sf, gemini).
 * Node refuses to start those directly, so they go through cmd.exe with every argument escaped.
 */
function spawnCompat(bin, args = [], opts = {}) {
  if (!WIN || !/\.(cmd|bat)$/i.test(bin)) return spawn(bin, args, opts);
  const shim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(bin);
  const line = [String(bin).replace(CMD_META, '^$1'), ...args.map((a) => winArg(a, shim))].join(' ');
  return spawn(process.env.comspec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...opts, windowsVerbatimArguments: true, windowsHide: true });
}

function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  const extras = extraBinDirs().filter((d) => {
    try { return fs.existsSync(d); } catch { return false; }
  });
  env.PATH = [...extras, env.PATH || ''].join(path.delimiter);
  for (const k of STRIP_KEYS) delete env[k];
  return env;
}

function runCli(bin, args, { timeoutMs = 25000, env, cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnCompat(bin, args, { env: childEnv(env), cwd: cwd || process.cwd(), stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(Object.assign(new Error(`${path.basename(bin)} timed out after ${timeoutMs} ms.`), {
        code: 'CLI_TIMEOUT',
        title: `${path.basename(bin)} timed out.`,
        cause: `\`${path.basename(bin)}\` exceeded ${timeoutMs} ms.`,
        action: 'Retry, or Generate will use the built-in engine.',
      }));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(e.message), {
        code: e.code === 'ENOENT' ? 'CLI_MISSING' : 'CLI_SPAWN',
        title: e.code === 'ENOENT' ? `${path.basename(bin)} is not installed.` : `${path.basename(bin)} could not be started.`,
        cause: e.message,
        action: `Install ${path.basename(bin)} and ensure it is on PATH.`,
      }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr: maskText(stderr || '') });
    });
    if (input && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

/** Fire-and-forget spawn so a CLI can open a browser / Terminal for login. */
function spawnDetached(bin, args, { cwd } = {}) {
  const child = spawnCompat(bin, args, {
    env: childEnv(),
    cwd: cwd || process.cwd(),
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child.pid || null;
}

/** https URL safe to pass to `cmd /c start` (quoted). Rejects quotes and cmd metacharacters. */
function safeBrowserUrl(url) {
  const href = String(url || '').trim();
  if (!/^https:\/\/[^\s"]+$/i.test(href)) return '';
  if (/[\r\n"%^&|<>]/.test(href)) return '';
  return href;
}

/**
 * Arguments for `cmd /c start "Salesforce login" cmd /k <sf org login web ...>`.
 * The CLI must be the /k command itself. A nested .cmd file makes the npm shim
 * close the window, so the login page never stays on screen.
 * Throws if a value contains a cmd metacharacter.
 */
function windowsLoginArgs(bin, args) {
  const tokens = [bin, ...(args || [])].map((s) => {
    const v = String(s);
    if (!v || /[\r\n"%^&|<>]/.test(v)) {
      throw new Error('Login command contains a character the Windows console cannot run safely.');
    }
    return /\s/.test(v) ? `"${v}"` : v;
  });
  const inner = tokens.join(' ');
  // cmd.exe /k strips one quote pair when the line contains more than two quotes.
  // A path with spaces is already quoted, so add one extra quote for that case only.
  const command = tokens.some((v) => v.startsWith('"')) ? `"${inner}"` : inner;
  return ['/d', '/c', 'start', '"Salesforce login"', 'cmd.exe', '/k', command];
}

/**
 * Start a CLI login in a visible console on Windows.
 * `spawnDetached` hides `*.cmd` (windowsHide) and drops stdio, so `sf org login web`
 * never shows its browser. A new console lets the CLI open the login page.
 */
function spawnLoginWindow(bin, args, { cwd } = {}) {
  if (process.env.NODE_TEST_CONTEXT) return null;
  if (process.platform !== 'win32') return spawnDetached(bin, args, { cwd });
  const child = spawn(process.env.comspec || 'cmd.exe', windowsLoginArgs(bin, args), {
    detached: true,
    stdio: 'ignore',
    windowsVerbatimArguments: true,
    windowsHide: false,
    cwd: cwd || process.cwd(),
    env: childEnv(),
  });
  child.unref();
  return child.pid || null;
}

/** Open a URL in the default browser (Core/SFCC login pages). No-op in tests. */
function openUrl(url) {
  const href = String(url || '').trim();
  if (!href || process.env.NODE_TEST_CONTEXT) return null;
  if (process.platform === 'darwin') return spawnDetached('open', [href]);
  if (process.platform === 'win32') {
    const safe = safeBrowserUrl(href);
    if (!safe) return null;
    const child = spawn(process.env.comspec || 'cmd.exe', ['/d', '/c', 'start', '""', `"${safe}"`], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
      windowsHide: false,
    });
    child.unref();
    return child.pid || null;
  }
  return spawnDetached('xdg-open', [href]);
}

module.exports = { extraBinDirs, findBin, childEnv, runCli, spawnDetached, spawnCompat, openUrl, spawnLoginWindow, windowsLoginArgs, safeBrowserUrl };
