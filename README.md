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
- **Desktop companion.** An optional floating creature that shows what your sessions are doing.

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

Open Arkride directly in your browser. The NAS serves the React interface over HTTPS and sends live updates over a secure WebSocket. Node.js, Git and omp run in one container. No Electron, VNC, browser extension or database server is required.

**Upgrading from the streamed desktop?** Stop the old container and back up both shares first. Keep the same mounts, UID, GID and ports. The new web login and certificate replace the old desktop login and certificate. Settings and sessions stay under `/config/arkride`. If you use Open WebUI, re-enter its API key in Settings; the web service cannot decrypt Electron's saved key.

Enable Docker and copy this source tree, including `.dockerignore`, to a folder **outside** the data and project shares. Create a dedicated writable projects share (default `/mnt/user/projects`, UID 99, GID 100). Reserve a private folder for appdata (default `/mnt/user/appdata/arkride`): the container takes ownership of this directory, not its existing contents. Choose **one** installation method. Never run two containers against the same appdata.

### Unraid template (no Compose required)

1. Install the [Docker template](unraid/arkride.xml) from the repo:

   ```sh
   mkdir -p /boot/config/plugins/dockerMan/templates-user
   cp -n unraid/arkride.xml /boot/config/plugins/dockerMan/templates-user/my-arkride.xml
   ```

2. Go to **Docker → Add Container → Template → arkride** under user templates. Check the port and both paths, then click **Apply**. The bridge port is published on all host interfaces. Use Compose instead to bind to one private IP. Enable **Autostart** on the Docker tab if desired.
3. Once the logs show `Arkride HTTPS listening`, run `docker exec Arkride cat /config/arkride/owner-password` in the Unraid terminal. Keep this generated password private. Select **WebUI** from the container menu.

The GitHub Actions workflow publishes `ghcr.io/theo923/arkride:latest` when changes reach `main` and version tags when they are pushed. After a new image is published, use **Force Update** in Unraid to pull it.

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

   Once you see `Arkride HTTPS listening`, press Ctrl+C to leave the logs. Read the generated owner password:

   ```sh
   docker compose exec arkride cat /config/arkride/owner-password
   ```

To update, replace the source, preserve `.env` and run `docker compose up -d --build` again.

### Browser access and backups

Open `https://192.168.1.20:5843` with your IP and port. The initial certificate is self-signed. For a trusted certificate, supply a matching PEM chain and key as `/config/arkride/server.crt` and `server.key`, readable by the configured UID, then restart. With a reverse proxy, use a dedicated HTTPS hostname, forward to HTTPS port 5800, preserve the original Host including any port and enable WebSocket upgrades for `/arkride`.

Enter the owner password. A tab stays signed in for up to 12 hours or until the service restarts. To rotate the password, stop the container, remove only `arkride/owner-password` in the appdata share, then start it and read the new password.

To connect omp, run `docker exec -it Arkride arkride-login` (Compose: `docker compose exec arkride arkride-login`). Use an API key or device sign-in; localhost callbacks in your browser won't reach the container. Select **Check again**. Choose an existing folder under `/projects` by name or relative path, such as `team/site`.

Close the tab to leave work running. Each browser has its own view of the same projects, sessions and provider accounts. The Chrome/Edge extension and Orbit still require Arkride desktop.

**Keep it on a trusted LAN or VPN.** Anyone with access can run commands and change mounted files. Never forward the port publicly or mount the Docker socket. Only mount projects you trust. The server and agents run as the configured non-root UID. Treat appdata as sensitive: it contains both the encrypted Open WebUI key and its encryption key.

For backups, stop the container in Unraid or with `docker compose stop`, back up both shares, then start it again. `/config` holds the login, settings, isolated copies, omp credentials and history.

## Documentation

- [Guide](docs/guide.md): workers, isolated sessions, browser extension, privacy
- [Contributing](CONTRIBUTING.md): setup, scripts and layout
- [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Status

Early release (0.1.0): expect changes. macOS builds are not notarized.

## License

[MIT](LICENSE)
