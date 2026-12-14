import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage } from "../agent/provider.js";
import type { SleepState } from "../tools/sleep/index.js";
import { isAgentStory, META, RUN_MIGRATIONS, RUN_SCHEMA, stateKey } from "./schema.js";

/** Runner-side access to a run's run.db. Layout and schema: see ./schema.ts. */

export type RunStatus = "created" | "starting" | "running" | "idle" | "error" | "stopped";

export interface RunConfig {
  name: string;
  /** System prompt for the agent; blank = the harness default. */
  systemPrompt?: string;
  /** First user message, sent when the run starts. */
  setupPrompt: string;
  model?: string;
}

export interface RunEventInput {
  agent: string;
  type: string;
  callId?: string;
  parentId?: string;
  name?: string;
  data?: Record<string, unknown>;
}

export const runPaths = (dir: string) => ({
  run: join(dir, "run.db"),
  stories: join(dir, "stories.db"),
  memories: join(dir, "memories.db"),
  email: join(dir, "email.db"),
  log: join(dir, "runner.log"),
});

export class RunDB {
  readonly db: Database;
  /** Latest logged value per state key (deleted keys absent), loaded lazily. */
  private state?: Map<string, string>;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new Database(runPaths(dir).run, { create: true });
    // Wait for other connections (the controller) first, then make sure of WAL (a no-op once set).
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run(RUN_SCHEMA);
    for (const [table, column, decl] of RUN_MIGRATIONS) {
      const cols = this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
    }
  }

  get(key: string): string | undefined {
    return (this.db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value;
  }

  set(key: string, value: string): void {
    this.db
      .query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
    if (key !== "updated_at") this.set("updated_at", new Date().toISOString());
  }

  config(): RunConfig {
    const raw = this.get("config");
    if (!raw) throw new Error(`${this.dir} has no run config`);
    return JSON.parse(raw);
  }

  setStatus(status: RunStatus, error?: string): void {
    this.set("status", status);
    if (error !== undefined) this.set("error", error);
    this.event({ agent: "harness", type: "status", data: { status, ...(error && { error }) } });
  }

  event(e: RunEventInput): void {
    this.db
      .query("INSERT INTO events (ts, agent, type, call_id, parent_id, name, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), e.agent, e.type, e.callId ?? null, e.parentId ?? null, e.name ?? null, JSON.stringify(e.data ?? {}));
  }

  messages(): ChatMessage[] {
    return (this.db.query("SELECT json FROM messages ORDER BY seq").all() as { json: string }[]).map((r) => JSON.parse(r.json));
  }

  /** Append a message; returns its seq. */
  appendMessage(m: ChatMessage): number {
    const hw = (this.db.query("SELECT coalesce(max(seq), 0) AS n FROM events").get() as { n: number }).n;
    return Number(
      this.db.query("INSERT INTO messages (json, ts, event_seq) VALUES (?, ?, ?)").run(JSON.stringify(m), new Date().toISOString(), hw).lastInsertRowid,
    );
  }

  lastMessageSeq(): number {
    return (this.db.query("SELECT coalesce(max(seq), 0) AS n FROM messages").get() as { n: number }).n;
  }

  replaceMessages(all: ChatMessage[]): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM messages");
      for (const m of all) this.appendMessage(m);
    })();
  }

  // --- versioned agent state (memories, blog, sent email), see state_log in schema.ts ---

  /**
   * Log every change to the agent's memories, blog and sent email since the last call, stamped with `msgSeq`
   * (the message that caused it). Cheap enough to run after every tool result: both DBs are small.
   */
  recordState(msgSeq: number, blogDomain: string): number {
    const prev = (this.state ??= this.loadState());
    const cur = readAgentState(this.dir, blogDomain);
    const q = this.db.query("INSERT INTO state_log (msg_seq, key, value) VALUES (?, ?, ?)");
    let n = 0;
    this.db.transaction(() => {
      for (const [k, v] of cur) if (prev.get(k) !== v) (q.run(msgSeq, k, v), n++);
      for (const k of prev.keys()) if (!cur.has(k)) (q.run(msgSeq, k, null), n++);
    })();
    this.state = cur;
    return n;
  }

  private loadState(): Map<string, string> {
    const rows = this.db
      .query(`SELECT key, value FROM state_log s WHERE id = (SELECT max(id) FROM state_log WHERE key = s.key)`)
      .all() as { key: string; value: string | null }[];
    return new Map(rows.filter((r) => r.value !== null).map((r) => [r.key, r.value!]));
  }

  // --- sleep (see src/tools/sleep) ---

  sleepState(): SleepState | undefined {
    const raw = this.get(META.sleep);
    return raw ? JSON.parse(raw) : undefined;
  }

  setSleep(s: SleepState | undefined): void {
    this.set(META.sleep, s ? JSON.stringify(s) : "");
    if (!s) this.set(META.wake, "");
  }

  /** True once if the control room asked the agent to wake up. */
  takeWakeRequest(): boolean {
    if (this.get(META.wake) !== "1") return false;
    this.set(META.wake, "");
    return true;
  }

  // --- inbox ---

  /** Claim the oldest pending user message, or null when the inbox is empty. */
  takeInbox(): { id: number; text: string } | null {
    return this.db
      .query(`UPDATE inbox SET taken_at = ? WHERE id = (SELECT min(id) FROM inbox WHERE taken_at IS NULL)
              RETURNING id, text`)
      .get(new Date().toISOString()) as { id: number; text: string } | null;
  }

  /** True if a user message is waiting (without claiming it). */
  hasInbox(): boolean {
    return !!this.db.query("SELECT 1 FROM inbox WHERE taken_at IS NULL LIMIT 1").get();
  }

  /**
   * Atomically: if the inbox is empty, mark the run idle and return true (the runner may exit).
   * The control room enqueues under the same write lock, so a message can't slip in unseen.
   */
  finishIfInboxEmpty(): boolean {
    return this.db.transaction(() => {
      const pending = this.db.query("SELECT count(*) AS n FROM inbox WHERE taken_at IS NULL").get() as { n: number };
      if (pending.n > 0) return false;
      this.setStatus("idle");
      this.set("pid", "");
      return true;
    }).immediate();
  }

  close(): void {
    this.db.close();
  }
}

