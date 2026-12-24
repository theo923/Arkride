# Contributing

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Windows or macOS, Node.js 24, npm and [omp](https://omp.sh/docs/install).

```sh
npm ci
npm start
```

Set `ARKRIDE_DATA` to a temporary folder while you work, so that your saved sessions are not touched.

```sh
# macOS
ARKRIDE_DATA=$(mktemp -d) npm start
```

```powershell
# Windows
$env:ARKRIDE_DATA = "$env:TEMP\arkride-dev"; npm start
```

## Scripts

| Command               | What it does                                                            |
| --------------------- | ----------------------------------------------------------------------- |
| `npm run verify`      | Format check, lint, type check and tests. Run it before a pull request. |
| `npm run format`      | Format with Prettier                                                    |
| `npm run lint`        | Lint with oxlint                                                        |
| `npm run check`       | Type check                                                              |
| `npm test`            | Tests                                                                   |
| `npm run build`       | Build into `dist/`                                                      |
| `npm run dist`        | Installers for your own machine, which a running Arkride can update to  |
| `npm run dist:public` | Installers to give away, without your local folders                     |

## Layout

| Folder          | Contents                                                               |
| --------------- | ---------------------------------------------------------------------- |
| `src/main`      | Electron main process: omp sessions, workers, accounts, browser bridge |
| `src/renderer`  | React interface                                                        |
| `src/shared`    | Types, commands and limits used on both sides                          |
| `src/extension` | Chrome and Edge side panel                                             |
| `test`          | Tests                                                                  |
| `scripts`       | Build stamp and packaging                                              |

## Issues

- Search the existing issues first.
- Report one problem per issue, and use the forms.
- A good bug report says what happened, what you expected and the steps to reproduce it, with your Arkride version, operating system and omp version.
- Report security problems as described in [SECURITY.md](SECURITY.md), not in an issue.
- Do not paste secrets or session transcripts.
- The `bug` label means something does not work as described. The `enhancement` label means a change or addition.
- A maintainer may close an issue that cannot be reproduced, after asking for details.

## Names

One sentence names a change everywhere: the commit, the pull request title and the branch.

- Commits and pull request titles: a short sentence saying what changes. Start with a verb such as Add, Fix or Remove, use sentence case, no prefix such as `feat:` and no period at the end. Keep it within 72 characters. Example: `Keep the composer text when switching sessions`.
- Branches: the same words in lowercase joined by hyphens, shortened if long. Put the issue number first when there is one. Example: `123-keep-composer-text`.
- Releases: the commit is `Release 0.2.0`, the branch `release-0.2.0` and the tag `v0.2.0`.
- Dependabot names its own branches and commits; leave them.

## Pull requests

- Fork the repository and branch from `main`, naming the branch as above.
- Link the issue, such as `Closes #123`.
- A maintainer sets the label that sorts your change in the release notes.
- Keep them small: one fix or one feature. Discuss a large change in an issue first.
- Add tests for behavior you change. Tests use temporary folders and invented data, and wait for events, not for time.
- Say why in the description, how you tested it, and add screenshots for interface changes.
- AI-assisted work is welcome. You are responsible for it and must review it first. Agents follow [AGENTS.md](AGENTS.md).
- By contributing, you agree that your work is released under the [MIT License](LICENSE).

## Review

A maintainer reviews every pull request. CI must pass. Expect questions about scope, failure cases and tests; answer them or push a change.

## If you committed a secret

1. **Revoke or rotate it first.** A pushed secret must be treated as public, even if you remove it right away.
2. Then remove it from your branch and its history.
3. Tell a maintainer privately, as described in [SECURITY.md](SECURITY.md). Do not post it in an issue or pull request.

## Releasing

For maintainers.

1. Run `npm version <x> --no-git-tag-version` and merge the change to `main`.
2. Tag that commit `v<version>`, matching `package.json`, and push the tag.
3. The release workflow checks the tag, runs `npm run verify`, builds the Windows and macOS installers and creates a draft release with them, `SHA256SUMS` and generated notes.
4. Test the installers, then publish the draft.

The release notes are the changelog, so there is no CHANGELOG file. With the first release, update the statements in the README that no downloads are published.
