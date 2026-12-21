# Setup Launcher

Open your whole workday in one click: your IDE on the right project, your work apps and tools, and the browser you want with the tabs you need (Gmail, Outlook, Slack, Jira, Teams, your dashboards…), each window in its place on the right screen. Commands such as `docker compose up` can run too. Run it from the app, a shortcut, a hotkey, or when Windows starts.

![A setup's steps: VS Code on the left, the browser on the right, a terminal and mail on the laptop screen](docs/screenshot-steps.png)

## Download

**[Setup Launcher for Windows](https://github.com/AdilDani/setup-launcher/releases/latest)**: get the `.exe` from the latest release and run it. Windows may warn because the app isn't signed: click **More info → Run anyway**.

## What it does

- **Starts your IDEs on the right folder:** VS Code, JetBrains IDEs, Visual Studio.
- **Opens work apps and tools:** Outlook, Slack, Teams, Windows Terminal, Docker Desktop, Postman…
- **Opens a specific browser** (Chrome, Edge, Firefox, Brave) **with your tabs:** Gmail, Jira, GitHub, your local dev server.
- **Places every window:** halves, thirds or a grid, on any monitor. Monitors are recognised by their hardware, so it doesn't matter which port they're in.
- **Runs commands:** start containers, a dev server, a VPN.
- **Capture layout:** arrange your windows by hand, then save them as a setup.
- **New from prompt:** describe a setup in words, paste the request into any AI assistant, then paste its answer back.

![Capturing the open windows into a new setup](docs/screenshot-capture.png)

## Where it's heading

Setup Launcher is Windows-only for now. Next up: support for more apps and browsers, and more step types and options. macOS and Linux may follow.

## Feedback

Found a bug or want something added? [Open an issue](https://github.com/AdilDani/setup-launcher/issues/new/choose).

## Build from source

```
npm install
npm start              # run from source
npm run rebuild-app    # build and install it
```

More detail is in [docs/guide.md](docs/guide.md), and the setup file format is in [SCHEMA.md](SCHEMA.md).
