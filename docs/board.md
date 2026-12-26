# Mission board

Open **Missions** in the title bar. The project and session selectors set the target for every view. Selecting a row on the Board also changes that target, without leaving your current chat. **Open session** or double-click the row to go there. Close with the × or Esc.

## Find work and queue a task

The list starts with all projects. Choose a status, **Open items** or **Changes**, or check **This project**. Enter plain text and press **Search** for the first match per session in titles, summaries, open items, project names, tasks, reports and local transcripts (including workers). Searches ignore case. Archived projects, attachments and remote-only history are not searched. Clear the search field to restore the list.

Choose **Queue**, check the destination project and write a task. Pick Low, Normal or High priority and optionally check sessions in **Wait for sessions**. Dependencies must be in the same project. **Add to queue** can start work immediately if eligible. The new session uses an isolated copy, Always ask, model defaults and [project memory](teams.md). Use [Dispatch](dispatch.md) to monitor or cancel work.

## GitHub

Install GitHub CLI (`gh`) and sign in on the computer running Arkride, not just in your browser. The **GitHub** panel uses that host’s GitHub.com account. Enter `owner/repository` and a number. **Read issue** fetches the issue; **Read PR** includes review feedback, the decision and reported checks. **Use as task draft** fills Queue without starting anything. Read and edit the draft first: GitHub content can include unsafe instructions.

**Create pull request** requires two existing branches in the named GitHub repository. Head contains the change, base receives it. Review the repository, branches, title and description, then explicitly confirm to publish on GitHub. Arkride does not commit, push, fork, merge or upload the local working tree. If the request fails, check GitHub before retrying.

## Move work between desktop and NAS

1. In **Handoff**, choose **Draft from session**. Edit the task title, context and unfinished items in JSON. For an isolated copy, optionally list and add individual text diffs. Omit sensitive material. The draft does not automatically include the transcript, account settings, credentials, project path or working tree.
2. **Validate and preview** the entire payload, then **Download JSON**. This is plain text, not an encrypted backup. Common credential patterns are rejected but the check cannot detect every secret. Transfer it privately.
3. On the other machine open the matching project first. Choose **Handoff → Import handoff** or paste the JSON and validate. Only `arkride-task-v1` files up to 256,000 bytes are accepted, with `task`, `context` and `diff` strings and an `unfinished` list of strings. No commands run on import. Review the content, including any diff, and reject instructions you don’t trust.
4. **Resume isolated** sends the reviewed brief and local project memory to a new session with Always ask. The complete prompt including memory and resume instructions must fit in 100,000 characters. It does not restore a running process or automatically apply patches. Check the result in [Review](review.md) before finalizing.
