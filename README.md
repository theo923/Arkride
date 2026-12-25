<div align="center">

<img src="build/icon.png" alt="Arkride icon" width="256">

# Arkride

**Run many coding tasks at once without losing track.** A desktop control room built on [omp](https://omp.sh/).

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Platform: Windows | macOS](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-47848f?logo=electron&logoColor=white)

[Quick start](#quick-start) · [Docker on Unraid](#docker-on-unraid) · [Guide](docs/guide.md) · [Contributing](CONTRIBUTING.md)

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

## Docker on Unraid

Run one container on the NAS and use Arkride from a browser. It streams one shared desktop over HTTPS. The React interface, Electron backend, Git and omp run together. Arkride uses `arkride.json` and omp keeps its own databases and transcripts, so there is no database server to install.

Enable Docker and copy this source tree, including `.dockerignore`, to a folder **outside** the data and project shares. Create a dedicated writable projects share (default `/mnt/user/projects`, UID 99, GID 100). Reserve a private folder for appdata (default `/mnt/user/appdata/arkride`): the container takes ownership of its contents. Choose **one** installation method. Never run two containers against the same appdata.

### Unraid template (no Compose required)

1. From the source folder in the Unraid terminal, build the image and install the [Docker template](unraid/arkride.xml):

   ```sh
   docker build -t localhost/arkride:local .
   mkdir -p /boot/config/plugins/dockerMan/templates-user
   cp -n unraid/arkride.xml /boot/config/plugins/dockerMan/templates-user/my-arkride.xml
   ```

2. Go to **Docker → Add Container → Template → arkride** under user templates. Check the port and both paths, then click **Apply**. The bridge port is published on all host interfaces. Use Compose instead to bind to one private IP. Enable **Autostart** on the Docker tab if desired.
3. Once the logs show `all services started`, run `docker exec -it arkride webauth-user add owner` in the Unraid terminal. Set a unique password, then select **WebUI** from the container menu.

Use `docker exec -it arkride webauth-user update owner` to change the password. To update the local image, rebuild it from the updated source, then **Edit → Apply** in Unraid to recreate the container. Do not use **Force Update**: there is no registry image to pull.

### Docker Compose

1. Install Docker Compose v2 (for example, via Unraid's Compose Manager plugin). In the source folder create `.env`, replacing the example IP with your NAS's private IP:

   ```dotenv
   ARKRIDE_IP=192.168.1.20
   ARKRIDE_PORT=5843
   ARKRIDE_CONFIG=/mnt/user/appdata/arkride
   ARKRIDE_PROJECTS=/mnt/user/projects
   ```

   Set `ARKRIDE_UID` and `ARKRIDE_GID` if your share uses different IDs.

2. In the Unraid terminal, from that source folder:

   ```sh
   docker compose up -d --build
   docker compose logs -f arkride
   ```

   Once you see `all services started`, press Ctrl+C to leave the logs. Create the web login once and enter a unique password at the prompt:

   ```sh
   docker compose exec arkride webauth-user add owner
   ```

To change the password use `docker compose exec arkride webauth-user update owner`. To update, replace the source, preserve `.env` and run `docker compose up -d --build` again.

### Browser access and backups

Open `https://192.168.1.20:5843` with your IP and port. The first certificate is self-signed; [certificate options](https://github.com/jlesage/docker-baseimage-gui#certificates). Log in as `owner`. Select **Sign in** to connect omp separately. Use a provider with an API key or device sign-in; callbacks to localhost in your browser won't reach the container. Open projects under `/projects`.

Close the browser tab to leave work running. The desktop, files and credentials are shared by every connected browser. The Chrome/Edge extension and Orbit on another computer cannot pair with this container.

**Keep it on a trusted LAN or VPN.** Anyone with access can run commands and change mounted files. Never forward the port publicly or mount the Docker socket. Only mount projects you trust. The container runs Electron as a non-root user with Chromium's OS sandbox disabled, without privileged Docker access. Treat appdata as sensitive: there is no desktop keyring.

For backups, stop the container in Unraid or with `docker compose stop`, back up both shares, then start it again. `/config` holds the login, settings, isolated copies, omp credentials and history.

## Documentation

- [Guide](docs/guide.md): workers, isolated sessions, browser extension, privacy
- [Contributing](CONTRIBUTING.md): setup, scripts and layout
- [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Status

Early release (0.1.0): expect changes. macOS builds are not notarized.

## License

[MIT](LICENSE)
