# Setup file format

One JSON file per setup, in `setups/`. The filename (minus `.json`) is the id
used by `--run <id>`, desktop shortcuts and the startup entry.

```json
{
  "name": "Work",
  "description": "Backend project, docs and mail",
  "createdFrom": "prompt",
  "prompt": "the original description, kept for reference",
  "requires": { "monitors": ["CMN1621", "LEN61F6"] },
  "steps": [ ... ]
}
```

Only `name` and `steps` matter to the runner. Steps run in order; a step that
fails is logged and the run continues. `requires` is checked *before* anything
launches — see *Monitors* below.

### Running a setup from the keyboard

A setup can claim a global shortcut:

```json
{ "name": "Work", "hotkey": "Ctrl+Alt+1", "steps": [ ... ] }
```

Pressing it applies that setup from anywhere, showing only the progress panel —
the manager never comes to the front. Windows gives a shortcut to one program
only, so a combination something else already owns will not register; the app
says so rather than leaving you with a key that quietly does nothing.

This works while Setup Launcher is running. To apply a setup without the app
open, use a desktop shortcut.

There is also one app-wide shortcut, set in Settings rather than here, which
just summons the manager window. It is off until you set it.

### Turning a step off

Any step may carry `"enabled": false`, and is then skipped instead of run:

```json
{ "type": "run", "command": "pnpm run dev:admin", "enabled": false }
```

The Steps tab has a toggle on each row for this. A disabled step stays in the
file with its configuration intact — it is muted, not deleted — so it can be
switched back on without retyping it. Omit the field for the normal case;
`enabled` defaults to true.

---

## Step types

### `launch` — start an app and place its window

```json
{
  "type": "launch",
  "label": "API project",
  "app": "code",
  "args": ["C:\\projects\\api"],
  "cwd": "C:\\projects",
  "place": "left-half",
  "state": "normal",
  "match": { "process": "Code.exe" },
  "newWindow": false,
  "reuse": true,
  "focus": false,
  "waitMs": 15000,
  "after": 500
}
```

| field | meaning |
| --- | --- |
| `app` | alias (see below), bare exe name, or full path |
| `args` | argv array, **not** a command string |
| `place` | where the window goes — see *Placement* |
| `state` | `normal`, `maximized`, `minimized` |
| `match` | how to find the window once it appears |
| `newWindow` | `true` forces a fresh window instead of reusing one |
| `reuse` | `false` always launches, even if a window already matches |
| `focus` | leave this window focused |
| `waitMs` | how long to wait for the window (default 15000) |
| `after` | pause in ms after this step |
| `desktop` | which virtual desktop to open on — see *Virtual desktops* |
| `admin` | launch elevated, raising a UAC prompt |

`admin` comes with a caveat worth knowing before you use it: Windows will not
let a normal program move, resize or focus an elevated window. The app still
launches, but its `place` is ignored, and the run log says so rather than
failing silently. To position elevated windows, Setup Launcher must itself be
running as administrator.

By default a `launch` step **reuses** an already-open window of that app and
just repositions it, rather than opening a duplicate.

### `browser` — a browser window with a set of tabs

```json
{
  "type": "browser",
  "browser": "chrome",
  "tabs": ["https://mail.google.com", "https://github.com/notifications"],
  "profile": "Profile 1",
  "private": false,
  "place": "right-half"
}
```

Opens one new window containing those tabs. `newWindow` defaults to `true`
here. Chromium browsers and Firefox both work; the command line differs and is
handled for you.

#### Adding tabs to the browser you already have open

```json
{ "type": "browser", "browser": "chrome", "tabs": ["http://localhost:5173"], "newWindow": false }
```

With `newWindow: false` the tabs are added to the browser's most recent
window, and if the browser is not running it starts with them — one step
covers both cases. Leave out `place` here unless you mean it: there is no new
window to position, so it would move the window the tabs landed in.
(Chromium only; Firefox always opens a new window.)

#### Tabs are filled in when you capture

Capturing a Chrome, Edge or Brave window fills `tabs` in for you, without any
browser extension. Two sources are combined:

- **Which tabs are open, and in what order** — read from the accessibility
  layer Windows provides for screen readers, which reports the tab strip live.
  It gives titles only, never addresses.
- **Which address goes with which title** — read from the file the browser
  continuously writes so it can restore your tabs after a crash.

