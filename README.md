# Setup Launcher

Open your whole desktop in one click. A setup is a list of apps, browser tabs and windows, each with its place on the screen. Run it, and everything opens where it belongs.

![A setup's steps: VS Code on the left, the browser on the right, a terminal and mail on the laptop screen](docs/screenshot-steps.png)

## Download

**[Setup Launcher for Windows](https://github.com/AdilDani/setup-launcher/releases/latest)**: get the `.exe` from the latest release and run it. Windows may warn because the app isn't signed: click **More info → Run anyway**.

## What it does

- **Capture layout:** arrange your windows by hand, then save them as a setup.
- **New from prompt:** describe a setup in words. The app copies a request you paste into any AI assistant, then you paste its answer back.
- Places windows on halves, thirds or a grid, on any monitor. It recognises your monitors by their hardware, so it doesn't matter which port they're plugged into.
- Opens browser windows with the tabs you choose, and can run commands.
- Runs from the app, a desktop shortcut, a hotkey, or when Windows starts.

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
