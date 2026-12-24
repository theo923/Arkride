# Agents

Setup, scripts and pull request rules are in [CONTRIBUTING.md](CONTRIBUTING.md). Read it first.

## Before you say it is done

- Reread the full diff against the request. Remove unrelated edits, leftovers and debug code.
- Check the callers, tests and docs of what changed.
- Run `npm run verify` after the last edit. Also run `npm run build` when the build, dependencies or the extension changed.
- For interface changes, look at the running app with `ARKRIDE_DATA` set to a temporary folder.
- Report only what you ran and saw. Name failures and anything not checked.
- When a test fails, fix the cause. Change its expectations only when the request changes that behavior, and never skip or weaken a test to make it pass.
- Once `npm run verify` passes (and `npm run build`, where required above), commit without waiting to be asked. If anything fails, fix the cause and run it again; never commit a failing state. If you cannot fix a failure, do not commit, and report it. Pushing still needs the user's request.

## Names

- Name branches, commits and pull request titles as in the Names section of [CONTRIBUTING.md](CONTRIBUTING.md#names). Do not add prefixes.

## Pull request descriptions

- Fill in [the template](.github/PULL_REQUEST_TEMPLATE.md) and keep its headings.
- What and why: the problem and the resulting behavior in a few sentences, not a file-by-file list. Link an issue only if there is one.
- How it was tested: exact commands and results, and what was not tested.
- Screenshots: add them for interface changes, with invented data only.
- Checklist: tick only what is true.
- Mention risks or follow-ups a reviewer needs.
- Leave out secrets, transcripts, user names and local paths.
