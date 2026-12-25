<div align="center">

<img src="build/icon.png" alt="Arkride icon" width="256">

# Arkride

**Run many coding tasks at once without losing track.** A desktop control room built on [omp](https://omp.sh/).

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Platform: Windows | macOS](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-47848f?logo=electron&logoColor=white)

[Quick start](#quick-start) · [Guide](docs/guide.md) · [Contributing](CONTRIBUTING.md)

![Arkride showing the orchestrator on the left and a running worker on the right, with demo data](docs/screenshot.png)

</div>

## Multitasking

- **Work in parallel.** Run sessions across projects, in isolated copies when they share files.
- **Know what needs you.** See which sessions are working, waiting or unread, and get notified.
- **Merge with confidence.** Review each diff, or finalize many sessions together.
- **Drop nothing.** Unfinished tasks, saved to-dos and suggested next steps stay in view.
- **Pick up fast.** Recent work summaries and progress estimates show where things stand.

## Also included

- **Orchestrator and workers.** Talk to one agent; watch, steer or stop each worker.
- **Any model, per role.** Mix providers and thinking levels.
- **Usage aware.** Preferred accounts, fallback models and automatic resume.
- **Your browser.** A Chrome and Edge side panel that can work with your tabs.

## Quick start

You need Windows or macOS, Node.js 24, and Git 2.38+ for isolated sessions.

Install [omp](https://omp.sh/docs/install) and sign in:

```sh
# macOS
curl -fsSL https://omp.sh/install | sh

# Windows (PowerShell)
irm https://omp.sh/install.ps1 | iex

omp login
```

Then run Arkride from source:

```sh
npm ci
npm start
```

Installers for Windows and macOS are on the [releases page](https://github.com/theo923/Arkride/releases). `npm run dist` builds your own into `release/`; use `npm run dist:public` for ones to share.

## Documentation

- [Guide](docs/guide.md): workers, isolated sessions, browser extension, privacy
- [Contributing](CONTRIBUTING.md): setup, scripts and layout
- [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Status

Early release (0.1.0): expect changes. macOS builds are not notarized.

## License

[MIT](LICENSE)
