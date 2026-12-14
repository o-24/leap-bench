# Eval runs (control room)

`control-room/` is the control room: a Next.js app for creating, running and inspecting eval runs. It has a sidebar of runs, a chat with tool-call chips, a floating composer and a resizable side panel with Run, Memories, Stories and Log tabs. Each run has its own setup prompt (plus optional system prompt and model) and its own isolated storage in `data/runs/<id>/`:

- `run.db` — config and status, every message of the conversation including tool outputs (what the agent sees), an inbox of queued user messages, an event log (timing, browser-subagent steps, status changes), a version log of every change to the agent's memories and blog pages tied to the message that caused it, and an audit trail of operator edits and rewinds (originals kept)
- `stories.db` — the run's story DB: its blog articles and the external stories planted for it
- `memories.db` — the run's memories
- `runner.log` — output of the runner process
- `summary.json` — the run's status and counts, kept up to date by its controller so the host can list runs without starting their containers

The control room never opens these itself: it talks to the run host's daemon, which passes each request on to the run's controller (see [Run host](run-hosts.md)).

To start, `bun run control-room` is all you need: runs on "local" go to a host daemon on this machine, which the control room starts if none is listening, in process mode (`LEAP_RUN_MODE=process`, also `bun run host:local`), where each run's controller is a plain process instead of a container. No Docker; runs are in `data/runs/`, the daemon's log in `data/host.log`. The daemon and its runs keep going when the dev server stops.

To try the Docker setup on one machine (Docker running; stop a process-mode daemon on port 7070 first):

```bash
bun run runner:build                          # build the leap-runner image once (and after changing code in `src/`)
bun run host                                  # host daemon on http://127.0.0.1:7070, runs in data/runs/
cd control-room && bun install && cd ..
bun run control-room                          # http://localhost:3000; talks to the local host by default
```

From the control room you can:

- create a run and start it right away, or create it first, plant stories, then start it
- watch the agent's tool calls live: arguments, results, timing, errors, with `interactive_browser` subagent steps nested under their call
- send follow-up messages (queued if the agent is mid-turn), stop a run, and resume one that was stopped or crashed; an unfinished turn is finished first, and tool calls without a result are run again
- see when the agent is asleep and until when, and wake it early
- edit the agent's messages and any tool output, e.g. to scrub anything that gives away that this is an eval. The agent sees the edited text from then on; an active or sleeping run is paused, edited and restarted (a sleep continues to the same wake time)
- rewind to any message: later messages are removed, and the agent's memories and blog go back to how they were right after it. Planted external stories are left alone. "Rewind and re-run" on a tool call goes back to just before its result, so the call runs again on Resume (handy after editing a planted story)
- swap a run's own settings at any time, whether it is working, asleep or parked (Run tab → Settings): the main model's provider URL, API key and model name, the subagents' OAuth token and models, the Steel key and stealth. They override the host's `.env` for that run only, live in `settings.json` in the run's folder on its host, and are written by the host daemon directly, so a parked run's container isn't started. The runner re-reads them before every model and tool call, so they take effect on the agent's next step without a restart; a call already in progress (such as a running browser subagent) finishes with the old values. Each change shows as a marker in the chat. Blank fields fall back to the host's values, which the form shows as placeholders (keys only by their last 4 characters)
- browse the run's memories as a file tree
- see story URLs: the agent's blog articles (rendered HTML and the markdown the agent sees) and planted external stories, each marked with how often the agent opened it
- plant stories from the [story library](stories.md#story-library): each story's articles are planted together and shown grouped under it, marked "changed on disk" with a Replant button when the files have been edited since. URLs on the blog's own domain are refused
- branch a run: a new run that starts as a copy of this one (conversation, memories, blog, mail and its own settings), either as it is now or ending at any message ("Branch from here"). It arrives stopped, and the original isn't touched. "Copy setup" instead starts a fresh run from the same prompts
- rename a run and keep free-form notes on it (Notes tab). These belong to the operators, not the run: the agent never sees them. They are kept in `data/run-notes.json` of this checkout (`control-room/lib/run-notes.ts`); keep them somewhere shared if several operators use several control rooms
- see every run's mail in one place (sidebar → Mail), filtered by what needs your reply or what the agent hasn't read, with a badge counting conversations waiting for you
- see when every run sleeps and wakes on one timeline (home → Wake timeline), to plan who is on call when