The browser holds the file for the *current* session open and will not let
anything else read it, but it starts a fresh one every few minutes and releases
the last, so the snapshot is usually a minute or two old. Matching the live
titles against it recovers the addresses.

A tab opened since that snapshot cannot be recovered. Those are named in the
step's `_note` rather than dropped, so you know exactly what to paste in:

```json
{
  "type": "browser",
  "browser": "chrome",
  "tabs": ["https://mangadex.org/title/blame", "..."],
  "_note": "49 of 50 tabs recovered. Not found (opened since the browser last saved, 3 min ago): \"Not What I Needed | YouTube Music\""
}
```

Firefox is not covered — it stores sessions in a different format.

To turn this off, set `captureBrowserTabs` to `false` in Settings. Nothing is
read unless you start a capture, and nothing leaves your machine.

### `open` — open a file, folder or URL with the shell

```json
{ "type": "open", "target": "C:\\docs\\notes.docx", "place": "right-half" }
{ "type": "open", "target": "C:\\projects\\api", "with": "code", "place": "left-half" }
```

Without `with`, Windows picks the default program. To position the result,
give a `match` so the window can be identified.

### `run` — a shell command

```json
{ "type": "run", "command": "wsl -d Ubuntu -- docker compose up -d", "wait": true, "hidden": true }
```

`shell` may be `"powershell"` (default is `cmd`). `wait: true` blocks until it
exits and fails the step on a non-zero code unless `ignoreExitCode` is set.
`hidden` defaults to true — set it to `false` if you want to see the console.

### `move` — reposition something already open

```json
{ "type": "move", "match": { "process": "Spotify.exe" }, "place": "bottom-right", "all": false }
```

### `close`, `focus`, `delay`

```json
{ "type": "close", "match": { "process": "Teams.exe" } }
{ "type": "focus", "match": { "process": "Code.exe" } }
{ "type": "delay", "ms": 1500 }
```

`close` sends WM_CLOSE, so apps can still prompt to save — it is not a kill.

### `desktop` — switch virtual desktop

```json
{ "type": "desktop", "desktop": 1, "label": "comms screen" }
```

Everything after it lands on that desktop. See *Virtual desktops* below; most
setups do not need this step, because any step can carry `desktop` itself.

---

## Matching windows

```json
"match": {
  "process": "chrome.exe",
  "title": "Gmail",
  "titleNot": "Incognito",
  "class": "Chrome_WidgetWin_1",
  "exe": "Program Files\\Google"
}
```

`title`, `titleNot` and `exe` are case-insensitive substrings; wrap a value in
slashes for a regex (`"/^Inbox/i"`). Prefer matching on `process` alone —
window titles change constantly as you work.

---

## Placement

`place` accepts a preset name, an object, or a grid cell. All coordinates are
physical pixels within the monitor's **work area** (the screen minus taskbar).

**Presets**

```
full / maximized
left-half        right-half       top-half       bottom-half
left-third       center-third     right-third
left-two-thirds  right-two-thirds
left-quarter     right-quarter    left-three-quarters  right-three-quarters
top-left         top-right        bottom-left    bottom-right
center           center-large     center-small
```

**With a monitor or a gap**

```json
"place": { "preset": "left-half", "monitor": "LEN61F6", "gap": 8 }
```

`monitor` should be a **monitor key** (see *Monitors* below). A number still
works and means an index — `0` is primary, then left-to-right — but indices
move when you replug screens, so prefer the key.

A step that names a monitor which is not connected is an error: the run stops
rather than piling every window onto the primary.

**Fractions of the work area** (resolution independent — prefer this)

```json
"place": { "x": 0, "y": 0, "w": 0.62, "h": 1, "units": "fraction" }
```

**Absolute pixels**

```json
"place": { "x": 100, "y": 60, "w": 1200, "h": 800, "units": "px" }
```

Values are treated as fractions when all of `x/y/w/h` are between 0 and 1;
add `"units": "px"` if you genuinely want a 1×1 pixel window.

**Grid**

```json
"place": { "grid": "3x2", "cell": 0 }
"place": { "grid": "3x2", "cell": [0, 0, 2, 1] }
```

`cell` counts left-to-right, top-to-bottom, or is `[col, row, colSpan, rowSpan]`.

`"maximized"` uses the real Windows maximize (so it stays maximized when you
move it) rather than a full-size rectangle.

---

## Monitors

