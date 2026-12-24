# Arkride

A desktop control room for a coding orchestrator and its workers: you talk to one agent, it hands project edits to others, and you watch and steer all of them in one window. Arkride runs on top of [omp](https://omp.sh/).

![Arkride showing the orchestrator on the left and a running worker on the right, with demo data](docs/screenshot.png)

_The real interface with invented demo data._

## What sets Arkride apart

Compared with ChatGPT (Codex) and Google's Gemini IDE (Antigravity). All three run subagents in parallel, let you watch them and offer isolated worktrees or copies. These are the differences, based on the pages listed under [Comparison](#comparison):

- **Any vendor, chosen per role.** Pick a model and thinking level for the orchestrator and a set of models for the workers, across any providers omp is signed in to. Antigravity offers Gemini and Claude models, and Codex needs custom provider configuration for others. You can also move a single worker to another model, including a stopped one. Each provider’s newest models appear first. Dates come from the [Models.dev](https://models.dev/) snapshot bundled with Arkride, not a live lookup. Prices are omp’s base input and output rates in USD per million tokens. Hover over a price for the per-token rates.
- **Running out of usage is handled.** Set a preferred account per provider, switch accounts off, and name fallback models. When the orchestrator is refused for usage, no model has any left and the reset time is known, Arkride waits and resumes its work by itself. Neither Codex nor Antigravity documents this.
- **Delegation has a ceiling.** The orchestrator can start at most five new workers per message from you, reviewers included. You also choose how many may be at work at the same time: Auto (the orchestrator uses 1 to 3) or 1 to 5, and 1 by default. You can turn workers off for a session and have one agent do everything.
- **Long tasks check in.** By default, each time a worker's task uses another 300,000 tokens, it is asked to finish the smallest version that passes its acceptance check or to report why it needs more. The message is visible in its pane, and it stops nothing. omp's own per-subagent request budget still applies underneath.
- **The orchestrator is kept off direct edits by default, with any model.** Its direct edit tools (`edit`, `ast_edit`) and code evaluation (`eval`) are removed. File writing and the shell remain, so keeping project changes in workers beyond that relies on its instructions. Antigravity's Orchestrator mode also separates planning from editing, on paid plans and its own model list.

## Also in Arkride

- **See the plan and the work side by side.** Show the orchestrator, the workers or both. Each worker has its own transcript, tool calls, diffs, token and cost figures, Stop button and message box.
- **Long prompts report progress.** Set an interval in **Settings → omp** (off by default) and, while a prompt runs, the orchestrator is asked at that interval what is verified done, what it is working on or blocked by, and what comes next. Reports are kept with the session until `/clear`. Each is an extra call to the orchestrator's model, asked as a side question that neither interrupts the work nor enters its context. None is asked while Arkride waits for usage or for your answer, and your own `/btw` goes first.
- **Progress bars show estimates.** The orchestrator uses its latest report or checklist. Workers use their own checklists or estimates sent with tool calls. Estimates can drop as the scope grows. When a prompt finishes successfully, **All reports** shows **Completed** and the finish time alongside the start time. Each report keeps its original estimate. Turn off **Show progress bars** in **Settings → omp** to hide the bars.
- **Your own browser, next to the workspace.** A Chrome or Edge side panel shows Arkride and lets the orchestrator read and operate your open tabs, with the logins you already have. Attach a tab to a message to say which page you mean.

Arkride also keeps working in the tray when you close the window and notifies you when an agent needs you (Settings can turn notifications off). Settings include editors for omp's MCP servers and advisors, and you can add an Open WebUI model as a side assistant.

## How it works

[omp](https://github.com/can1357/oh-my-pi) (oh-my-pi) is an open source (MIT) coding agent by can1357 and Stencil Labs. It is the engine here: model providers and sign-in, tools, subagents, sessions, approvals, compaction, MCP, skills and advisors all come from omp. Arkride starts omp, talks to it over its RPC mode, and adds the interface, the orchestrator instructions, the worker limits and check-ins, account and fallback controls, quota waiting and the browser side panel.

```mermaid
flowchart LR
  you([You]) <--> orch[Orchestrator]
  orch -->|briefs| w1[Worker]
  orch -->|briefs| w2[Worker]
  you -.->|steer or stop| w1
  w1 -->|report| orch
  w2 -->|report| orch
  orch --> checks[Review diffs, run checks]
  checks --> you
```

The orchestrator states the goal, designs the change and briefs one worker by default, more when the parts are independent and your worker limit allows. When they report back, it is instructed to compare the diffs with the goal and run the static check and the relevant tests. These are instructions to a model, so treat its report as you would any agent's.

It is also instructed to end its reply with up to three next steps. The latest ones appear on the project page and under the finished session; choosing one fills the message box and sends nothing.

**Draft to-dos** stay beside the conversation as you scroll, or above the message box in a narrow pane. They include unfinished tasks from the orchestrator’s checklist, even after an interruption, and blockers or missing checks reported in a reply. To write your own, click the pin on a reply. Select text first to start with that excerpt.

**Save as to-do** keeps an item for later without a warning when you finalize. **Do now** sends that task to the orchestrator immediately, leaving your message box untouched. The task stays pending until resolved, dismissed or saved for later. **Resume all** puts pending tasks in the message box without sending. The item menu lets you do that for one task, return to its message, mark it resolved or dismiss it.

A session is named after its first message. The orchestrator is instructed to rename it only when the topic has moved on or that message does not name it, and `/clear` starts a new name.

When a run got something done, it is also instructed to sum that up in a sentence or two. The project page lists the latest three sessions under **Recent work**, with those summaries.

![A project page with a message box, three suggested next steps and three recent sessions with summaries, with demo data](docs/screenshot-project.png)

## Projects

The arrow beside a project in the sidebar folds or expands its sessions. A folded project still shows that one of them needs you, is working or is unread.

Point at a project and click **⋯** to open its folder, archive it or remove it.

**Archive** takes a project and its sessions out of the sidebar and stops any that are working. Sessions and isolated copies are kept. Add the same folder again to bring them back. Adding a folder with the same name somewhere else asks whether to restore the archived project there, for a folder you have moved. **Remove** deletes them from Arkride instead.

## Isolated sessions

A new session can work in its own copy of the project instead of the project folder. Several sessions can then change the same file without touching each other or your files. Before you start a session, click the **Isolated copy** branch icon in the message box. Orange means the session uses a copy; a grey outline means it edits the project directly. Its limits are listed under **Settings → omp** when isolated copies are the default. This choice applies only to that session and cannot be changed afterwards. Set the default under **Settings → omp** or during first-run setup.

![The Finalize changes dialog listing four changed files, one diff open, with demo data](docs/screenshot-finalize.png)

- **Finalize.** The merge icon at the top of the orchestrator is **Finalize changes**; it also takes the place of an isolated session's branch icon in the sidebar while its copy has changes. While the orchestrator or a worker is at work, a ring turns round the icon and it cannot be clicked. Its review shows which files the session changed, with a diff of each, and which other isolated sessions changed the same files. **Finalize** merges the changes into the project folder with a 3-way merge, then deletes the session's copy. Until then the project folder is untouched. A git repository that was made inside the copy must lose its `.git` folder or be moved out first, or its files would be lost.
- **Unfinished work.** If tasks are pending, the submit button shows their count. Clicking it opens a second dialog listing them by session. Go back, review a session or confirm to continue. This applies to Finalize and both ways of finalizing all. Saved to-dos are excluded. New or changed work needs fresh acknowledgement, including after conflict resolution. Finalizing and `/clear` do not resolve open items.
- **Finalize all.** The merge icon next to a project opens a list of its isolated sessions that are not working, and two ways to finalize them:
  - **One by one:** oldest first, so each merges with what the ones before it brought in. A session's own agent steps in only on a conflict. One that fails keeps its copy and does not stop the rest.
  - **With an orchestrator:** a new session reads all the changes, combines them in its own copy, checks the result, then finalizes it. Its orchestrator runs on the **Merge model** from Settings, or the one new sessions start with; the dialog names it. Sessions with no changes are left out. Only the sessions whose work it confirmed lose their copies; the others keep theirs. Until then the listed sessions cannot be finalized on their own; remove the merge session to release them. Finalizing the merge session by hand applies its copy and keeps every listed session's copy.
- **During a merge or finalization**, the affected sessions appear in grey at the bottom of their project's list. You can still read them. Sending pauses only while Arkride merges files. A merged session stays there, grey, until new work starts in it; then it goes back to the top.
- **Merge groups.** The sessions an orchestrator merges are listed under its merge session, during the merge and after it. Click the open merge session to fold or expand them, or point at it and click the chevron that replaces its status mark. A session you send a new message after the merge leaves the group. The orchestrator renames the merge session after what the combined changes do.
- **After finalizing.** Once the result is saved, Arkride cleans up the old copy in the background, including ignored files such as installed dependencies. Your next message gives the session a fresh copy at the same path after cleanup. If something is using the old copy, Arkride retries cleanup later.
- **Update.** When the project folder has moved on, **Update from project** merges its present state into the session's copy. Project settings saved later in Arkride (MCP servers, advisor) reach a copy only this way.
- **Conflicts.** Git does the merging, which costs no model tokens. Only when both sides changed something it cannot merge is that session's agent asked to resolve it, in the copy. After **Finalize**, finalizing then goes on by itself; after **Update from project**, you can review the result first. If the agent fails, or you step in, the copy is kept and the project stays untouched.

The project does not have to be a git repository, but git 2.38 or later must be installed.

What it does not do:

- Workers within one session share that session's copy.
- Files git ignores, such as dependencies, build output and `.env`, are not copied, and submodule contents are not checked out.
- It separates files, not processes or ports, and it is not a security sandbox: agents run with your permissions and can reach the original folder.

Removing a session or its project deletes the copy, including changes you have not finalized.

## Comparison

Checked on 2026-12-24 against the pages linked below. These products change quickly. "Not documented" means the pages consulted do not say.

| Capability                                  | Arkride                                        | ChatGPT (Codex)                  | Gemini (Antigravity)                      | Claude Code                               | Grok Build (formerly Cursor)            | OpenCode                                          | omp in a terminal                                  |
| ------------------------------------------- | ---------------------------------------------- | -------------------------------- | ----------------------------------------- | ----------------------------------------- | --------------------------------------- | ------------------------------------------------- | -------------------------------------------------- |
| Main agent kept off direct edits            | Yes, by default (file writes and shell remain) | Not documented                   | Yes (Orchestrator mode, paid plans)       | Partial (`--agent` with restricted tools) | Not documented                          | Partial (custom primary agent with `edit` denied) | Yes, opt-in (`/vibe`)                              |
| Cap on new workers per message from you     | Yes (five; 1 at a time by default)             | Partial (concurrency limit)      | Not documented                            | Partial (concurrency limit)               | Not documented                          | Not documented                                    | Partial (concurrency limit)                        |
| Check-in or limit for a long-running worker | Yes (every 300K tokens, keeps running)         | Partial (token budget for goals) | Not documented                            | Partial (`maxTurns` limit)                | Not documented                          | Partial (`steps` limit)                           | Yes (request count, force-stops at 1.5x)           |
| Waits for a usage reset, then resumes       | Yes (orchestrator)                             | Not documented                   | Not documented                            | Yes (claude.ai subscriptions)             | Not documented                          | Not documented                                    | Partial (opt-in setting)                           |
| Preferred account and fallback models       | Yes (set in the GUI)                           | Not documented                   | Partial (executor fallback, paid overage) | Partial (fallback models for overload)    | Not documented                          | Not documented                                    | Yes (config file)                                  |
| Desktop GUI                                 | Yes                                            | Yes (ChatGPT desktop app)        | Yes                                       | Yes                                       | Yes                                     | Yes                                               | Partial (terminal UI; richer in the Tern terminal) |
| Parallel subagents                          | Yes (via omp)                                  | Yes                              | Yes                                       | Yes                                       | Yes                                     | Yes                                               | Yes                                                |
| Watch and message one running subagent      | Yes                                            | Yes (switch threads)             | Yes                                       | Partial (agent teams, experimental)       | Yes (terminal UI)                       | Partial (child sessions)                          | Yes (Agent Hub)                                    |
| Choose a model per subagent                 | Yes                                            | Yes (custom agents)              | Partial (model tier)                      | Yes (Claude models)                       | Yes                                     | Yes                                               | Yes                                                |
| Models from several vendors in one session  | Yes                                            | Partial (custom providers)       | Partial (Gemini and Claude)               | Partial (Claude models; LLM gateways)     | Yes                                     | Yes                                               | Yes                                                |
| Use your own signed-in browser              | Yes (Chrome, Edge)                             | Yes (browser extension)          | Partial (local Chrome via DevTools)       | Yes (Chrome extension)                    | Partial (built-in browser keeps logins) | Yes (Browse)                                      | Yes                                                |
| Git worktrees managed for you               | Yes (per session, opt-in)                      | Yes                              | Yes                                       | Yes                                       | Yes                                     | Yes                                               | Yes                                                |
| Linux                                       | No                                             | Yes                              | Yes                                       | Yes (desktop in beta)                     | Yes                                     | Yes                                               | Yes                                                |
| Cloud or phone use                          | No                                             | Partial (web)                    | Yes                                       | Yes                                       | Yes                                     | Yes (phone)                                       | Partial (join from a web browser)                  |
| Prebuilt installers                         | No (build from source)                         | Yes                              | Yes                                       | Yes                                       | Yes                                     | Yes                                               | Yes                                                |

Sources:

- omp: [README](https://github.com/can1357/oh-my-pi), [vibe mode](https://omp.sh/docs/vibe), [task tool](https://github.com/can1357/oh-my-pi/blob/main/docs/tools/task.md), [retry policy](https://github.com/can1357/oh-my-pi/blob/main/docs/non-compaction-retry-policy.md), [account policies](https://github.com/can1357/oh-my-pi/blob/main/docs/auth-broker-gateway.md), [subagents](https://omp.sh/docs/subagents), [web and browser](https://omp.sh/docs/web), [collab](https://omp.sh/docs/collab), [Tern](https://omp.sh/docs/tern), [providers](https://omp.sh/docs/providers), [install](https://omp.sh/docs/install)
- Claude Code: [desktop](https://code.claude.com/docs/en/desktop.md), [subagents](https://code.claude.com/docs/en/sub-agents.md), [environment variables](https://code.claude.com/docs/en/env-vars.md), [usage limit waiting](https://code.claude.com/docs/en/interactive-mode.md#wait-for-a-usage-limit-to-reset), [fallback models](https://code.claude.com/docs/en/settings-reference.md), [agent teams](https://code.claude.com/docs/en/agent-teams.md), [models](https://code.claude.com/docs/en/model-config.md), [Chrome](https://code.claude.com/docs/en/chrome.md), [platforms](https://code.claude.com/docs/en/platforms.md)
- Antigravity: [features](https://antigravity.google/docs/features), [subagents](https://antigravity.google/docs/subagents), [models](https://antigravity.google/docs/models), [plans](https://antigravity.google/docs/plans)
- Codex: [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents), [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference.md), [desktop app](https://learn.chatgpt.com/docs/app.md), [Windows app](https://learn.chatgpt.com/docs/windows/windows-app), [browser extension](https://learn.chatgpt.com/docs/chrome-extension), [advanced configuration](https://learn.chatgpt.com/docs/config-file/config-advanced.md)
- Grok Build: [rename announcement](https://grok.com/news/cursor-is-now-grok-build), [downloads](https://grok.com/product/download), [Agents Window](https://docs.grok.com/build/agents-window/agent/agents-window), [subagents](https://docs.grok.com/build/agents-window/subagents), [browser](https://docs.grok.com/build/agents-window/agent/tools/browser)
- OpenCode: [desktop](https://opencode.ai/desktop.md), [agents](https://opencode.ai/docs/agents.md), [tools and worktrees](https://opencode.ai/docs/tools.md), [providers](https://opencode.ai/docs/providers.md), [Browse](https://opencode.ai/product/browse.md), [index](https://opencode.ai/llms.txt)

### When another tool fits better

- You work on Linux, or want a signed installer today.
- You want agents to run in the cloud, or to start work from a phone: Antigravity, Claude Code, Grok Build or OpenCode document this.
- You already pay for ChatGPT or Google AI and one vendor's models are enough: Codex and Antigravity work out of the box.
- You prefer a terminal or SSH: plain omp has the same engine with less on top.
- One agent is enough for your work. Delegation adds model calls, and so tokens.

## Quick start

### Requirements

- Windows or macOS.
- Node.js 24 (the version CI uses) and npm.
- [omp](https://omp.sh/docs/install) with at least one model provider signed in. Arkride detects a missing install or sign-in on start and offers to open a terminal for it.
- Git 2.38 or later, only for [isolated sessions](#isolated-sessions).

Install omp yourself if you like. On Windows, in PowerShell:

```powershell
irm https://omp.sh/install.ps1 | iex
```

On macOS:

```sh
curl -fsSL https://omp.sh/install | sh
```

Then run `omp login`.

### Run from source

From the folder with the source:

```sh
npm ci
npm start
```

`npm start` builds the app and opens it. Add a project folder, pick the models and send a task.

### Build installers

There are no published downloads. Build for the platform you are on:

```sh
npm run dist
```

Those installers remember your source folder, so that the app can update itself from it. To give installers to someone else, run `npm run dist:public` instead: they carry no local folders and offer no in-app update.

The files land in `release/`:

- Windows: `Arkride-Setup-0.1.0.exe` and `Arkride-Portable-0.1.0.exe`
- macOS: `Arkride-0.1.0-arm64.dmg`, `Arkride-0.1.0-x64.dmg` and matching `.zip` files

## Browser extension

The extension needs Chrome or Edge 120 or later on the same computer as Arkride.

1. Run `npm run build` (already done if you ran `npm start`). The extension is written to `dist/extension`.
2. Open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist/extension`.
3. In Arkride, open **Settings → omp** and generate a pairing code.
4. Click the Arkride toolbar icon to open the side panel and paste the code. A code works once and expires after two minutes.

A paired panel has full access to your Arkride workspace. **Page control is off by default.** Turn it on with the **Page control** switch at the top of the panel to let the orchestrator see and operate your open tabs; the choice is remembered. Pages the agent reads can contain hostile instructions, so turn it off when you do not need it.

To point the orchestrator at a page, click the tab button in the message box, which attaches the tab you are looking at, or pick any open tab from the **+** menu. The message then carries each attached tab's id, title and address. The agent can open it only while **Page control** is on; the message box offers to turn it on. Workers cannot use tabs, so their message boxes do not offer them.

The agent can read pages, click, type, press keys, scroll, pick from dropdowns, answer a page's dialogs and take screenshots, and it can open, show, reload, go back in and close tabs. It cannot upload files or run scripts in a page, and it reaches the content of an embedded frame only by position, from a screenshot.

When the desktop app updates itself, open panels load the new version from `dist/extension` and reconnect without a new code. Turn this off with **Update the browser extension with Arkride** in **Settings → omp**. If an update changes the extension's manifest or service worker, the panel asks you to restart the extension, with one button.

Access lasts until you choose **Stop access** or Arkride closes. An update carries it over: Arkride saves the port and hashes of the panels' tokens, and the new version accepts them if it starts within ten minutes. Never share a code. The extension asks for the `debugger`, `tabs`, `scripting`, `storage` and `sidePanel` permissions and access to all URLs.

## Privacy and security

What the Arkride code does:

- **Local listener.** The only server is the browser bridge. It starts when you pair, listens on `127.0.0.1` on a random port, accepts only the extension's origin, and requires a random token.
- **Network.** Arkride's own request code contacts one kind of remote server: the Open WebUI address you configure, if you do. Redirects are refused. Links you click open in your default browser. The app window's content security policy blocks network requests from the page.
- **Credentials.** Model provider credentials stay with omp. Arkride asks omp which accounts exist in order to show and select them. An Open WebUI API key is encrypted with Electron's `safeStorage`.
- **Isolation.** The window runs sandboxed with context isolation.

omp sends your prompts and the code it reads to the model providers you choose, and agents run commands on your machine with your permissions, subject to the approval mode you select for the session. See omp's [What leaves your machine](https://omp.sh/docs/privacy) page. Arkride has not had an independent security review.

## Development

| Command                   | What it does                                                            |
| ------------------------- | ----------------------------------------------------------------------- |
| `npm start`               | Build and run                                                           |
| `npm run build`           | Install missing packages, then build the app and extension into `dist/` |
| `npm run build:extension` | Build the extension only                                                |
| `npm run check`           | Type check                                                              |
| `npm test`                | Run the tests with Node's test runner                                   |
| `npm run dist`            | Build installers into `release/`, for this machine                      |
| `npm run dist:public`     | Build installers to give away, without local folders                    |
| `npm run lint`            | Lint with oxlint                                                        |
| `npm run format`          | Format with Prettier                                                    |
| `npm run format:check`    | Check the formatting                                                    |
| `npm run verify`          | Format check, lint, type check and tests                                |

| Folder          | Contents                                                               |
| --------------- | ---------------------------------------------------------------------- |
| `src/main`      | Electron main process: omp sessions, workers, accounts, browser bridge |
| `src/renderer`  | React interface                                                        |
| `src/shared`    | Types, commands and limits used on both sides                          |
| `src/extension` | Chrome and Edge side panel                                             |
| `test`          | Tests                                                                  |
| `scripts`       | Build stamp and packaging                                              |

Set `ARKRIDE_DATA` to a temporary folder to run without touching your saved sessions.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, [SECURITY.md](SECURITY.md) to report a vulnerability, and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Limitations

- Version 0.1.0. Expect rough edges and changes.
- Windows and macOS only. macOS builds are signed ad hoc and not notarized, so macOS may refuse to open a downloaded copy until you allow it.
- No published binaries or download updates. The in-app update works only for a build made with `npm run dist` on the same machine from its source folder.
- Depends on omp. No omp version is pinned, so an omp update can change or break behavior.
- Unless a session is isolated, its workers change your project folder directly. Within an isolated session the workers still share one copy.
- Some omp terminal commands are unavailable or open in a separate terminal window.

## License

Arkride is released under the [MIT License](LICENSE).
