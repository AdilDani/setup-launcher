# Demo recording

Records the GIF on the front page without your own desktop in it. Setup
Launcher runs `shopdash-demo.json`: VS Code and IntelliJ IDEA open on a
made-up app (ShopDash), its PowerShell backend and frontend start in two
terminals, Edge opens the app, Gmail and Slack, Spotify starts, and every
window is tiled on the screen. The first run downloads about 1.5 GB of apps.

**Windows Pro or Enterprise:** turn on Windows Sandbox, then double-click
`run-demo.cmd`. Maximize the sandbox when asked. The GIF is copied to
`docs/demo.gif`.

**Windows Home** (no Sandbox): create a new local account with nothing in
it, sign in to it, and run this in PowerShell:

    irm https://raw.githubusercontent.com/AdilDani/setup-launcher/main/demo/record-here.ps1 | iex

The recording goes to `C:\demo-out\demo.gif`. Copy it to `docs/demo.gif` from
your own account, then delete the demo account.
