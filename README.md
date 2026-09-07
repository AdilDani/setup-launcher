# Setup Launcher

Define desktop setups — which apps open, where their windows go, which tabs
load, which commands run — and apply one with a double-click or at login.

```
npm install
npm run rebuild-app
```

That builds and installs the app, putting **Setup Launcher** on your desktop
and in the Start menu. After that it is an ordinary Windows app: no terminal,
no Node needed to run it.

## How it works

A setup is a plain JSON file. The app is a pure executor: it reads the file and
applies it. There is no model call at runtime, so applying a setup is instant,
offline and identical every time.

Two ways to create one:

**Capture layout** — arrange your windows by hand, hit Capture, tick the ones
to keep. It records each window's position, the app behind it and that
process's real command line, so a captured step can reopen an editor on the
right folder rather than just launching a bare app.

**New from prompt** — describe what you want in words. This saves a draft and
copies a request to your clipboard; paste it into Claude Code and the steps get
written into the file. Reload in the app (F5) and the setup is ready.

Either way the result is an editable JSON file. The **JSON** tab edits it
in-place with validation on save, or open it in your editor of choice.

## Running a setup

- Double-click it in the list, or select it and press **Run setup**.
- **Options → Desktop shortcut** puts a shortcut on your desktop that applies
  the setup without opening this app.
- **Options → Run at startup** adds an entry to your Windows Startup folder,
  with an optional delay so the desktop can settle first. Only one setup can
  hold this at a time.

Both use the same headless path: `"Setup Launcher.exe" --run <setup-id>`.

## What a step can do

`launch` an app and place its window · `browser` with a set of tabs ·
`open` a file, folder or URL · `run` a shell or PowerShell command ·
`move`, `focus` or `close` something already open · `delay`.

Positions are presets (`left-half`, `right-third`, `top-left`, …), grid cells
(`{"grid": "3x2", "cell": 0}`), fractions of the work area, or exact pixels,
on any monitor. Full reference: **[SCHEMA.md](SCHEMA.md)**.

## Multiple monitors

Monitors are identified by hardware, not position. Each gets a key from its
PnP id — `CMN1621`, `LEN61F6` — that survives unplugging and reordering, unlike
`\\.\DISPLAY1` and the monitor index, which Windows reassigns by position.
Two identical screens are told apart by their connector UID.

A setup can require specific monitors, a monitor count, or both:

```json
"requires": {
  "monitors": ["CMN1621", "LEN61F6"],
  "monitorCount": 2
}
```

If the requirement is not met the setup will not run — the Run button is
disabled with the reason, and the desktop shortcut and startup entry refuse
too, rather than collapsing a three-screen layout onto one. Capturing on more
than one monitor fills this in automatically.

The **Displays** tab shows every monitor's key, lets you rename them to
something memorable, and lists monitors Windows remembers but that are
unplugged — so you can write the docked setup while undocked.

## Installing and rebuilding

`npm run rebuild-app` (or double-click `bin\rebuild.cmd`) any time you change
the source: it closes the running copy, rebuilds, and installs over the
previous version in place. The desktop shortcut keeps working because the
install path never changes.

`npm start` still runs straight from source when you want a dev loop without
reinstalling. `npm run rebuild-app -- --no-install` builds the installer only.

### Where things live

| | |
| --- | --- |
| Installed app | `%LOCALAPPDATA%\Programs\setup-launcher\Setup Launcher.exe` |
| Your setups | `%APPDATA%\setup-launcher\setups` |
| Build output | `build/` (git-ignored) |

Setups live **outside** the install directory on purpose, so rebuilding,
reinstalling or uninstalling never touches them. The bundled example is copied
in on first run only. Override the location with `SETUP_LAUNCHER_DIR`; the app
shows the active path in its footer and embeds it in the "copy request for
Claude Code" text.

Uninstall via Windows Settings → Apps. Your setups are left in place.

## Layout

```
main.js          Electron main process, IPC, CLI (--run/--startup/--delay)
preload.js       contextBridge API for the renderer
src/win32.js     FFI over user32/dwmapi: enumerate, measure and move windows
src/displays.js  stable monitor identity, and requirement checking
src/layout.js    place specs -> pixel boxes
src/apps.js      "chrome" -> a real executable (PATH, registry, Store apps)
src/runner.js    executes a plan, waits for windows, reports progress
src/capture.js   current desktop -> a setup plan
src/setups.js    file storage and validation
src/shortcuts.js Startup-folder and desktop .lnk plumbing
renderer/        the UI
tools/rebuild.js build + install over the existing version
tools/probe.js   CLI: inspect windows, resolve an app, dry-run a plan
setups/          examples seeded into the real setups folder on first run
```

`npm test` runs the placement and monitor-requirement tests.

## Notes

Everything works in physical pixels with per-monitor DPI awareness, so
placement is exact on a scaled display. Window frames are measured with
`DWMWA_EXTENDED_FRAME_BOUNDS` rather than `GetWindowRect`, so tiled windows sit
flush instead of leaving the ~7px invisible resize border as a gap.

Captured browser steps come back with an empty `tabs` list — the open URLs
cannot be read from outside the browser. Fill them in, and the step will
recreate that window properly.

The app is unsigned, so Windows SmartScreen may warn on first install
("More info" → "Run anyway"). Signing it would need a code-signing certificate.
