# Source layout

Each folder is one layer. Arrows point at what a layer imports; nothing imports upwards:

```
host/     the daemon that runs many eval runs
  ↓
run/      one eval run: the runner, its controller and run.db
  ↓
tools/    what the model can call
  ↓    ↘
agent/   world/    the model loop, and the simulated world the tools act on (these two import nothing else here)
```

The two exceptions are `agent/cli.ts`, the standalone REPL, which wires the tools in, and one test in `run/` that also covers `host/auto-restart.ts`. `run/` and `host/` may also import `agent/` and `world/` directly.

| Folder | What's in it | Start reading at |
| --- | --- | --- |
| [`agent/`](agent/) | The tool-use loop and everything model-facing: the OpenAI-compatible provider, the sliding context window, model-name and context-size lookups, the `claude -p` runner the subagents use, and `.env` config. Usable on its own. | `agent.ts`; `cli.ts` is `bun run agent` |
| [`tools/`](tools/) | One folder per tool the model can call, each exporting a `create…Tool()` from its `index.ts`. `steel/` is the shared Steel browser runner, not a tool itself. `types.ts` is the `Tool` interface. | `types.ts` |
| [`world/`](world/) | The simulated world: planted stories (the URL store, the `stories/` library and its CLI), the agent's blog, mailbox and memories. Plain SQLite stores; the tools and the control room read them. | `stories/library.ts` |
| [`run/`](run/) | One eval run. `runner.ts` is the agent process for a run folder; `controller.ts` serves that run's API and supervises the runner; `ops.ts` holds the operations behind that API; `db.ts` and `schema.ts` are run.db; `types.ts` is the API shared with the control room. | `runner.ts` |
| [`host/`](host/) | The host daemon that creates, starts, parks and restarts runs in Docker or as processes. `notify.ts` and `watcher.ts` are the two stubs you fill in. | `index.ts` |

The control room (`../control-room/`) talks to `host/` over HTTP and imports types from `run/types.ts` and a few helpers from `world/`.

## Extending

- **A new tool**: add `tools/<name>/index.ts` that exports a `create<Name>Tool()` returning a `Tool` (see `agent/tool.ts`). Then add it to the tool list in `run/runner.ts` (eval runs) and in `agent/cli.ts` (the standalone REPL). If it needs state that survives restarts, give it a store under `world/` and open it on the run folder's DB, as `world/memories/` does.
- **Operator notifications**: replace `send()` in `host/notify.ts`.
- **The LLM monitor**: write a `Monitor` in `host/watcher.ts`; its header says what we looked for.
- **A new planted story**: no code needed. Add a folder under `../stories/` (see `../stories/CLAUDE.md`).

Tests sit next to the file they cover (`*.test.ts`) and run with `bun test` from the repo root.