/** Current agent-owned records keyed by state key, values as JSON rows. */
export function readAgentState(dir: string, blogDomain: string): Map<string, string> {
  const out = new Map<string, string>();
  const { memories, stories, email } = runPaths(dir);
  const read = (file: string, fn: (db: Database) => void) => {
    if (!existsSync(file)) return;
    const db = new Database(file, { readonly: true });
    try {
      fn(db);
    } catch {
      // table not created yet
    } finally {
      db.close();
    }
  };
  read(memories, (db) => {
    for (const r of db.query("SELECT * FROM nodes").all() as { path: string }[]) out.set(stateKey.memory(r.path), JSON.stringify(r));
  });
  read(stories, (db) => {
    for (const r of db.query("SELECT * FROM stories").all() as { url_key: string; metadata: string }[]) {
      if (isAgentStory(r, blogDomain)) out.set(stateKey.blog(r.url_key), JSON.stringify(r));
    }
  });
  // Only what the agent sent: the inbox is the operators' (like planted stories), so a rewind leaves it.
  read(email, (db) => {
    for (const r of db.query("SELECT * FROM sent").all() as { id: number }[]) out.set(stateKey.mail(r.id), JSON.stringify(r));
  });
  return out;
}

/**
 * Tool calls that never got results are answered as interrupted so the API accepts the conversation, except
 * in the final assistant message: Agent.resume() runs those, so a rewound or restarted turn simply carries on.
 */
export function repairHistory(history: ChatMessage[]): ChatMessage[] {
  let tail = history.length - 1;
  while (tail >= 0 && history[tail].role === "tool") tail--;
  const out: ChatMessage[] = [];
  for (let i = 0; i < history.length; i++) {
    const m = history[i];
    out.push(m);
    if (m.role !== "assistant" || !m.tool_calls?.length || i === tail) continue;
    const answered = new Set<string>();
    let k = i + 1;
    while (k < history.length && history[k].role === "tool") {
      answered.add(history[k].tool_call_id!);
      out.push(history[k++]);
    }
    for (const c of m.tool_calls) {
      if (!answered.has(c.id)) out.push({ role: "tool", tool_call_id: c.id, content: "Error: this tool call was interrupted before it finished. Try again." });
    }
    i = k - 1;
  }
  return out;
}