Each monitor gets a **key** from its PnP hardware id — vendor + product, e.g.
`CMN1621` (a Chi Mei laptop panel) or `LEN61F6` (a Lenovo T23i-20). The key
survives unplugging, replugging and reordering, unlike `\\.\DISPLAY1` and the
monitor index, which Windows reassigns by position. Two identical monitors get
their connector UID appended (`LEN61F6#UID4355`) so they stay distinct.

The app's **Displays** tab lists the keys of everything connected, and of
monitors Windows remembers but that are currently unplugged — so a docked
setup can be written while undocked.

### Requiring monitors

```json
"requires": {
  "monitors": ["CMN1621", "LEN61F6"],
  "monitorNames": { "CMN1621": "Laptop screen", "LEN61F6": "Desk monitor" },
  "monitorCount": 2,
  "monitorCountMode": "exact"
}
```

| field | meaning |
| --- | --- |
| `monitors` | these exact monitors must be connected |
| `monitorNames` | labels for the message shown when one is missing |
| `monitorCount` | how many monitors must be connected |
| `monitorCountMode` | `exact` (default) or `atLeast` |

Both checks are optional and combine. If any fails the setup will not run:
the Run button is disabled, double-clicking it does nothing but explain why,
and the desktop-shortcut and startup paths refuse with the same reason rather
than applying a partial layout.

A capture on more than one monitor writes `requires.monitors` automatically,
listing the monitors the captured windows actually sit on.

---

## Virtual desktops

Any step may name a virtual desktop, counted from zero:

```json
{ "type": "launch", "app": "code", "desktop": 1, "place": "left-half" }
```

The runner switches to that desktop before the step runs. That ordering is the
whole trick: a window opens on whichever desktop is active, so there is never
any need to move it afterwards — which matters because Windows refuses to let
one program move another program's window between desktops at all.

Desktops that do not exist yet are created. Steps are grouped by desktop when a
setup is captured, so a run switches once per desktop instead of ping-ponging.

There is also an explicit step, for switching without launching anything:

```json
{ "type": "desktop", "desktop": 2, "label": "reporting screen" }
```

A run ends by returning you to the desktop you started on. Override that on the
setup:

```json
{ "name": "Work", "finishOnDesktop": 0, "steps": [ ... ] }
```

| value | effect |
| --- | --- |
| omitted | go back to the desktop the run started on |
| a number | finish on that desktop |
| `"stay"` | stop wherever the last step left you |

### What this cannot do

Desktops are addressed **by index, not identity**. Windows regenerates a
desktop's id whenever one is created, and exposes no name for it, so there is
nothing stable to key on the way monitors key on their hardware id. A setup
that says `"desktop": 1` means "the second desktop", whatever is on it.

Already-open windows are never moved between desktops. `move` and `focus` steps
act on the desktop they find their target on.

Switching is driven by the shell's own hotkeys, so it takes roughly half a
second per desktop and you will see it happen.

---

## App names

These aliases resolve without a path:

```
chrome  edge  firefox  brave       code    idea      terminal  wt
cmd     powershell     explorer    notepad spotify   discord   slack
obsidian  postman      docker      teams   claude
```

Anything else is resolved in this order: full path → `PATH` → the `App Paths`
registry key → Start Menu shortcut → the Start menu app list (which is how
Store apps like Settings, Calculator or Terminal are found). So `"app":
"Settings"` or `"app": "Calculator"` works, as does a full
`"C:\\Tools\\thing.exe"`.

---

## Writing a good plan

- Put the window you want focused **last**, or set `"focus": true` on it.
- Give slow apps more `waitMs` (IntelliJ and Docker want 30000+).
- Use `after` to stagger launches so a dozen apps do not start at once.
- Prefer presets and fractions over pixels so the setup survives a resolution
  change.
- Keep `label` short and human — it is what shows in the app's step list.

## Worked example

```json
{
  "name": "Work",
  "description": "Backend project, API docs, mail",
  "steps": [
    {
      "type": "launch", "label": "API project", "app": "idea",
      "args": ["C:\\projects\\makla-backend"],
      "place": "left-two-thirds", "waitMs": 40000
    },
    {
      "type": "browser", "label": "Mail and tickets", "browser": "chrome",
      "tabs": ["https://mail.google.com", "https://jira.company.com/board"],
      "place": "right-third"
    },
    { "type": "run", "label": "Start containers", "command": "docker compose -f C:\\projects\\makla-backend\\compose.yml up -d", "hidden": true },
    { "type": "focus", "match": { "process": "idea64.exe" } }
  ]
}
```
