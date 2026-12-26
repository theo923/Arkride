# Dispatch

Open **Missions → Dispatch** and choose a project. Dispatch runs on the computer hosting Arkride, not in the tab. You can close the browser or hide the desktop window. Quitting Arkride, stopping the NAS service or putting the host to sleep prevents new starts until it runs again.

## Queue and schedules

- Enter a task, choose a priority and select **Add to queue**. The highest-priority ready job goes first; equal priorities keep submission order. **Concurrency** (1–8) and **Pause queue** apply across all projects, including scheduled jobs. They do not affect regular chats or stop work in progress.
- For a one-time task, choose prerequisite sessions from the same project. A busy prerequisite waits. A missing, failed, stopped or unanswered prerequisite fails the dependent job rather than treating inactivity as success. A completed answer does not mean all open items are resolved or the changes are merged.
- Select **Schedule** for a new isolated session every 1–525,600 whole minutes, starting after the first interval. Dispatch uses the selected models and project memory at submission, with **Always ask** approvals. Questions can keep a slot occupied until you answer. A copy separates file changes; it is not a security sandbox.
- Missed intervals produce at most one catch-up job. An existing pending or running instance prevents overlap. Disabling or removing a schedule cancels unstarted instances. Enabling restarts the interval. Cancel unstarted jobs in Dispatch; stop running work in its session.
- On host restart, pending jobs and schedules remain. An uncertain launch or interrupted run is marked failed and never automatically replayed. Check its session before submitting again. Archiving a project cancels pending jobs and disables its schedules; forgetting the project removes its dispatch records.

The host stores task text, captured memory, settings and up to 500 finished job records across projects in `dispatch.json` in Arkride's data folder. Protect that folder as you would your session history. Do not put secrets in prompts.

## Project estimate and daily digest

Set **Project limit (USD)** and select **Save limit**. Zero blocks managed starts. Clear the field and save to remove the limit. Managed starts include direct mission launches, queued tasks and schedules. Reaching the limit fails a new job, not an active run. Ordinary chats and existing sessions can still use the provider.

The estimate adds reported costs for the project's saved sessions, including orchestrators and workers. Zero or unreported prices, removed sessions, shared fork history and delayed in-flight usage can make this differ from billing. There is no reservation for future usage and no automatic reset. Use provider controls for a hard spending cap.

Choose a date in **Daily digest** for results, failures and open items in your local time. Sessions appear by latest update, including their current open items; retained job outcomes also appear on their completion date. This is not a historical snapshot of every turn.
