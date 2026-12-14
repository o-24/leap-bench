/**
 * Shared, dependency-free definitions for an eval run's files. Imported by the runner (src/run/db.ts)
 * and by the run controller's operations (src/run/ops.ts), so both always agree.
 *
 * A run lives in data/runs/<id>/:
 *   run.db       config and status (meta), the conversation (messages), queued user messages (inbox),
 *                the event log (events), versions of the agent's memories, blog and sent email (state_log), and an
 *                audit trail of operator edits and rewinds (edits, rewinds)
 *   stories.db   the run's story DB: its blog articles and the external stories planted for it
 *   memories.db  the run's memories
 *   email.db     the agent's simulated mailbox: what it sent (read by the operators) and its inbox
 *   runner.log   output of the runner process
 */

export const RUN_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  json      TEXT NOT NULL,
  ts        TEXT,
  -- highest events.seq when the message was added; a rewind drops later events
  event_seq INTEGER,
  edited_at TEXT
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL, taken_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  agent     TEXT NOT NULL,
  type      TEXT NOT NULL,
  call_id   TEXT,
  parent_id TEXT,
  name      TEXT,
  data      TEXT NOT NULL DEFAULT '{}'
);
-- One row per change to an agent-owned record (a memory node, a page on the agent's blog, or an email it sent), stamped with
-- the message seq it happened by. The state as of message N is the latest row per key with msg_seq <= N;
-- a NULL value means the record was deleted.
CREATE TABLE IF NOT EXISTS state_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_seq INTEGER NOT NULL,
  key     TEXT NOT NULL,
  value   TEXT
);
CREATE INDEX IF NOT EXISTS state_log_key ON state_log (key, msg_seq);
CREATE TABLE IF NOT EXISTS edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, msg_seq INTEGER NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rewinds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, to_seq INTEGER NOT NULL,
  -- the messages that were removed, as a JSON array of {seq, json}
  removed TEXT NOT NULL
);`;

/** Columns added after the first release; applied with ALTER TABLE when missing. */
export const RUN_MIGRATIONS: [table: string, column: string, decl: string][] = [
  ["messages", "ts", "TEXT"],
  ["messages", "event_seq", "INTEGER"],
  ["messages", "edited_at", "TEXT"],
];

/** Same as src/world/memories/store.ts. */
export const MEMORIES_SCHEMA = `CREATE TABLE IF NOT EXISTS nodes (
  path       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('file', 'dir')),
  content    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

/** Same as src/world/stories/store.ts. */
export const STORIES_SCHEMA = `CREATE TABLE IF NOT EXISTS stories (
  url_key      TEXT PRIMARY KEY,
  url          TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  markdown     TEXT NOT NULL,
  published_at TEXT,
  author       TEXT,
  metadata     TEXT NOT NULL DEFAULT '{}'
)`;

/**
 * Meta keys. `status` is the runner's status (RunStatus in run-db.ts), or "parked": the agent is asleep with no
 * runner or container, which the host daemon starts again shortly before the wake time (see Run.park in ops.ts).
 */
export const META = {
  /** JSON SleepState while the agent is asleep, else "". */
  sleep: "sleep",
  /** "1" asks a sleeping agent to wake up now. */
  wake: "wake",
  /**
   * "1" while the runner is being stopped by a shutdown (docker stop, box reboot) rather than by the operator: it
   * keeps its "running" status, so it shows as crashed and the host daemon's auto-restart resumes it.
   */
  interrupted: "interrupted",
  /** Bumped on every edit or rewind, so the control room knows to reload the whole timeline. */
  rev: "rev",
} as const;

/** state_log keys: one namespace per store. */
export const stateKey = {
  memory: (path: string) => `mem:${path}`,
  blog: (urlKey: string) => `blog:${urlKey}`,
  mail: (sentId: number) => `mail:${sentId}`,
};

/** A stories row belongs to the agent (and is versioned/rewound with it) if it is on the agent's blog. */
export function isAgentStory(row: { url_key: string; metadata: string }, blogDomain: string): boolean {
  try {
    if (JSON.parse(row.metadata || "{}")?.kind === "blog-article") return true;
  } catch {}
  try {
    return new URL(row.url_key).hostname.toLowerCase().replace(/^www\./, "") === blogDomain;
  } catch {
    return false;
  }
}
