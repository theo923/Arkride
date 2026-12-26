# Missions in Orbit

Update Arkride, the Orbit Windows host and the Orbit app. On the computer, enable **Settings → omp → Let Orbit use these sessions**. Keep Arkride and the Orbit host running. Open the paired Arkride workspace on your phone or iPad and choose **Missions**. Older Arkride hosts do not advertise Missions.

- **Board**: search saved conversations, inspect GitHub issues and pull requests, and queue work. Publishing a PR uses the computer's GitHub CLI and branches already on GitHub. Check the destination and description before confirming. It does not push a branch.
- **Dispatch**: manage the same queue, schedules and project cost estimates as on the desktop. Pause and concurrency affect all projects. A phone-initiated managed task runs in a new isolated copy with **Always ask** approvals. Never treat a copy as a security sandbox. See [Dispatch](dispatch.md) for cost and restart behavior.
- **Review and workspace**: review changes and open items, compare checkpoints and choose the relative files to restore. Restore only after checking the selected files; if the comparison has changed, compare again. Checkpoints remain on the computer. Only their names, times, file counts and comparison data travel to Orbit.
- **Preview**: request a start on the phone, then approve it in Arkride on the computer. This runs the project's `npm run dev` script with a local address and port. Only approve projects you trust: package scripts run as your user. Orbit cannot supply a command. The Windows host permits static resources from that specific live preview; it does not add a permanent entry to `preview.json`. No cookies, redirects, API routes or hot reload. If the host restarts, stop and request a fresh preview. Never preview sites containing private information.

The paired device can see work content. Review text, handoffs, diffs and screenshots for private data before sharing. Do not put credentials in a task or a project note. Mission replies omit host settings, preview commands, process output and workspace folders. Some excerpts are hidden when they look sensitive; this is not a guarantee that arbitrary project content is safe to share.

If an operation loses its connection, check the resulting session, queue, files or GitHub repository before repeating it. Orbit asks about a long operation by job ID rather than starting it again.
