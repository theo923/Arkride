# Teams

Open **Teams** in Missions and choose a project. These settings are local to this app profile or browser. Presets are available across projects; memory, Arena groups and ratings belong to one project. Other devices do not automatically get them.

## Run or share a team

1. Name the preset. Pick the planner and its thinking level. Add workers to give the planner a choice of models, or leave it to work alone. Each worker needs a different model. The planner gets the role instructions in the task and decides when to delegate, subject to the worker limit in Settings.
2. **Save preset** creates a named team. Select a saved preset to reuse it, change the name to save a copy, or use **Update preset** to replace it.
3. Enter the task and choose **Start team**. This creates an isolated copy with approvals set to always ask. It does not change session defaults. Isolation is not a sandbox: agents can still interact with external services.

**Export JSON** shows text to copy. It includes the name, model choices, thinking levels and instructions, not memory, tasks, accounts, approvals or results. Check the instructions for secrets. To load someone else's team, choose **Import JSON**, paste the text and choose **Load for review**. Unsupported models, thinking levels, versions and extra fields such as approval overrides are rejected. Inspect all instructions before saving or running. Loading does neither.

## Project memory

Enter decisions and conventions with their sources, or append the selected session's summary and reference. Edit the notes before saving. To clear them, empty the notes and save again. Sources are labels, not files fetched by Arkride.

Saved notes and sources are sent to the model as part of new ordinary session prompts, team and Arena tasks, and tasks submitted with memory from Board or Dispatch. Slash commands, messages in existing sessions and already submitted tasks are unchanged. Clearing memory does not erase past prompts. Keep secrets out of notes and sources.

## Compare models

Choose an explicit planner and an Arena opponent. **Start arena** runs the same task and saved memory twice in separate isolated copies, with default thinking, no role instructions and no workers. Both sessions can incur charges. If only one starts, its session remains available. Answer any approval requests from the session.

Compare the latest replies as A and B in randomized order. Rate correctness, verification and scope control from 1 to 5. For example, a working solution without tests can score well on correctness but poorly on verification. Each criterion counts equally. **Lock scores & reveal models** shows model identities, reported session costs and latest run times. The answers themselves or opening a session may disclose identity before reveal. Choose a winner and use **Review & finalize** to inspect and apply its changes through normal review. Other copies are not automatically removed or merged. Results come from the sessions: additional turns change what is shown, and deleting a session removes its transcript.

## Recommendation

Enter a task to see the recommended planner. **Use recommendation** applies it without starting work. Arkride considers listed models, omits providers known to be out of shared quota or disabled, and compares base prices using four input tokens for every output token. Unknown prices are penalized, not treated as free. Longer tasks and design, debugging and similar prompts favor high thinking levels and weigh price less. Revealed ratings in this project influence future recommendations, with two neutral ratings added to avoid overreacting to one result. Recommendations are estimates, not spending limits or guarantees of availability.
