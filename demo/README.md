# Demo recording

`run-demo.cmd` records the GIF on the front page inside Windows Sandbox, so
your own desktop never appears in it. It needs Windows Pro or Enterprise with
Windows Sandbox turned on ("Turn Windows features on or off").

What happens: the sandbox installs the latest Setup Launcher release, VS Code,
IntelliJ IDEA Community, Spotify and a small made-up app, ShopDash (a
PowerShell backend and frontend). It asks you to maximize the window, then
records Setup Launcher running `shopdash-demo.json`: both IDEs open on the
project, the two servers start in terminals, Edge opens the app, Gmail and
Slack, Spotify starts, and every window is tiled on the screen.

The result is copied to `docs/demo.gif`; the video is in `demo/out/`.
Downloads are cached in `demo/cache/` (about 1.5 GB) for the next run.
