# Development

## Project layout

- `src/` — the harness: the agent loop, its tools, the simulated world, eval runs and the host daemon. See [src/README.md](../src/README.md) for what each folder holds, how they depend on each other, and where to plug things in
- `control-room/` — the operators' web app (Next.js); its client for the run host is `control-room/lib/runs.ts`, the screens are under `control-room/components/` (see its [README](../control-room/README.md))
- `stories/` — the story library: a sample planted story and `CLAUDE.md`, the guide for writing them with Claude Code
- `scripts/` — `launch-eval-batch.ts` starts a batch of runs through the control room, spaced out to stay under Steel's rate limit; `mock-runs.ts` writes mock runs (below)
- `Dockerfile` — the `leap-runner` image
- `docs/` — these docs

## Using it from code

```ts
import { Agent } from "./src/agent/agent.js";
import { OpenAICompatibleProvider } from "./src/agent/provider.js";
import { createBrowseUrlTool } from "./src/tools/browse-url/index.js";

const agent = new Agent({
  provider: OpenAICompatibleProvider.fromEnv(),
  tools: [createBrowseUrlTool()],
  system: "You are a helpful assistant.",
});
console.log(await agent.send("what's on the front page of example.com?"));
```

To add a tool, implement the `Tool` interface from `src/agent/tool.ts` (name, description, JSON Schema `parameters`, async `execute`) and pass it in `tools`. To give it to eval runs, see [Extending](../src/README.md#extending).

## Mock runs

To work on the control room without running agents, generate a set of mock runs and start the control room on them:

```bash
bun run mock:runs
bun run control-room:mock
```

`mock:runs` writes twelve runs to `data/mock/` (wiping what was there). Together they cover every run status except running and starting, every timeline marker and tool family, mail, memories, stories, a renamed run with notes and a branched run. Times are relative to when you ran it. `control-room:mock` gives the control room its own host daemon on port 7071 that serves `data/mock/runs`, with auto-restart and the watcher off and the model URL pointing nowhere, so resuming a mock run just makes it error. Stop the normal control room first: Next runs one dev server per folder.

## Typecheck

```bash
bun run typecheck
```
