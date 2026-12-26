# Arkride guide

## Missions

Open **Missions** in the title bar. Choose a project and session once, then switch between:

- [Board](board.md) — find sessions across projects, queue tasks, check GitHub and hand work between desktop and NAS.
- [Review](review.md) — review changes and feedback.
- [Workspace](workspace.md) — manage checkpoints and previews.
- [Dispatch](dispatch.md) — manage the queue, schedules and limits.
- [Teams](teams.md) — choose presets and manage project memory.

### Missions in Chrome and Edge

Enable **Browser extension** in Settings → omp on Arkride desktop and approve the matching profile. Open **Missions** in the side panel. All five views use the desktop’s projects and sessions. Page control is not needed. In a narrow panel, scroll below the Board list for the selected session, queue, GitHub and handoff controls.

- **Board** searches the desktop transcripts. Review the GitHub publication dialog before submitting a PR. **Handoff** can download a reviewed JSON file or import one from the desktop or NAS. These files are plain text.
- **Review** accepts Before and After image files; use images captured at the same size. File comments, approvals and screenshots belong to this browser profile. **Workspace** can restore desktop files. Preview startup requires a separate confirmation on the desktop; see [Workspace](workspace.md).
- **Dispatch** operates the same queue, schedules, limits and digest as the desktop. Closing the panel doesn’t stop scheduled work.
- **Teams** keeps presets, memory and Arena ratings in this profile. Export JSON and paste it into **Import JSON → Load for review** on another client. Check the role instructions before starting a run. Starting a team or an Arena uses the desktop’s configured models and can incur charges.

## Orchestrator and workers

