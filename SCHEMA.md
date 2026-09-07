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
