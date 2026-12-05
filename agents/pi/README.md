# Pi subagents

Pi starts subagents with the **`agent`** tool from the pstack package. pstack skills such as `interrogate`, `how` and `arena` use it. Custom agent types go in `~/.pi/agent/pstack-agents/*.md`.

`pi agent host: rex` in [`pstack-models.md`](./pstack-models.md) runs each agent as an interactive pi in its own Rex tab, opened after the parent's tab without taking focus. Outside a Rex terminal, an agent runs as a hidden `pi --mode rpc` child.

Pi packages are listed in [`settings.json`](./settings.json) `packages`; `agents sync` installs them.