- **Any provider, chosen per role.** Pick a model and thinking level for the orchestrator and a set of models for the workers, across any providers omp is signed in to. You can also move a single worker to another model, including a stopped one. Each provider’s newest models appear first. Dates come from the [Models.dev](https://models.dev/) snapshot bundled with Arkride, not a live lookup. Prices are omp’s base input and output rates in USD per million tokens. Hover over a price for the per-token rates.
- **Running out of usage is handled.** Set a preferred account per provider, switch accounts off, and name fallback models. When the orchestrator is refused for usage, no model has any left and the reset time is known, Arkride waits and resumes its work by itself.
- **Delegation has a ceiling.** The orchestrator can start at most five new workers per message from you, reviewers included. You also choose how many work at the same time: Auto (the orchestrator decides, 1 to 3) or 1 to 5, and 1 by default. A number is never exceeded, and from 2 up it is also what the orchestrator is told to aim for when the work splits into that many parts; small tasks still get one worker, and questions none. You can turn workers off for a session and have one agent do everything.
- **Long tasks check in.** By default, each time a worker's task uses another 300,000 tokens, it is asked to finish the smallest version that passes its acceptance check or to report why it needs more. The message is visible in its pane, and it stops nothing. omp's own per-subagent request budget still applies underneath.
- **The orchestrator is kept off direct edits by default.** Its direct edit tools (`edit`, `ast_edit`) and code evaluation (`eval`) are removed. File writing and the shell remain, so keeping project changes in workers beyond that relies on its instructions.

The orchestrator states the goal and designs the change. Unless you chose one worker, it then lists how the work splits before it starts any, and starts them together or one by one as each brief is ready. When they report back, it is instructed to compare the diffs with the goal and run the static check and the relevant tests. These are instructions to a model, so treat its report as you would any agent's.

It is also instructed to end its reply with up to three next steps. The latest ones appear on the project page and under the finished session; choosing one fills the message box and sends nothing.

**Draft to-dos** stay beside the conversation as you scroll, or above the message box in a narrow pane. They include unfinished tasks from the orchestrator’s checklist, even after an interruption, and blockers or missing checks reported in a reply. To write your own, click the pin on a reply. Select text first to start with that excerpt.

**Save as to-do** keeps an item for later without a warning when you finalize. **Do now** sends that task to the orchestrator immediately, leaving your message box untouched. The task stays pending until resolved, dismissed or saved for later. **Resume all** puts pending tasks in the message box without sending. The item menu lets you do that for one task, return to its message, mark it resolved or dismiss it.

A session is named after its first message. The orchestrator is instructed to rename it only when the topic has moved on or that message does not name it, and `/clear` starts a new name.

When a run got something done, it is also instructed to sum that up in a sentence or two. The project page lists the latest three sessions under **Recent work**, with those summaries.

![A project page with a message box, three suggested next steps and three recent sessions with summaries, with demo data](screenshot-project.png)

## Progress, browser and background

- **See the plan and the work side by side.** Show the orchestrator, the workers or both. Each worker has its own transcript, tool calls, diffs, token and cost figures, Stop button and message box.
- **Long prompts report progress.** Set an interval in **Settings → omp** (off by default) and, while a prompt runs, the orchestrator is asked at that interval what is verified done, what it is working on or blocked by, and what comes next. Reports are kept with the session until `/clear`. Each is an extra call to the orchestrator's model, asked as a side question that neither interrupts the work nor enters its context. None is asked while Arkride waits for usage or for your answer, and your own `/btw` goes first.
- **Progress bars show estimates.** The orchestrator uses its latest report or checklist. Workers use their own checklists or estimates sent with tool calls. Estimates can drop as the scope grows. When a prompt finishes successfully, **All reports** shows **Completed** and the finish time alongside the start time. Each report keeps its original estimate. Turn off **Show progress bars** in **Settings → omp** to hide the bars.
- **Your own browser, next to the workspace.** A Chrome or Edge side panel shows Arkride and lets the orchestrator read and operate your open tabs, with the logins you already have. Attach a tab to a message to say which page you mean.

Arkride also keeps working in the tray when you close the window and notifies you when an agent needs you (Settings can turn notifications off). Settings include editors for omp's MCP servers and advisors, and you can add an Open WebUI model as a side assistant.

### Desktop companion

Turn on **Show the desktop companion** in **Settings → omp** (off by default, desktop app only) and a small creature floats above your other windows. It shows one session: one that needs your answer first, else one at work, else one that finished or failed since you last looked at Arkride; among several, the latest. It animates what that session is doing, such as reading, editing, running a command or waiting for its workers.

Click the creature or its bubble to bring Arkride forward on that session. Right-click either for **Open Arkride** or **Hide companion**. Hiding turns the setting off. Drag the creature wherever you like. Clicks around it go to the windows underneath. It stays while Arkride is in the tray and goes when Arkride quits.

## Projects

The arrow beside a project in the sidebar folds or expands its sessions. A folded project still shows that one of them needs you, is working or is unread.

Point at a project and click **⋯** to open its folder, archive it or remove it.

**Archive** takes a project and its sessions out of the sidebar and stops any that are working. Sessions and isolated copies are kept. Add the same folder again to bring them back. Adding a folder with the same name somewhere else asks whether to restore the archived project there, for a folder you have moved. **Remove** deletes them from Arkride instead.

## Isolated sessions

A new session can work in its own copy of the project instead of the project folder. Several sessions can then change the same file without touching each other or your files. Before you start a session, click the **Isolated copy** branch icon in the message box. Orange means the session uses a copy; a grey outline means it edits the project directly. Its limits are listed under **Settings → omp** when isolated copies are the default. This choice applies only to that session and cannot be changed afterwards. Set the default under **Settings → omp** or during first-run setup.

![The Finalize changes dialog listing four changed files, one diff open, with demo data](screenshot-finalize.png)

- **Finalize.** The merge icon at the top of the orchestrator is **Finalize changes**; it also takes the place of an isolated session's branch icon in the sidebar while its copy has changes. While the orchestrator or a worker is at work, a ring turns round the icon and it cannot be clicked. Its review shows which files the session changed, with a diff of each, and which other isolated sessions changed the same files. **Finalize** merges the changes into the project folder with a 3-way merge, then deletes the session's copy. Until then the project folder is untouched. A git repository that was made inside the copy must lose its `.git` folder or be moved out first, or its files would be lost.
- **Unfinished work.** If tasks are pending, the submit button shows their count. Clicking it opens a second dialog listing them by session. Go back, review a session or confirm to continue. This applies to Finalize and both ways of finalizing all. Saved to-dos are excluded. New or changed work needs fresh acknowledgement, including after conflict resolution. Finalizing and `/clear` do not resolve open items.
- **Finalize all.** The merge icon next to a project appears when an isolated copy has changes. It opens a list of those sessions that are not working, and two ways to finalize them:
  - **One by one:** oldest first, so each merges with what the ones before it brought in. A session's own agent steps in only on a conflict. One that fails keeps its copy and does not stop the rest.
  - **With an orchestrator:** a new session reads all the changes, combines them in its own copy, checks the result, then finalizes it. Its orchestrator runs on the **Merge model** from Settings, or the one new sessions start with; the dialog names it. Sessions with no changes are left out. Only the sessions whose work it confirmed lose their copies; the others keep theirs. Until then the listed sessions cannot be finalized on their own; remove the merge session to release them. Finalizing the merge session by hand applies its copy and keeps every listed session's copy.
- **During a merge or finalization**, the affected sessions appear in grey at the bottom of their project's list. You can still read them. Sending pauses only while Arkride merges files. A merged session stays there, grey, until new work starts in it; then it goes back to the top.
- **Merge groups.** The sessions an orchestrator merges are listed under its merge session, during the merge and after it. Click the open merge session to fold or expand them, or point at it and click the chevron that replaces its status mark. A session you send a new message after the merge leaves the group. The orchestrator renames the merge session after what the combined changes do.
- **After finalizing.** Once the result is saved, Arkride cleans up the old copy in the background, including ignored files such as installed dependencies. Your next message gives the session a fresh copy at the same path after cleanup. If something is using the old copy, Arkride retries cleanup later.
- **Update.** When the project folder has moved on, **Update from project** merges its present state into the session's copy. Project settings saved later in Arkride (MCP servers, advisor) reach a copy only this way.
- **Conflicts.** Git does the merging, which costs no model tokens. Only when both sides changed something it cannot merge is that session's agent asked to resolve it, in the copy. After **Finalize**, finalizing then goes on by itself; after **Update from project**, you can review the result first. If the agent fails, or you step in, the copy is kept and the project stays untouched.

The project does not have to be a git repository, but git 2.38 or later must be installed. A folder without git that holds more than 2 GB is not copied: turn off **Isolated copy** for it, or list its large files in a `.gitignore` there.

What it does not do:

- Workers within one session share that session's copy.
- Files git ignores, such as dependencies, build output and `.env`, are not copied, and submodule contents are not checked out.
- It separates files, not processes or ports, and it is not a security sandbox: agents run with your permissions and can reach the original folder.

Removing a session or its project deletes the copy, including changes you have not finalized.

## Browser extension

The extension needs Chrome or Edge 120 or later on the same computer as Arkride.

1. Run `npm run build` (already done if you ran `npm start`). The extension is written to `dist/extension`.
2. Open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist/extension`.
3. In Arkride desktop, choose **Settings → omp → Enable browser access**. This registers a local connector for Chrome and Edge under your user account.
4. Open the Arkride toolbar panel. Match its profile ID in desktop Settings and choose **Approve profile**. Use **Retry now** if the panel is still waiting. Repeat for each profile you want to use.

Approved profiles have full workspace access and share open tab titles and addresses with Arkride, even when the panel is closed. Select a profile in Settings for the desktop composer and untargeted browser actions. **Page control** is separate and off by default. Turn it on in Settings or the panel to let the orchestrator read and operate pages. This choice is remembered; turn it off when you do not need it. Pages can contain hostile instructions.

In either composer, use **+** to pin multiple tabs from different windows. The tab button follows the active tab (off by default on desktop). Remove a chip to detach it. Each message includes the attached tabs' IDs, titles and addresses. A closed tab is not redirected to another page. Workers cannot use browser tabs.

The agent can read pages, click, type, press keys, scroll, pick from dropdowns, answer a page's dialogs and take screenshots, and it can open, show, reload, go back in and close tabs. It cannot upload files or run scripts in a page, and it reaches the content of an embedded frame only by position, from a screenshot.

Profiles reconnect after browser or desktop restarts. Reload an older unpacked extension once from the extensions page to grant the new **Native Messaging** and **alarms** permissions. A browser restart invalidates old tab IDs. Reattach those tabs before using them. Interrupted actions are not replayed.

Choose **Revoke** to forget a profile or **Stop access** to forget all approvals and stop the listener. The extension also uses `debugger`, `tabs`, `scripting`, `storage`, `sidePanel` and access to all URLs.

## Orbit on your iPhone

Orbit is a separate iPhone remote for omp with a host program on your Windows computer. Turn on **Let Orbit use these sessions** in **Settings → omp**, and the host lists your 50 most relevant Arkride sessions ahead of omp's own: those that need you, then those at work, then the latest. It is off by default.

From the phone you can:

- see every project and session, start, fork and remove sessions, and choose their models, permissions and whether they work in their own copy;
- read the orchestrator and each worker, send or queue messages with pictures, stop or remove workers, answer questions and approve tool calls;
- follow to-dos, open items, next steps, progress reports and account usage, which is shown without email addresses or account ids;
- review an isolated session's changes, finalize one session or a whole project, or merge sessions with an orchestrator.

A message starts a session that is not running. Settings, MCP servers, provider accounts, adding or removing projects, terminals, updates, forms and secret inputs stay on the computer. The phone shows the latest 120 entries of a conversation and shortens long ones; pictures sent before are only counted. An older Orbit shows the orchestrator's conversation alone.

Arkride must be running. Turning the setting off or quitting disconnects the phone at once.

## Privacy and security

[Docker on Unraid](../README.md#docker-on-unraid) serves the browser interface directly over HTTPS. The workspace requires an owner login and uses a secure WebSocket. Sessions and provider accounts are shared. Agents run on the NAS, not on the computer viewing it. Keep appdata private: the server stores its encryption key there, not in a desktop keyring.

What Arkride desktop does:

- **Local listeners.** There are two, each on `127.0.0.1` on a random port. The browser bridge runs while browser access is enabled, checks the extension origin and requires both a fresh local discovery token and an approved profile secret. The Orbit bridge runs while **Let Orbit use these sessions** is on, refuses web pages, and requires a random token that changes at every start. Arkride keeps it in `orbit.json` in its data folder, so any program running as you can read it and control your sessions, start new ones with any permissions and finalize their changes into your projects. It gives out project names, transcripts and changes, but no settings, credentials or account identities. Orbit itself decides what reaches your phone.
- **Network.** Arkride's own request code contacts one kind of remote server: the Open WebUI address you configure, if you do. Redirects are refused. Links you click open in your default browser. The app window's content security policy blocks network requests from the page.
- **Credentials.** Model provider credentials stay with omp. Arkride asks omp which accounts exist in order to show and select them. An Open WebUI API key is encrypted with Electron's `safeStorage`.
- **Isolation.** The window runs sandboxed with context isolation.

omp sends your prompts and the code it reads to the model providers you choose, and agents run commands on your machine with your permissions, subject to the approval mode you select for the session. See omp's [What leaves your machine](https://omp.sh/docs/privacy) page. Arkride has not had an independent security review.

## Limitations

- Outside Docker, no omp version is pinned, so an omp update can change or break behavior.
- Unless a session is isolated, its workers change your project folder directly.
- Some omp terminal commands are unavailable or open in a separate terminal window.
- macOS builds are signed ad hoc and not notarized.
- The in-app update works only for a build made with `npm run dist` on the same machine.
