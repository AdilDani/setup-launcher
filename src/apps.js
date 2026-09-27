'use strict';
/**
 * Resolves a friendly app name ("chrome", "code", "idea") to something that
 * can actually be launched, so setup files stay readable and portable.
 *
 * Lookup order: explicit path -> alias table -> PATH -> the App Paths registry
 * key -> Start Menu shortcuts -> the Start menu app list (which is the only
 * thing that finds Store apps). Anything unresolved is handed to the shell,
 * which still works for documents, URLs and shell: targets.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ENV = process.env;
const PF = ENV['ProgramFiles'] || 'C:\\Program Files';
const PF86 = ENV['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const LOCAL = ENV['LOCALAPPDATA'] || path.join(os.homedir(), 'AppData\\Local');
const ROAMING = ENV['APPDATA'] || path.join(os.homedir(), 'AppData\\Roaming');
const WINDIR = ENV['WINDIR'] || 'C:\\Windows';

/**
 * Common apps, with the window `process` name to match after launching.
 * `candidates` are tried in order; the first that exists on disk wins.
 */
const KNOWN = {
  chrome: {
    process: 'chrome.exe', browser: 'chromium',
    candidates: [`${PF}\\Google\\Chrome\\Application\\chrome.exe`,
                 `${PF86}\\Google\\Chrome\\Application\\chrome.exe`,
                 `${LOCAL}\\Google\\Chrome\\Application\\chrome.exe`],
  },
  edge: {
    process: 'msedge.exe', browser: 'chromium',
    candidates: [`${PF86}\\Microsoft\\Edge\\Application\\msedge.exe`,
                 `${PF}\\Microsoft\\Edge\\Application\\msedge.exe`],
  },
  firefox: {
    process: 'firefox.exe', browser: 'firefox',
    candidates: [`${PF}\\Mozilla Firefox\\firefox.exe`, `${PF86}\\Mozilla Firefox\\firefox.exe`],
  },
  brave: {
    process: 'brave.exe', browser: 'chromium',
    candidates: [`${PF}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
                 `${PF86}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`],
  },
  code: {
    process: 'Code.exe',
    candidates: [`${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`,
                 `${PF}\\Microsoft VS Code\\Code.exe`],
  },
  idea: {
    process: 'idea64.exe',
    candidates: [`${PF}\\JetBrains\\*\\bin\\idea64.exe`,
                 `${LOCAL}\\Programs\\*IDEA*\\bin\\idea64.exe`],
  },
  terminal:  { process: 'WindowsTerminal.exe', candidates: [`${LOCAL}\\Microsoft\\WindowsApps\\wt.exe`] },
  wt:        { process: 'WindowsTerminal.exe', candidates: [`${LOCAL}\\Microsoft\\WindowsApps\\wt.exe`] },
  powershell:{ process: 'powershell.exe', candidates: [`${WINDIR}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`] },
  cmd:       { process: 'cmd.exe', candidates: [`${WINDIR}\\System32\\cmd.exe`] },
  explorer:  { process: 'explorer.exe', candidates: [`${WINDIR}\\explorer.exe`] },
  notepad:   { process: 'Notepad.exe', candidates: [`${WINDIR}\\System32\\notepad.exe`] },
  spotify:   { process: 'Spotify.exe', candidates: [`${ROAMING}\\Spotify\\Spotify.exe`] },
  discord:   { process: 'Discord.exe', candidates: [`${LOCAL}\\Discord\\Update.exe`], args: ['--processStart', 'Discord.exe'] },
  slack:     { process: 'slack.exe', candidates: [`${LOCAL}\\slack\\slack.exe`] },
  obsidian:  { process: 'Obsidian.exe', candidates: [`${LOCAL}\\Obsidian\\Obsidian.exe`] },
  postman:   { process: 'Postman.exe', candidates: [`${LOCAL}\\Postman\\Postman.exe`] },
  docker:    { process: 'Docker Desktop.exe', candidates: [`${PF}\\Docker\\Docker\\Docker Desktop.exe`] },
  teams:     { process: 'ms-teams.exe', candidates: [], shell: 'ms-teams:' },
  // The desktop app lives in WindowsApps and can only be started through its
  // AUMID; a bare "claude" on PATH is the CLI, which is a different program.
  claude:    { process: 'claude.exe', candidates: [], startApp: 'Claude' },
};

const resolveCache = new Map();

function exists(p) {
  if (!p) return false;
  try {
    fs.statSync(p);
    return true;
  } catch {
    // App-execution aliases under WindowsApps are reparse points that stat can
    // refuse outright; a directory listing still sees them.
    try {
      const base = path.basename(p).toLowerCase();
      return fs.readdirSync(path.dirname(p)).some((n) => n.toLowerCase() === base);
    } catch { return false; }
  }
}

/** Supports a `*` in any path segment; newest match (by name) wins. */
function expandGlob(pattern) {
  if (!pattern.includes('*')) return [pattern];
  const parts = pattern.split('\\');
  let roots = [parts[0]];
  for (const seg of parts.slice(1)) {
    const next = [];
    for (const r of roots) {
      if (!seg.includes('*')) { next.push(path.join(r, seg)); continue; }
      const rx = new RegExp('^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
      let entries = [];
      try { entries = fs.readdirSync(r); } catch { /* missing dir */ }
      for (const e of entries.sort().reverse()) if (rx.test(e)) next.push(path.join(r, e));
    }
    roots = next;
  }
  return roots;
}

function firstExisting(candidates) {
  for (const c of candidates || []) {
    for (const p of expandGlob(c)) if (exists(p)) return p;
  }
  return null;
}

function fromPath(name) {
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const hits = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    // Prefer a real exe: JetBrains puts foo.bat next to foo64.exe in bin, and
    // `where` can list the script first.
    const first = hits.find((p) => /\.exe$/i.test(p)) || hits[0];
    return exists(first) ? first : null;
  } catch { return null; }
}

/** The App Paths key is how the shell resolves bare names typed into Run. */
function fromAppPaths(name) {
  const exe = name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`;
  for (const root of ['HKLM', 'HKCU']) {
    try {
      const out = execFileSync('reg.exe',
        ['query', `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, '/ve'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/m.exec(out);
      if (m) {
        const p = expand(m[1].trim().replace(/^"|"$/g, ''));
        if (exists(p)) return p;
      }
    } catch { /* key not present */ }
  }
  return null;
}

function expand(s) {
  return s.replace(/%([^%]+)%/g, (all, key) => ENV[key] || all);
}

const START_MENU_DIRS = [
  path.join(ROAMING, 'Microsoft\\Windows\\Start Menu\\Programs'),
  path.join(ENV['ProgramData'] || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
];

function findShortcut(name) {
  const want = name.toLowerCase().replace(/\.exe$/, '');
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name.toLowerCase().endsWith('.lnk')) {
        const base = e.name.slice(0, -4).toLowerCase();
        if (base === want) hits.unshift(full);
        else if (base.includes(want)) hits.push(full);
      }
    }
  };
  for (const d of START_MENU_DIRS) walk(d, 0);
  return hits[0] || null;
}

function shortcutTarget(lnk) {
  try {
    const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk.replace(/'/g, "''")}');Write-Output $s.TargetPath`;
    const out = execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return exists(out) ? out : null;
  } catch { return null; }
}

/**
 * The Start menu's own app list. This is the only lookup that finds Store /
 * packaged apps (Terminal, Claude, Calculator), whose executables sit in
 * WindowsApps and refuse to launch by path.
 */
let startAppsCache = null;
function startApps() {
  if (startAppsCache) return startAppsCache;
  try {
    const out = execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
       'Get-StartApps | ConvertTo-Json -Compress'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });
    const parsed = JSON.parse(out);
    startAppsCache = (Array.isArray(parsed) ? parsed : [parsed])
      .filter((a) => a && a.Name && a.AppID);
  } catch {
    startAppsCache = [];
  }
  return startAppsCache;
}

const normalize = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

function fromStartApps(name) {
  const want = normalize(name);
  if (!want) return null;
  const apps = startApps();
  const exact = apps.find((a) => normalize(a.Name) === want);
  const starts = exact || apps.find((a) => normalize(a.Name).startsWith(want));
  const hit = starts || apps.find((a) => normalize(a.Name).includes(want));
  return hit ? hit.AppID : null;
}

/**
 * @param {string} name  alias, bare exe name, or absolute path
 * @returns {{kind:'exe'|'shell', target:string, process:string|null,
 *            browser:string|null, extraArgs:string[], source:string}}
 */
function resolveApp(name) {
  if (!name) throw new Error('resolveApp: no app given');
  if (resolveCache.has(name)) return resolveCache.get(name);

  const raw = String(name).trim();
  const key = raw.toLowerCase().replace(/\.exe$/, '');
  let result = null;

  // A shell target (protocol, shell:AppsFolder\..., URL) is passed straight on.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw)) {
    result = { kind: 'shell', target: raw, process: null, browser: null, extraArgs: [], source: 'protocol' };
  } else if (exists(expand(raw))) {
    const p = expand(raw);
    result = {
      kind: 'exe', target: p, process: path.basename(p),
      browser: (KNOWN[key] && KNOWN[key].browser) || null, extraArgs: [], source: 'path',
    };
  } else if (KNOWN[key]) {
    const k = KNOWN[key];
    // A `startApp` entry means the real program is packaged: go straight to the
    // Start menu list rather than letting a same-named exe on PATH win.
    const aumid = k.startApp ? fromStartApps(k.startApp) : null;
    if (aumid) {
      result = { kind: 'appsfolder', target: aumid, process: k.process || null,
                 browser: k.browser || null, extraArgs: [], source: 'start-apps' };
    } else {
      const hit = firstExisting(k.candidates) || (k.startApp ? null : fromPath(key) || fromAppPaths(key));
      if (hit) {
        result = { kind: 'exe', target: hit, process: k.process || path.basename(hit),
                   browser: k.browser || null, extraArgs: k.args || [], source: 'known' };
      } else if (k.shell) {
        result = { kind: 'shell', target: k.shell, process: k.process || null,
                   browser: k.browser || null, extraArgs: [], source: 'known-shell' };
      }
    }
  }

  if (!result) {
    const viaPath = fromPath(raw) || fromPath(`${key}.exe`);
    const viaReg = viaPath ? null : fromAppPaths(key);
    const viaLnk = (viaPath || viaReg) ? null : (() => {
      const lnk = findShortcut(key);
      return lnk ? (shortcutTarget(lnk) || lnk) : null;
    })();
    const hit = viaPath || viaReg || viaLnk;
    if (hit) {
      result = {
        kind: hit.toLowerCase().endsWith('.lnk') ? 'shell' : 'exe',
        target: hit,
        process: hit.toLowerCase().endsWith('.exe') ? path.basename(hit) : null,
        browser: null, extraArgs: [],
        source: viaPath ? 'PATH' : viaReg ? 'App Paths' : 'Start Menu',
      };
    } else {
      const aumid = fromStartApps(raw);
      if (aumid) {
        result = { kind: 'appsfolder', target: aumid, process: null,
                   browser: null, extraArgs: [], source: 'start-apps' };
      }
    }
  }

  // Last resort: let the shell figure it out (documents, unknown protocols).
  if (!result) {
    result = { kind: 'shell', target: raw, process: null, browser: null, extraArgs: [], source: 'shell-fallback' };
  }

  resolveCache.set(name, result);
  return result;
}

/** Names the resolver knows without any disk lookup, for the UI's help text. */
function knownAppNames() {
  return Object.keys(KNOWN).sort();
}

function clearCache() {
  resolveCache.clear();
}

module.exports = { resolveApp, knownAppNames, clearCache, KNOWN };
