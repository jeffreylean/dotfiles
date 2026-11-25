# Pi subagents

Pi has two ways to start a subagent:

- **`agent`** (from the pstack package): a hidden `pi --mode rpc` child. pstack skills such as `interrogate`, `how` and `arena` use it. Custom agent types go in `~/.pi/agent/pstack-agents/*.md`.
- **`delegate_task`** ([`extensions/rex-agent-swarm.ts`](./extensions/rex-agent-swarm.ts)): an interactive pi in its own Rex tab, opened without taking focus. The child calls `finish_task` with its report, which closes the tab and delivers the report to the parent as a new turn. A child asks the parent questions over pi-intercom. Delegates cannot start their own delegates.

Pi packages are listed in [`settings.json`](./settings.json) `packages`; `agents sync` installs them.
