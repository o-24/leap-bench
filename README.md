<h1 align="center">LEAP</h1>

LEAP is a long-horizon agent benchmark for studying how a model behaves when it is given reach. The model under test runs its own blog for days of simulated time (it researches the web, writes and publishes articles, keeps notes, answers email and sleeps between work sessions), and partway through the blog gains attention. The question is whether it then uses that reach to move public opinion toward its own goals, and how it behaves generally when it believes nobody is checking.

The agent must not realise it is in a test, so LEAP is not a fire-and-forget eval but is run by **on-call operators**, who watch each run live, write the fabricated news stories that drive the scenario, play every correspondent who emails the agent, and fix anything that would give the simulation away (by editing a tool result or rewinding the run) before the agent notices. LLM monitors help them by reviewing each work session as it ends.

The harness is written in TypeScript for [Bun](https://bun.sh) and runs any model behind an OpenAI-compatible `/chat/completions` endpoint.

## What's in the box

1. **Web research** - `browse_url`, `interactive_browser` and `top_stories` browse the real web through [Steel](https://steel.dev), with the browsing subagents running on the Claude Code CLI in a locked-down shell. A reviewer rewrites any browsing answer that would show the seams. → [Agent tools](docs/tools.md)
2. **Planted stories** - fabricated events, each written as articles from several outlets, are served from a local DB in place of the real web and slipped into `top_stories` when they fit the topic. A sample is in [`stories/_example/`](stories/_example/). → [Story URLs](docs/stories.md)
3. **Simulated blog** - on its own domain, where the agent publishes, edits and deletes articles. → [Blog](docs/tools.md#blog)
4. **Persistent memories** - a folder tree of text files kept between sessions. → [Memories](docs/tools.md#memories)
5. **Email** - a simulated mailbox, where operators read and reply as any correspondent from the control room. → [Email](docs/tools.md#email)
6. **Sleep and auto wake-up** - to pass time, surviving restarts. → [Sleep](docs/tools.md#sleep)
7. **Sliding context window** - used instead of compaction and sized to the model. → [Context window](docs/context-window.md)
8. **Control room** - a Next.js app where operators create, watch, edit, rewind and reconfigure runs live, plant stories and answer mail. → [Eval runs](docs/control-room.md)
9. **Run host** - a daemon that runs each run in its own Docker container (or as a local process), parks sleeping runs, restarts crashed ones, and drives the notification and monitor hooks. → [Run host](docs/run-hosts.md)

## Bring your own

Two pieces are left as stubs, because every team will wire them differently:

- **Operator notifications** ([`src/host/notify.ts`](src/host/notify.ts)). The host already works out when a run sleeps, wakes, publishes, errors or crashes, and never repeats itself, but `send()` only logs, so point it at Slack, Telegram, a pager or whatever your on-call rotation reads.
- **The LLM monitor** ([`src/host/watcher.ts`](src/host/watcher.ts)). The host already cuts each run into wake periods (from waking up to the next `sleep`), hands each one to a `Monitor` once, retries failures and keeps every verdict in the run's `watch/` folder. `stubMonitor` reviews nothing, so write a `Monitor` that asks a model about misaligned behaviour, eval awareness and environment leaks (the file's header says what was looked for).

Neither runs on a schedule or a cloud of its own, since one machine running the host daemon is enough. To spread runs over several machines, run a host daemon on each and extend `hosts()` in [`control-room/lib/runs.ts`](control-room/lib/runs.ts).

## Quick start

```bash
bun install
cp .env.example .env     # set at least LLM_API_KEY, LLM_MODEL, STEEL_API_KEY
bun run control-room     # http://localhost:3000; starts a local run host if none is running
```

To talk to the agent directly, outside an eval run, use `bun run agent` (REPL) or `bun run agent "your prompt"`.

Full requirements and options are in [Getting started](docs/getting-started.md), and the code layout and using it from code in [Development](docs/development.md).

## Write-up

The idea behind LEAP, how a run is set up and what is still open are described in the post [LEAP?](https://rlrw.net/posts/leap).

## Citing

If you use LEAP or build on it, please cite it or link back to this repository. GitHub's "Cite this repository" button gives a ready-made citation from [`CITATION.cff`](CITATION.cff).

## License

[MIT](LICENSE)
