# Review

In Missions, open **Review**. The inbox lists stopped sessions with isolated changes and completed results without a copy across projects. Sessions awaiting input, being merged or already finalized are excluded. Choose an inbox row to switch projects, or use the session picker to inspect work outside the inbox.

- Read the session summary, open items and unfinished tasks. Reported tokens and cost cover the session, not a billing statement.
- Expand **Tool evidence** for recorded commands, tool status, exit codes when available and output. Possible checks are selected by command name. They can include earlier runs; an exit code of zero does not establish that every test passed. Use **Show all tools** when a custom test command is missing.
- **Refresh radar** checks isolated copies in the selected project, including active sessions. A shared path is a warning, not necessarily a merge conflict. Project conflicts and unresolved markers are labeled separately. Select a session name to inspect it. Refresh again after external edits; this is a snapshot, not a file watcher.
- Expand a changed file. Select the line number beside a change and choose **Add comment**. Deleted lines use the old file’s number; additions and context use the new file’s number. The first 2,000 diff lines per file are shown. **Send feedback** sends all added comments as one new turn in the original session. It may use model credits. The copy is checked again before sending. After changes, remove stale comments and add replacements on the new diff. A failed send leaves the batch available.
- **Approve revision** records your decision locally, not a merge or a tool permission. The copy is checked again first. New revisions, changed open work and changed conflict state invalidate approval on refresh. Without a copy, **Approve result** tracks the session, not hand edits in the project folder. **Revoke approval** removes a current decision.
- **Open finalize** opens Arkride’s existing review and merge confirmation. Approval does not bypass it or become a requirement for it. Finalizing can delete the isolated copy, including ignored files. Send any feedback first.

## Compare screenshots

Choose a PNG, JPEG or WebP for each side, or use **Capture before** and **Capture after** on desktop. Capture takes the screen behind Arkride; hide sensitive information first. Use the same viewport and state both times. Drag the slider or use its arrow keys. The left portion shows Before. Different dimensions are flagged, and images associated with older revisions are labeled. The revision is the one displayed at import, not a claim about when an image was made.

Approval, added comments and images are stored per session on this device in this browser profile. They are not synced to other clients. Screenshots are not sent with feedback. Use **Remove** to discard images before removing the session; deleting a session does not clear this local storage. Clearing site data also removes local review records.
