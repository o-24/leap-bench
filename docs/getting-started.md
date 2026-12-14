# Getting started

## Requirements

- [Bun](https://bun.sh)
- The `steel` CLI on PATH (or set `STEEL_BIN`), logged in with `steel login`
- The `claude` CLI on PATH (or set `CLAUDE_BIN`) for the subagents: logged in locally, or `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) in `.env`. The Docker image installs it; there the token in the mounted `.env` is the only auth. An `ANTHROPIC_API_KEY` in the environment is never passed to it
- An API key for an OpenAI-compatible `/chat/completions` endpoint with tool calling (OpenRouter by default)
- Optional: Docker, to run each eval run in its own container (see [Run host](run-hosts.md))

```bash
bun install
```

## Running the agent

Copy `.env.example` to `.env` at the project root and fill it in: at minimum `LLM_API_KEY` and `LLM_MODEL`. Leave `STEEL_API_KEY` blank to use the key saved by `steel login`. Every setting (subagent models, Steel stealth, story DB path) is listed and commented there; Bun loads it automatically, so run commands from the project root.

Then either start a REPL or run a single prompt:

```bash
bun run agent                                  # interactive, "you> " prompt, Ctrl-D to quit
bun run agent "what kernel is this machine running?"   # one-shot, prints the answer and exits
```

The final answer goes to stdout; tool calls, results and harness messages go to stderr (dimmed), so you can pipe the answer on its own.

Options:

| Flag | Meaning |
| --- | --- |
| `--model <slug>` | Override `LLM_MODEL` |

Subagent tool calls are logged to stderr prefixed with `[browser-agent]` or `[top-stories]`.

## Running eval runs

```bash
cd control-room && bun install && cd ..
bun run control-room     # http://localhost:3000
```

That is all an operator needs: the control room starts a run host on this machine in process mode if none is running. See [Eval runs](control-room.md) for what the control room does and [Run host](run-hosts.md) for running each run in Docker.
