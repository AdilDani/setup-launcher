# Setup Launcher guide

The details behind the [README](../README.md). The file format is in [SCHEMA.md](../SCHEMA.md).

## New from prompt

The app asks first, then saves a draft and copies a request that includes the
whole file format. Paste it into Claude, ChatGPT, Gemini or a coding agent.
Copy the reply and press **Paste reply** on the draft. Setup Launcher never
contacts an AI itself. If a reply contains `run` steps (shell commands), every
command is listed and you confirm before anything is saved.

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
on any monitor. Full reference: **[SCHEMA.md](../SCHEMA.md)**.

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
shows the active path in its footer.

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

`npm test` runs the placement, monitor-requirement, tab and paste-reply tests.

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

## Releasing

Releases are automatic. Every push to `main` that changes code (anything but
Markdown, `docs/` and issue templates) runs `.github/workflows/release.yml`
on Windows: it runs the tests, builds the installer and publishes it as a new
GitHub release, `v<major>.<minor>.<run number>`. To start a new minor or major
line, change `version` in `package.json`. The workflow can also be started by
hand from the Actions tab.
