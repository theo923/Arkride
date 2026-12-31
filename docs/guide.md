# Arkride guide

## Missions

Open **Missions** in the title bar. Choose a project and session once, then switch between:

- [Board](board.md) — find sessions across projects, queue tasks, check GitHub and hand work between desktop and NAS.
- [Review](review.md) — review changes and feedback.
- [Workspace](workspace.md) — manage checkpoints and previews.
- [Dispatch](dispatch.md) — manage the queue, schedules and limits.
- [Performance](#project-performance) — see token usage and estimated cost across a project (desktop only).
- [Teams](teams.md) — choose presets and manage project memory.

### Project performance

Open **Missions → Performance** and choose a project. **Overall** includes saved sessions and their workers, regardless of which session you last selected. Choose **Refresh** to pick up newly saved usage. Changing filters uses the same report.

Choose **Orchestrator** or **Workers** to see only that role’s requests, tokens, cache use, estimated cost and spikes. The overall token count and each role’s share of it stay visible for comparison.

**24 hours** shows hourly totals through the current, incomplete hour. **7 days** (the default) and **30 days** group those hours into consecutive 24-hour periods ending at the end of the current hour, not at midnight. Select a period to inspect its local times and totals.

Switch between **Tokens** and **Estimated cost** to compare usage. In **Overall**, each period has three bars on the same scale, from left to right: **Orchestrator**, **Workers**, **Overall**. Choose a single role to see just its bar for each period.

Spike markers follow the selected scope: the combined total in **Overall**, or the selected role alone. A spike is a positive local peak at least twice the average of the other periods in view, including idle periods. A single burst among idle periods counts. Equal peaks in a continuous run count once.

Tokens include fresh input, output and cache writes. Worker tokens are part of that total. Cache reads appear separately. The cache hit rate is the share of input served from cache, counting fresh input, cache writes and cache reads in the denominator. USD estimates come from saved usage, not invoices. Requests without a positive estimate still count toward usage but not cost.

### Missions in Chrome and Edge

[Connect a work profile](#browser-extension) and open **Missions** in the side panel. All five views use the desktop’s projects and sessions. Page control is not needed. In a narrow panel, scroll below the Board list for the selected session, queue, GitHub and handoff controls.

- **Board** searches the desktop transcripts. Review the GitHub publication dialog before submitting a PR. **Handoff** can download a reviewed JSON file or import one from the desktop or NAS. These files are plain text.
- **Review** accepts Before and After image files; use images captured at the same size. File comments, approvals and screenshots belong to this browser profile. **Workspace** can restore desktop files. Preview startup requires a separate confirmation on the desktop; see [Workspace](workspace.md).
- **Dispatch** operates the same queue, schedules, limits and digest as the desktop. Closing the panel doesn’t stop scheduled work.
- **Teams** keeps presets, memory and Arena ratings in this profile. Export JSON and paste it into **Import JSON → Load for review** on another client. Check the role instructions before starting a run. Starting a team or an Arena uses the desktop’s configured models and can incur charges.

## Orchestrator and workers

A fresh setup starts with **Ask before any change** and **No workers**. Updates leave saved choices unchanged. Check both settings before starting a session: **omp workers run without asking**, even with **Ask before any change** selected. [Isolated providers](#isolated-providers) follow different file access and delegation rules.

### omp orchestrators and workers

- **Any provider, chosen per role.** Pick a model and thinking level for the orchestrator and a set of models for the workers, across any providers omp is signed in to. You can also move a single worker to another model, including a stopped one. Each provider’s newest models appear first. Dates come from the [Models.dev](https://models.dev/) snapshot bundled with Arkride, not a live lookup. Prices are omp’s base input and output rates in USD per million tokens. Hover over a price for the per-token rates.
- **Each session keeps its own choices.** New sessions copy the models, thinking levels, enabled and preferred accounts, and fallback models from Settings. Changing those defaults later leaves existing sessions alone. Each new prompt, including a suggestion or **Send all**, starts with the session’s choices, even after a fallback.
- **Change accounts for one session.** In the message box, open **Session accounts and fallbacks**. Switch accounts on or off, choose which to try first, or set a fallback model and thinking level. These choices apply to the orchestrator and omp workers in this session only. Turning off the preferred account resets the preference to **Automatic** without signing you out of omp.
- **Apply Settings to one session.** When the choices in the message box differ from Settings, click the **Apply Settings** icon to copy the current defaults into that session. Your draft, permissions and choice of project folder or isolated copy stay as they are. Nothing is sent.
- **Running out of usage is handled.** Set a preferred account per provider, switch accounts off, and name fallback models. When the orchestrator is refused for usage, no model has any left and the reset time is known, Arkride waits and resumes its work by itself.
- **Delegation has a ceiling.** With workers enabled, the orchestrator can start at most five new workers per message from you, reviewers included. You also choose how many work at the same time: Auto (the orchestrator decides, 1 to 3) or 1 to 5, and 1 by default. A number is never exceeded, and from 2 up it is also what the orchestrator is told to aim for when the work splits into that many parts; small tasks still get one worker, and questions none.
- **Long tasks check in.** By default, each time a worker's task uses another 300,000 tokens, it is asked to finish the smallest version that passes its acceptance check or to report why it needs more. The message is visible in its pane, and it stops nothing. omp's own per-subagent request budget still applies underneath.
- **The orchestrator is kept off direct edits by default.** Its direct edit tools (`edit`, `ast_edit`) and code evaluation (`eval`) are removed. File writing and the shell remain, so keeping project changes in workers beyond that relies on its instructions.

The orchestrator states the goal and designs the change. Unless you chose one worker, it then lists how the work splits before it starts any, and starts them together or one by one as each brief is ready. When they report back, it is instructed to compare the diffs with the goal and run the static check and the relevant tests. These are instructions to a model, so treat its report as you would any agent's.

It is also instructed to end its reply with up to three next steps. The latest ones appear on the project page and under the finished session; choosing one fills the message box and sends nothing.

**Draft to-dos** stay beside the conversation as you scroll, or above the message box in a narrow pane. They include unfinished tasks from the orchestrator’s checklist, even after an interruption, and blockers or missing checks reported in a reply. To write your own, click the pin on a reply. Select text first to start with that excerpt.

**Save as to-do** keeps an item for later without a warning when you finalize. **Do now** sends that task to the orchestrator immediately, leaving your message box untouched. The task stays pending until resolved, dismissed or saved for later. **Resume all** puts pending tasks in the message box without sending. **Dismiss all** clears the pending tasks without marking them done and leaves saved to-dos alone. The item menu lets you resume one task, return to its message, mark it resolved or dismiss it.

A session is named after its first message. The orchestrator is instructed to rename it only when the topic has moved on or that message does not name it, and `/clear` starts a new name.

When a run got something done, it is also instructed to sum that up in a sentence or two. The project page lists the latest three sessions under **Recent work**, with those summaries.

![A project page with a message box, three suggested next steps and three recent sessions with summaries, with demo data](screenshot-project.png)

### Isolated providers

On a supported desktop, open **Settings → Isolated → Add provider**. Enter a provider name, an HTTPS base URL for an OpenAI-compatible Chat Completions API (without `/chat/completions`), the model ID and its display name. Under **Allowed project**, select the one folder this entry may access and check the full path. If the folder is missing, add it from Arkride’s project list first. Optionally set a slash alias without the `/`, then enter the API key. Add another entry for each additional model or project. Saving does not contact the provider. **Runs may incur charges.**

Entries are local to this desktop. Choose **Edit** to update one. Changing **Allowed project** revokes access to the previous folder. Changing the project or API address archives the previous MCP list and starts with no servers. If a project is removed, choose a new folder before using the entry again. Leave the key blank to keep it at the same address; changing the address requires a new key. **Disconnect** removes the entry from Arkride but does not revoke the key or delete local encrypted credentials or MCP files.

In the approved project, turn off **Isolated copy** for a new session or use a session in the project folder. In the message box, choose the provider marked **(isolated)** and its model under either role. This choice is for this session only.

- **Isolated orchestrator:** Each message starts a fresh text-only task without previous turns, project memory, attachments or browser tabs. Wait for it to finish before sending again. Choose **omp default** or another omp model to switch back. Your previous worker model choices are kept for omp.
- **Workers with an isolated orchestrator:** Open **Workers** and clear **No workers** to allow delegation. Choose how many can run at once (Auto allows up to three). This limit applies to all sessions. The orchestrator can start up to five workers per message. Each uses the same model, service, approved project, file permissions and enabled MCP servers. Workers return their final text to that isolated orchestrator only and cannot delegate further. Each task may cost extra. Stop one worker in its pane or stop the orchestrator to interrupt all its running workers.
- **Workers with an omp orchestrator:** Open **Workers**, clear **No workers**, then choose a provider marked **(isolated)** and check its model. If none are approved here, choose **Manage isolated providers**. Add an entry for this project or edit **Allowed project** to move an existing entry. Select other worker models alongside isolated ones to keep ordinary omp workers available too. Worker model changes during a turn apply on the next turn. A selected service can run independent workers concurrently up to the configured worker limit. A failed task cannot be relaunched on the same service during the same user turn. The orchestrator sends a text task and receives only the status. Read the result in the worker pane.
- **One task without changing models:** In an idle session with an omp orchestrator and workers enabled, send `/isolated <task>` in the main message box. Select just one isolated worker or use the entry’s slash alias if several are available. The task and reply are not forwarded to the orchestrator.

**Worker access** in **Settings → Isolated** applies only when an omp orchestrator delegates to that provider. It defaults to **Read-only**. With **Read-write (review each file)**, compare the path and the full before and after text on the desktop. Choose **Apply change** to write that file or **Reject** to leave it untouched. These workers cannot use MCP. Arkride blocks tasks and file content it identifies as containing secrets. Do not include credentials in tasks.

**Isolation does not create a project copy.** Built-in file tools can list, read and write files only under the approved project root. **Ask before any change** limits those tools to reading. Other agents working in that folder can see file changes. Choose **Stop** in the running pane to interrupt a task.

Under **Settings → MCP servers**, select the isolated provider to manage its separate list for `/isolated`, isolated orchestrators and their own workers. It inherits no servers from omp or the project. New servers start disabled, and changing a server’s configuration turns it off again. Enable only servers you trust: they may access files or services outside the project. Only enabled servers are available on the next run.

## Progress, browser and background

- **See the plan and the work side by side.** Show the orchestrator, the workers or both. Each worker has its own transcript, tool calls, diffs, token and cost figures and Stop button. All but isolated workers also have a message box.
- **Long conversations.** Scroll up to load earlier messages. Jumping to a to-do’s source shows the original message even if it hasn't loaded yet.
- **Context recovery.** If the orchestrator runs out of context, Arkride tries once per run to trim the context, request a handoff if needed and resume automatically. If the handoff document is too large or invalid, Arkride tries compaction and resumes only after confirming there’s enough space.
- **Images.** Click a pasted thumbnail to preview it before sending. On desktop, right-click an enlarged image for **Save image as…** or **Copy image**.
- **Long prompts report progress.** Set an interval in **Settings → omp** (off by default) and, while a prompt runs, the orchestrator is asked at that interval what is verified done, what it is working on or blocked by, and what comes next. Reports are kept with the session until `/clear`. Each is an extra call to the orchestrator's model, asked as a side question that neither interrupts the work nor enters its context. None is asked while Arkride waits for usage or for your answer, and your own `/btw` goes first.
- **Progress bars show estimates.** The orchestrator uses its latest report or checklist. Workers use their own checklists or estimates sent with tool calls. Estimates can drop as the scope grows. When a prompt finishes successfully, **All reports** shows **Completed** and the finish time alongside the start time. Each report keeps its original estimate. Turn off **Show progress bars** in **Settings → omp** to hide the bars.
- **Your own browser, next to the workspace.** A Chrome or Edge side panel shows Arkride and lets the orchestrator read and operate your open tabs, with the logins you already have. Attach a tab to a message to say which page you mean.

Arkride also keeps working in the tray when you close the window and notifies you when an agent needs you (Settings can turn notifications off). Settings include editors for omp's MCP servers and advisors, and you can add an Open WebUI model as a side assistant.

### Desktop companion

Turn on **Show the desktop companion** in **Settings → omp** (off by default, desktop app only). Drag the pet to move it. Clicks around it pass through to other windows. It stays while Arkride is in the tray and goes when Arkride quits. Right-click the pet or a progress card and choose **Hide companion** to turn the setting off.

![The desktop companion’s crew controls, winter village and wardrobe with the star cape selected, with demo data](screenshot-companion.png)

**Open or draft.** Click the pet to open Arkride on the session it shows. Double-click or choose **Quick prompt** from its right-click menu to type a message. You can also drop up to 32 files from disk onto the pet. Check the destination, then press Enter or choose **Review in Arkride** to add the text and attachments to the unsent draft. Shift+Enter adds a line. With no session showing, the destination is the current Arkride composer. Finish setup and open a project first. Nothing sends until you send it in Arkride.

**Check progress.** A question comes first, with a gentle wave. Otherwise you see work in progress, then a finish or failure since you last looked at Arkride. The most recent session wins a tie. Click the main card for the list. When workers or sessions run together, up to two more cards appear beside the pet, stacked on narrow screens. Click one to open its session details. Check verification requests, to-dos, suggestions, workers and the latest report. Choose **Draft to-do**, then **Save** to keep a task for later. Type an answer or select a choice, then **Send advice**. For approvals or secrets, choose **Open in Arkride**. Choose **Collapse** to return to the pet.

**Watch browser work.** With **Page control** on, each Chrome or Edge tab Arkride works in gets its own live thumbnail beside the pet, even in the background. Each shows the tab number and action. Clicks pass through to the window underneath. When the action finishes, the last couple of seconds replay once without sound, then the thumbnail disappears.

Previews can show private page content. Arkride keeps these frames in memory on this computer, not in the chat or a saved recording. Choose **Hide companion** before sharing your screen to stop previews without interrupting work. **Focus mode** and **Pocket mode** don’t hide previews.

**Resize the panel.** Choose **S**, **M** or **L** in the **Sessions** header. Arkride starts with medium (**M**) and remembers your choice. Only the expanded panel changes size. The pet and progress cards stay the same size.

After at least a minute away from the Arkride window, returning to it briefly shows a summary when there’s news: unseen finishes and failures, current work and questions, and recent test results and commits. It’s a snapshot, not a full history. The pet celebrates without playing a sound.

**Right-click for desk modes.** Choose **Focus mode** before presenting or playing a game. The pet sleeps and hides its cards; this is manual and doesn’t pause sessions or change other notifications. **Pocket mode** shows just the head at the bottom of the desktop work area. **Perch on Arkride** follows the top of Arkride’s own window, staying on screen where there isn’t room above it. Choose **Restore companion** for the usual view. Dragging also undocks a perched or pocketed pet. These modes last while the companion is open. The pet respects reduced motion.

**Explore desktop.** Right-click the pet and choose **Explore desktop**. Your favourite stays put. The other four wander in their own small, click-through windows on the same display. They visit each other and your favourite, pausing to show a heart and their names. They don’t inspect or interact with other apps. Right-click your favourite and choose **Call pets home** to stop.

Exploration starts off each time you open the companion. It pauses while the pet has work or news to show, while dragging it, while a menu or panel is open, and in focus, pocket or perch mode. It resumes when the pet is free and idle. Exploration is unavailable with reduced motion enabled.

**My crew.** Right-click and choose **My crew**. Pick the orange organizer, mint perfectionist, gold fireball, purple bookworm or blue engineer as your favourite. Edit its name and press Enter. Choose **Rainy day** for rain gear; Arkride doesn’t check your location or the weather. While idle, watch for fishing, card games, a pillow fort, a tiny laptop, cursor chasing and shared naps. Local time brings midnight snacks, Halloween costumes, Christmas gifts and a cake on the anniversary of first opening the companion.

**Care.** Choose **Care** to spend time with your favourite. Offer a berry, cookie or melon. Click or rub the pet to show affection, or choose **Toss left** or **Toss right** to play fetch. You can also Tab to the pet and press Space. No pet gets hungry or loses anything if you skip a visit, and playing doesn’t earn rewards.

**Village.** All five pets live here, with their own houses, names and outfits. Select a resident, then choose **Visit** to spend time with that pet without changing your desktop favourite. The back arrow or Escape returns to the village.

**Friends.** Select a resident and pick a partner from the list beside **Visit**. Start **Picnic**, **Ball** or **Dance** to build that pair’s friendship. The pair unlocks **Lanterns** after two games, **Parade** after five and **Fireworks** after nine. Open **Friends** to see all ten pairs and play their unlocked activities. Each start counts once. Stopping, watching or exploring the desktop doesn’t earn points. Friendships are saved and don’t fade.

**Weather.** The village follows your computer’s clock. Dawn starts at 5 am, day at 8 am, dusk at 5 pm and night at 8 pm. Scenery changes with the Northern Hemisphere seasons in March, June, September and December. Choose **Weather** to see the current conditions or set clear skies, clouds, rain or snow. **Auto** simulates changing weather locally. With **Rainy day** enabled, Auto always brings rain. A manual choice overrides it until you switch back. Arkride doesn’t use your location or a weather service.

**Shinies.** Each new task completion the companion sees has a 1 in 20 chance of revealing a new colour and markings. If 19 completions pass without a discovery, the next one is guaranteed. There are five to find: Rose quartz, Blue opal, Amethyst, Sunstone and Jade tide. You won’t get duplicates. Reopening a session doesn’t give another chance.

Choose **Shinies** to compare any pet’s two looks and check your progress. After a discovery, select the pet and choose **Use shiny** or **Use original**. This changes only that pet’s appearance, keeping its outfit and evolution. Shine effects pause while the pet is working or sleeping, and with reduced motion.

**Wardrobe.** Each pet can wear one costume and one accessory. Choose a favourite in **Crew**, then open **Wardrobe**. Select **Costumes** or **Accessories** and browse **Classic**, **Seasonal** or **Legendary**. Select a picture to preview the item on your pet. Choose **Wear** to replace just that slot, or select a checked item and choose **Take off**. Switch favourites to dress another pet. Each remembers its own outfit.

**Rewards.** When the pet earns something, a silent gift opens above it. Several unlocks can arrive together. Click the gift for the full list or dismiss it with the cross. It waits until the pet is idle, menus and cards are closed, and Focus and Pocket modes are off. **My crew → Crew → Rewards** shows past unlocks, newest first. Nothing equips itself. Closing the companion before the reveal finishes keeps the gift for next time.

**Home.** Each project has its own room. Check the label in **My crew → Crew → Home** before decorating: it follows the displayed session or the most recent project activity the pet saw. With no project yet, you’re decorating **Personal home**. Select **Left**, **Right**, **Wall** or **Floor**, choose a picture and press **Place**. Use **Clear** to put it away. A piece can appear on only one side in the same room; select it on the other side to move or swap it. The room appears behind the idle pet and steps aside for larger activities.

Start with an oak stool, a fern, a star print and a braided rug. A passing test earns the reading chair, a commit earns the tiny desk and a worker handoff earns the cuckoo clock. Collect project souvenirs for a fish tank, bookshelf and moon lamp. Detected fixes earn the lava lamp and cloud rug.

**Legendary evolutions.** Select a favourite in **Crew**, then open **Evolutions**. Preview any form, choose **Evolve** for your favourite once it’s earned, or **Revert** to switch back. Pets keep their names, outfits and individual form choices. A form changes appearance and which idle actions you see most often, not how tasks run.

- Orange becomes the **Solar marshal** after five workers run in one session.
- Mint becomes the **Jade sage** after the first detected fix.
- Gold becomes the **Thunder comet** after a passing test.
- Purple becomes the **Astral scribe** after three project souvenirs.
- Blue becomes the **Titan mechanic** after the first commit.

**Achievements.** Open **My crew → Crew → Achievements** to check all 26 wardrobe items, 12 furnishings, five evolutions, five shinies, bug fixes, project souvenirs and the group routine. Expand a collection for the requirements and progress of each item. Choose **Try on** to preview even a locked outfit without changing yours. The back arrow returns to your progress.

The star cape and bow tie are yours to start with. Pass a test for the bee suit or finish a worker handoff for the sprout. A first commit unlocks the backpack, five workers unlock the captain’s hat and a rare group routine, a release unlocks the rocket suit and a recovery unlocks the bandage. Collect project souvenirs for the garden cloak, pilot goggles, moon suit, orbit ring and royal robe. Detected fixes earn the wizard hat, flower crown, dragon suit and eventually the golden net at 100 fixes.

**Legendary costumes.** The Phoenix mantle flaps its wings and sheds embers after 25 detected fixes. Collect souvenirs from seven projects for the Aurora veil’s flowing ribbons and snow. For the Star forge’s spinning gear and orbiting stars, collect three project souvenirs, the captain’s hat and the rocket suit. These effects play in the large preview and replace the awake pet’s usual idle pastimes. They stop during work, sleep or dragging, and when reduced motion is on.

**Seasonal collections.** Have the companion open during the festival, according to your computer’s local date. Both items unlock together and stay in your wardrobe all year.

- **Halloween**, October 25–31: Bat cloak and Pumpkin hat.
- **Christmas**, December 20–26: Holly coat and Santa hat.
- **Lunar New Year**, the first 15 days of the first month of the Chinese lunar calendar: Brocade robe and Red lantern.

**Workshop and keepsakes.** The workshop follows live activity, from handing out work to building, inspecting, packing and delivering it. Watch for worker handoffs, conflicts, a search detective, a test lab, a compaction suitcase, coffee on long commands, an hourglass at a rate limit and a group photo. **Scrapbook** keeps recent milestones and souvenirs from completed work, with habitats for different projects. Names, outfits and keepsakes are local to this installation. There are no streaks or penalties for being away.

These reactions use activity Arkride observes while the companion is on, not your terminal history. Only recognized commands count, such as a direct `npm test`, `git commit` or `gh release create`. A failed test run followed by an edit and a passing rerun counts as a fix; that’s a clue, not proof that a bug was fixed. Wrapped commands or scripts may go unrecognized.

## Projects

The sidebar shows shortcuts above the project list and hides empty groups. Sessions stay listed under their projects and appear in the first activity group they qualify for:

- **Needs Input** takes priority whenever a session needs your response.
- **Active Sessions** shows running or waiting sessions, including those where only a worker is running.
- **Unread** shows unfinished sessions with updates you haven't read.
- **Recently Completed** shows every completed session with unread updates, newest completion first. If there are fewer than three, Arkride fills the remaining spots with the most recently completed sessions you've read, up to three sessions total. Older sessions without a recorded completion time may not appear.

**Pinned Sessions** lists your pins separately, most recent pin first. Choose **Pin session** or **Unpin session** on a session under its project or on a sidebar shortcut. Pins are saved locally and don't change which activity group a session appears in.

Use **Collapse all projects** to fold the entire project list at once.

![Session activity above the project list](images/sidebar-activity.png)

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

## Storage

Open **Settings → Storage** to see how much space Arkride uses for isolated copies, snapshots, sessions and other files. Temporary files are counted separately. These are file sizes, so the space you get back on disk may differ.

You can clean up old temporary files and unused snapshots separately. Cleanup keeps your project folders, session files and copies belonging to active or archived sessions. To free space used by an isolated copy, review and finalize its changes. Archiving the project keeps the copy.

## Browser extension

Use a separate work profile in Chrome or Edge 120 or later on the same computer as Arkride. **Approval gives the profile full workspace access** and shares open tab titles and addresses with Arkride, even with the panel closed and page control off.

1. From the browser’s profile menu, add a new profile named **Arkride Work**. Skip importing data and syncing personal accounts. Sign in only to sites you need for the task. Leave personal profiles unapproved.
2. Run `npm run build` (already done if you ran `npm start`). In the **Arkride Work** window, open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist/extension`.
3. In Arkride desktop, choose **Settings → omp → Enable browser access**. This registers a local connector for Chrome and Edge under your user account.
4. Check the browser’s profile menu still shows **Arkride Work**, then open the Arkride toolbar panel. Match the panel’s profile ID to the request under **Browser extension** in desktop Settings. Choose **Approve profile** only for that ID. Use **Retry now** if the panel is still waiting.
5. In desktop Settings, select the matching profile and check it says **Connected**. This selects the profile for the desktop composer and untargeted browser actions. Check that **Page control for the selected profile** is unchecked and **Page control** in the panel is off.

Turn on **Page control** only when the orchestrator needs to read or operate pages. Check the switch in the work panel matches the desktop setting. It applies to the whole profile, not just attached tabs, and is remembered. Close unrelated tabs first and turn it off afterwards. Pages can contain hostile instructions.

In either composer, use **+** to pin multiple tabs from different windows. The tab button follows the active tab (off by default on desktop). Remove a chip to detach it. Each message includes the attached tabs' IDs, titles and addresses. A closed tab is not redirected to another page. Workers cannot use browser tabs.

The orchestrator uses only the extension’s `browser_tab` tool for web pages, including searches on a search engine’s site. Workers send web questions back to the orchestrator. If the profile disconnects or **Page control** is off, web work stops. Reconnect the profile and enable **Page control** to continue. Server sessions have no extension: use Arkride desktop or paste the relevant text. There’s no fallback to direct downloads, command-line searches or another browser. This is an agent policy, not a network firewall.

Tabs Arkride opens load in the background and are grouped automatically. Switch to one to watch the on-page cursor show where Arkride points. It doesn’t move your mouse pointer.

While Arkride works on a page, a colored border and a bar show the current action. **Open Arkride** opens the side panel or, if the browser won’t open it, a full tab. **Stop** cancels pending browser actions and turns off **Page control** for every tab in this profile until you turn it back on. It doesn’t undo actions, stop the session or revoke workspace access.

![Browser action bar with the Stop button](images/browser-stop.png)

The bar and cursor can disappear during navigation and can’t appear on pages that block extensions. You can turn off **Page control** from the panel or desktop Settings instead.

The agent can read pages, take screenshots, type, press keys, pick from dropdowns and answer page dialogs. It can hover, click once, twice or three times with the left, right or middle button, drag from an element or point to another point, and scroll horizontally, vertically or both at once. It can open, show, reload and close tabs and go back or forward in their history.

- **Inspect and interact.** The agent can find elements by a reference from the latest page reading or a CSS selector. It can inspect text, Markdown, HTML, field values, attributes, matching counts, position, styles, accessibility and control states. It can wait for text, part of an address or an element to appear, disappear, become visible or hide (10 seconds by default, up to 15). It can focus, highlight, scroll to, check, uncheck or fill a control, hold and release keys or mouse buttons, and read a dialog before answering. It can add a same-origin history entry without loading a page.
- **Frames and captures.** The agent can use an ID from the current frame list to read, inspect, wait, focus, check, uncheck, highlight, scroll to or fill elements in an HTTP or HTTPS frame, even one from another site. IDs can change after navigation. Same-origin frames also support lookup by selector, name or URL. Screenshots can cover the viewport, the full page or an element selected in the top document, as PNG or JPEG.
- **Downloads.** Ask the agent to list downloads before triggering one. It sees only downloads observed in that tab since the debugger attached, not your browser history. It can wait for the next unreported completion or cancellation (10 seconds by default, up to 15), even if the download already finished.
- **Layout and performance.** The agent can list viewport presets, set a temporary viewport size and reset it, and read layout and performance measurements. Changing the viewport doesn’t turn the browser into a real mobile device.
- **Diagnostics.** Ask the agent to start reading console messages, errors or network requests before reproducing an issue. Capture starts on demand for that tab, not retroactively, and ends when the debugger disconnects. The agent can clear captured records. Even request metadata and console messages may contain sensitive information.
- **Tab recording.** Give explicit permission to record the tab. Keep the viewport size fixed and avoid displaying sensitive information. The agent can start, check and stop a recording, or restart it and discard the previous footage. Stop to save a silent WebM file. Capture is limited to 4 frames per second, 60 seconds or 31 MiB of compressed footage, whichever limit is reached first.
- **React diagnostics.** Save changes before enabling this: the tab reloads. The agent can inspect the component tree (up to 300 nodes), individual components, render counts since enabling and Suspense boundaries. Prop values are not included.
- **WebMCP.** On supported pages the agent can list tools and their events. Calling a page tool can send data or change the site. Give explicit permission for the specific tool and arguments first. Turning on **Page control** alone is not consent. Available features depend on the browser and the site.
- **Exports.** Save the page as a PDF or record a CPU profile, the tab’s performance timeline or a redacted network log (HAR). If Chrome’s debugger doesn’t expose `Profiler`, CPU profiling requires the page to opt into JS Self-Profiling with the `Document-Policy: js-profiling` response header. Stop recordings before disconnecting and stop a timeline before leaving the page. Each export returns a temporary local file path (up to 32 MiB per file). Arkride can remove temporary exports after seven days. Copy files you want to keep and review them for private data before sharing.

The agent cannot upload files or run arbitrary scripts in a page.

Profiles reconnect after browser or desktop restarts. Reload an older unpacked extension once from the extensions page to grant the new **Native Messaging** and **alarms** permissions. A browser restart invalidates old tab IDs. Reattach those tabs before using them. Interrupted actions are not replayed.

To end workspace access, choose **Revoke** beside the matching ID in desktop Settings. Check that it no longer appears among approved profiles. A new request is not an approval. **Stop access** forgets all approvals and stops the listener; check that **Browser extension** shows **Off**.

The extension also uses `debugger`, `tabs`, `scripting`, `storage`, `sidePanel` and access to all URLs.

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

omp sends your prompts and the code it reads to the model providers you choose. By default, agents run commands with your permissions. Review [which agents ask for approval](#orchestrator-and-workers) and [what isolated copies separate](#isolated-sessions). See omp's [What leaves your machine](https://omp.sh/docs/privacy) page and Arkride’s [security policy](../SECURITY.md). Arkride has not had an independent security review.

### Strict command isolation on Windows

Set `ARKRIDE_NETWORK_SANDBOX=1` before launching Arkride desktop to opt in. Launch is refused with this setting outside Windows. Only the main agent can use `sandbox_command`; workers ask it to run commands. Each call starts a fresh `cmd.exe` in `System32` inside a Windows AppContainer with no capabilities and times out after 60 seconds. There’s no network access, persistent shell or grant to your project folder.

Strict mode disables direct shell access, eval, language servers, the debugger, MCP and the Open WebUI assistant. It isolates commands, not the whole app: local file tools (`read`, `edit`, `write`), model provider connections and the browser relay remain outside the sandbox.

## Limitations

- Outside Docker, no omp version is pinned, so an omp update can change or break behavior.
- Unless a session is isolated, its workers change your project folder directly.
- Some omp terminal commands are unavailable or open in a separate terminal window.
- macOS builds are signed ad hoc and not notarized.
- The in-app update works only for a build made with `npm run dist` on the same machine.
