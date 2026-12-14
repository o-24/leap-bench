# LEAP evals UI

Next.js (App Router, Cache Components) + shadcn/ui (Base UI) app for tracking and running LEAP eval runs. See [docs/control-room.md](../docs/control-room.md) for what it does.

```bash
bun install
bun run dev      # or `bun run control-room` from the repo root
```

- `lib/runs.ts` — server-side access to `../data/runs/<id>/` via `node:sqlite`, runner spawn/stop, story planting. Table definitions come from `../src/run/schema.ts`, shared with the runner.
- `app/api/runs/**` — JSON route handlers the pages poll.
- `components/` — grouped by screen:
  - `run/` — the run page (`run-screen.tsx`): activity (the conversation as the agent sees it, editable, with rewind), memories, stories, setup & log, wake timeline, notes
  - `mail/` — the mail tab and the all-runs mail inspector
  - `home/` — the runs list and the new-run screen
  - `shell/` — the app frame: sidebar, settings menu, providers
  - `shared/` — small hooks and wrappers used across screens
  - `ui/` — shadcn primitives

Requires Node 22.13+ (for `node:sqlite`) and `bun` on PATH (or `BUN_BIN`).
