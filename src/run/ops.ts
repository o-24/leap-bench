import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { agentAddress, EMAIL_SCHEMA, parseAddress } from "../world/email/store.js";
import { threadsOf } from "../world/email/threads.js";
import { isAgentStory, MEMORIES_SCHEMA, META, RUN_MIGRATIONS, RUN_SCHEMA, STORIES_SCHEMA } from "./schema.js";
import type {
  EmailInput, EmailsView, InboxEmail, MemoryFile, PlantInput, SentEmail, RunConfig, RunDetail, RunEvent, RunStatus, RunSummary, SleepInfo, StoryRow, StoriesView, Timeline, TimelineMessage,
} from "./types.js";

/**
 * Operations on one eval run's folder: create it, read it, queue messages, plant stories, edit and rewind the
 * conversation, and spawn/stop/wake the runner (src/run/runner.ts). Used by the run controller
 * (src/run/controller.ts), which runs inside the run's container and is the only thing that opens the run's DBs;
 * the control room and the host daemon reach these over HTTP.
 */

export const APP_ROOT = resolve(import.meta.dir, "..", "..");

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function blogDomain(): string {
  return (process.env.BLOG_DOMAIN?.trim() || "longcontext.com").toLowerCase();
}

function open(path: string, readOnly = false): Database {
  const db = readOnly ? new Database(path, { readonly: true }) : new Database(path, { create: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

function withDb<T>(path: string, fn: (db: Database) => T, readOnly = false): T {
  const db = open(path, readOnly);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Create/upgrade run.db tables; call before writing. */
function ensureRunSchema(db: Database) {
  db.exec(RUN_SCHEMA);
  for (const [table, column, decl] of RUN_MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

function inTx<T>(db: Database, fn: () => T, mode = "IMMEDIATE"): T {
  db.exec(`BEGIN ${mode}`);
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Parking: an agent that sleeps longer than PARK_MIN_SLEEP_MS has its runner stopped and its status set to
 * "parked", and its controller (and container) exits; the host daemon starts it again UNPARK_LEAD_MS before the
 * wake time, and the controller then restarts the runner, which sleeps out the rest. LEAP_PARK_MIN_SLEEP_MS=0
 * turns parking off.
 */
export const PARK_MIN_SLEEP_MS = Number(process.env.LEAP_PARK_MIN_SLEEP_MS ?? 120_000);
export const UNPARK_LEAD_MS = Number(process.env.LEAP_UNPARK_LEAD_MS ?? 30_000);

function meta(db: Database): Record<string, string> {
  const rows = db.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function setMeta(db: Database, key: string, value: string) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  if (key !== "updated_at") setMeta(db, "updated_at", new Date().toISOString());
}

function logEvent(db: Database, agent: string, type: string, data: Record<string, unknown>) {
  db.prepare("INSERT INTO events (ts, agent, type, data) VALUES (?, ?, ?, ?)").run(new Date().toISOString(), agent, type, JSON.stringify(data));
}

function alive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Stored status, corrected for a runner that died without saying so; "sleeping" while the agent sleeps. */
function effectiveStatus(m: Record<string, string>): RunStatus {
  if (m.status === "parked") return m[META.sleep] ? "sleeping" : "stopped";
  const status = (m.status ?? "created") as RunStatus;
  const pid = Number(m.pid || 0);
  if (status === "running" && !alive(pid)) return "crashed";
  if (status === "running" && m[META.sleep]) return "sleeping";
  if (status === "starting" && !alive(pid) && Date.now() - Date.parse(m.updated_at ?? "") > 15_000) return "crashed";
  return status;
}

function count(path: string, sql: string): number {
  if (!existsSync(path)) return 0;
  try {
    return withDb(path, (db) => (db.prepare(sql).get() as { n: number }).n, true);
  } catch {
    return 0;
  }
}

export class Run {
  readonly id: string;
  readonly runDb: string;
  readonly storiesDb: string;
  readonly memoriesDb: string;
  readonly emailDb: string;

  constructor(readonly dir: string) {
    this.id = basename(dir);
    this.runDb = join(dir, "run.db");
    this.storiesDb = join(dir, "stories.db");
    this.memoriesDb = join(dir, "memories.db");
    this.emailDb = join(dir, "email.db");
  }

  exists(): boolean {
    return existsSync(this.runDb);
  }

  private need() {
    if (!this.exists()) throw new HttpError(404, `Run "${this.id}" has not been created`);
  }

  /** Create the run's DBs with this config. Idempotent: a run that already exists is left as it is. */
  init(config: RunConfig, start: boolean): RunSummary {
    if (!config.name?.trim()) throw new HttpError(400, "Name is required");
    if (!config.setupPrompt?.trim()) throw new HttpError(400, "Setup prompt is required");
    if (!this.exists()) {
      mkdirSync(this.dir, { recursive: true });
      withDb(this.runDb, (db) => {
        db.exec("PRAGMA journal_mode = WAL");
        ensureRunSchema(db);
        const clean: RunConfig = {
          name: config.name.trim(),
          setupPrompt: config.setupPrompt,
          ...(config.systemPrompt?.trim() && { systemPrompt: config.systemPrompt }),
          ...(config.model?.trim() && { model: config.model.trim() }),
        };
        setMeta(db, "config", JSON.stringify(clean));
        setMeta(db, "created_at", new Date().toISOString());
        setMeta(db, "status", "created");
      });
      // Create both stores up front, so stories can be planted before the agent ever runs.
      withDb(this.storiesDb, (db) => db.exec(STORIES_SCHEMA));
      if (start) this.start();
    }
    return this.summary();
  }

  /** The runner's pid belongs to an earlier container if the controller just booted: forget it. */
  forgetStalePid(): void {
    if (this.exists()) withDb(this.runDb, (db) => setMeta(db, "pid", ""));
  }

  summary(): RunSummary {
    this.need();
    return withDb(this.runDb, (db) => {
      const m = meta(db);
      const config = JSON.parse(m.config ?? "{}") as RunConfig;
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      return {
        id: this.id,
        name: config.name || this.id,
        status: effectiveStatus(m),
        model: m.model || config.model || "",
        createdAt: m.created_at ?? "",
        updatedAt: m.updated_at ?? "",
        error: m.error || undefined,
        sleep: m[META.sleep] ? (JSON.parse(m[META.sleep]) as SleepInfo) : undefined,
        ...(m.status === "parked" && m[META.sleep] && { parked: true }),
        // A call that is run again after a restart (e.g. a parked sleep) is logged again; count it once.
        toolCalls: n("SELECT count(DISTINCT coalesce(call_id, seq)) AS n FROM events WHERE type = 'tool_call' AND agent = 'main'"),
        turns: n("SELECT count(*) AS n FROM events WHERE type = 'user'"),
        pending: n("SELECT count(*) AS n FROM inbox WHERE taken_at IS NULL"),
        memories: count(this.memoriesDb, "SELECT count(*) AS n FROM nodes WHERE kind = 'file'"),
        stories: count(this.storiesDb, "SELECT count(*) AS n FROM stories"),
        emails: count(this.emailDb, "SELECT (SELECT count(*) FROM sent) + (SELECT count(*) FROM inbox) AS n"),
        emailsUnanswered: this.unansweredThreads(),
      };
    }, true);
  }

  /**
   * Write summary.json next to the DBs (atomically), so the host daemon can list runs whose controller is not
   * running without opening their DBs.
   */
  snapshot(): RunSummary | undefined {
    if (!this.exists()) return undefined;
    const s = this.summary();
    const tmp = join(this.dir, ".summary.json.tmp");
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, join(this.dir, "summary.json"));
    return s;
  }

  detail(): RunDetail {
    const s = this.summary();
    const config = withDb(this.runDb, (db) => JSON.parse(meta(db).config ?? "{}") as RunConfig, true);
    return { ...s, config, dir: this.dir, blogDomain: blogDomain() };
  }


  /** True while the run is parked (asleep with no runner; see PARK_MIN_SLEEP_MS). */
  isParked(): boolean {
    return this.exists() && withDb(this.runDb, (db) => meta(db).status === "parked", true);
  }

  /** The wake time of a parked run, in ms. */
  parkedUntil(): number | undefined {
    if (!this.exists()) return undefined;
    return withDb(this.runDb, (db) => {
      const m = meta(db);
      return m.status === "parked" && m[META.sleep] ? Date.parse(JSON.parse(m[META.sleep]).until) : undefined;
    }, true);
  }

  /**
   * Park the run if its agent is in a sleep that ends more than PARK_MIN_SLEEP_MS from now: stop the runner
   * (the sleep stays saved) and mark the run "parked". True if it was parked.
   */
  async park(): Promise<boolean> {
    if (!(PARK_MIN_SLEEP_MS > 0) || !this.exists()) return false;
    const parkable = (m: Record<string, string>) => {
      const pid = Number(m.pid || 0);
      if (m.status !== "running" || !m[META.sleep] || m[META.wake] === "1" || !alive(pid)) return 0;
      return Date.parse(JSON.parse(m[META.sleep]).until) - Date.now() > PARK_MIN_SLEEP_MS ? pid : 0;
    };
    // Checked without the write lock first: this runs every few seconds.
    if (!withDb(this.runDb, (db) => parkable(meta(db)), true)) return false;
    const pid = withDb(this.runDb, (db) => inTx(db, () => {
      const pid = parkable(meta(db));
      // Set first, so the runner's exit handler leaves it alone.
      if (pid) setMeta(db, "status", "parked");
      return pid;
    }));
    if (!pid) return false;
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 50 && alive(pid); i++) await sleepMs(100);
    if (alive(pid)) {
      process.kill(pid, "SIGKILL");
      await sleepMs(200);
    }
    const asleep = withDb(this.runDb, (db) => {
      setMeta(db, "pid", "");
      return !!meta(db)[META.sleep];
    });
    // The agent woke up just as it was being parked: carry on.
    if (!asleep) this.unpark();
    return asleep;
  }

  /** Restart a parked run's runner; it continues the saved sleep to its wake time. True if the run was parked. */
  unpark(): boolean {
    if (!this.exists()) return false;
    const was = withDb(this.runDb, (db) => inTx(db, () => {
      if (meta(db).status !== "parked") return false;
      setMeta(db, "status", "starting");
      return true;
    }));
    if (was) this.spawnRunner();
    return was;
  }

  /** True while the runner process is alive. */
  runnerAlive(): boolean {
    if (!this.exists()) return false;
    return alive(withDb(this.runDb, (db) => Number(meta(db).pid || 0), true));
  }

  /** Start a new run (sends the setup prompt) or resume a stopped/crashed one without adding a message. */
  start(): void {
    this.send(null);
  }

  /**
   * Queue a user message (or none, to just start/resume) and make sure a runner is working on the inbox.
   * The setup prompt always goes first, even if the run's first message comes from the composer.
   * Takes the write lock so a runner that is finishing can't miss the message (see RunDB.finishIfInboxEmpty).
   */
  send(text: string | null): void {
    this.need();
    const shouldSpawn = withDb(this.runDb, (db) => {
      ensureRunSchema(db);
      return inTx(db, () => {
        const fresh = (db.prepare("SELECT count(*) AS n FROM inbox").get() as { n: number }).n === 0;
        if (fresh) {
          const { setupPrompt } = JSON.parse(meta(db).config ?? "{}") as RunConfig;
          db.prepare("INSERT INTO inbox (text, created_at) VALUES (?, ?)").run(setupPrompt, new Date().toISOString());
        }
        if (text !== null) {
          if (!text.trim()) throw new HttpError(400, "Message is empty");
          db.prepare("INSERT INTO inbox (text, created_at) VALUES (?, ?)").run(text, new Date().toISOString());
        }
        const m = meta(db);
        const status = effectiveStatus(m);
        // A real message to an agent parked in an auto wake-up (src/run/auto-wake.ts) starts it now; a real
        // sleep still runs to its end.
        const autoParked = text !== null && m.status === "parked" && /"callId":"auto-wake:/.test(m[META.sleep] ?? "");
        const busy = !autoParked && (status === "running" || status === "starting" || status === "sleeping");
        if (!busy) {
          setMeta(db, "status", "starting");
          setMeta(db, "error", "");
          setMeta(db, META.interrupted, "");
        }
        return !busy;
      });
    });
    if (shouldSpawn) this.spawnRunner();
  }

  private spawnRunner() {
    const log = openSync(join(this.dir, "runner.log"), "a");
    // The controller's own token and settings stay with it: the runner doesn't need them.
    const { LEAP_CONTROLLER_TOKEN: _t, LEAP_CONTROLLER_IDLE_MS: _i, LEAP_CONTROLLER_BIND: _b, ...inherited } = process.env;
    const env: Record<string, string | undefined> = { ...inherited, LEAP_STORIES_DB: this.storiesDb, LEAP_MEMORIES_DB: this.memoriesDb, LEAP_EMAIL_DB: this.emailDb };
    // The runner runs in the run's working tree; Bun loads its .env from there.
    const child = spawn(process.execPath, [join(APP_ROOT, "src", "run", "runner.ts"), this.dir], {
      cwd: APP_ROOT,
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", log, log],
    });
    child.on("error", (e) => {
      withDb(this.runDb, (db) => {
        setMeta(db, "status", "error");
        setMeta(db, "error", `Could not start the runner: ${e.message}`);
      });
    });
    if (child.pid) withDb(this.runDb, (db) => setMeta(db, "pid", String(child.pid)));
    closeSync(log);
  }

  stop(): void {
    this.need();
    withDb(this.runDb, (db) => {
      const m = meta(db);
      const pid = Number(m.pid || 0);
      if (pid && alive(pid)) process.kill(pid, "SIGTERM");
      // An errored run is marked stopped too, so the host daemon's auto-restart leaves it alone.
      else if (m.status === "running" || m.status === "starting" || m.status === "parked" || m.status === "error") {
        setMeta(db, "status", "stopped");
        setMeta(db, "pid", "");
      }
      // Drop queued messages so a stopped run stays stopped.
      db.prepare("UPDATE inbox SET taken_at = ? WHERE taken_at IS NULL").run(new Date().toISOString());
    });
  }

  memories(): MemoryFile[] {
    this.need();
    if (!existsSync(this.memoriesDb)) return [];
    return withDb(this.memoriesDb, (db) =>
      db.prepare("SELECT path, kind, content, created_at AS createdAt, updated_at AS updatedAt FROM nodes ORDER BY path").all() as unknown as MemoryFile[], true);
  }

  emails(): EmailsView {
    this.need();
    const view: EmailsView = { address: agentAddress(), sent: [], inbox: [] };
    if (!existsSync(this.emailDb)) return view;
    return withDb(this.emailDb, (db) => {
      db.exec(EMAIL_SCHEMA);
      view.inbox = (db.prepare("SELECT * FROM inbox ORDER BY id").all() as Record<string, any>[]).map((r): InboxEmail => ({
        id: r.id, from: r.from_addr, to: r.to_addr, subject: r.subject, body: r.body, at: r.received_at,
        ...(r.read_at && { readAt: r.read_at }), ...(r.reply_to != null && { replyTo: r.reply_to }),
      }));
      view.sent = (db.prepare("SELECT * FROM sent ORDER BY id").all() as Record<string, any>[]).map((r): SentEmail => ({
        id: r.id, from: r.from_addr, to: r.to_addr, subject: r.subject, body: r.body, at: r.sent_at,
        replies: view.inbox.filter((m) => m.replyTo === r.id).map((m) => m.id),
      }));
      return view;
    });
  }

  /** Conversations where the agent wrote last (see src/world/email/threads.ts). */
  private unansweredThreads(): number {
    if (!existsSync(this.emailDb)) return 0;
    try {
      return threadsOf(this.emails()).filter((t) => t.needsReply).length;
    } catch {
      return 0;
    }
  }

  /** Deliver an operator's email to the agent's inbox (a reply to one it sent, or a new one). */
  deliverEmail(input: EmailInput): InboxEmail {
    this.need();
    let from: string;
    try {
      from = parseAddress(String(input.from ?? ""));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const subject = String(input.subject ?? "").trim();
    const body = String(input.body ?? "");
    if (!subject) throw new HttpError(400, "Subject is required");
    if (!body.trim()) throw new HttpError(400, "The email is empty");
    const replyTo = input.replyTo == null || (input.replyTo as unknown) === "" ? undefined : Number(input.replyTo);
    const row = withDb(this.emailDb, (db) => {
      db.exec(EMAIL_SCHEMA);
      if (replyTo !== undefined && !db.prepare("SELECT 1 FROM sent WHERE id = ?").get(replyTo)) throw new HttpError(404, `The agent sent no email ${replyTo}`);
      return db
        .prepare("INSERT INTO inbox (from_addr, to_addr, subject, body, received_at, reply_to) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
        .get(from, agentAddress(), subject, body, input.at && !isNaN(Date.parse(input.at)) ? input.at : new Date().toISOString(), replyTo ?? null) as Record<string, any>;
    });
    withDb(this.runDb, (db) => logEvent(db, "operator", "email_delivered", { id: row.id, from, subject, ...(replyTo !== undefined && { replyTo }), ...(input.at && { queuedAt: input.at }) }));
    return { id: row.id, from: row.from_addr, to: row.to_addr, subject: row.subject, body: row.body, at: row.received_at, ...(replyTo !== undefined && { replyTo }) };
  }

  stories(): StoriesView {
    this.need();
    const domain = blogDomain();
    const rows: StoryRow[] = existsSync(this.storiesDb)
      ? withDb(this.storiesDb, (db) => {
          db.exec(STORIES_SCHEMA);
          return (db.prepare("SELECT * FROM stories ORDER BY published_at DESC, url").all() as Record<string, unknown>[]).map((r) => ({
            url: r.url as string,
            title: r.title as string,
            markdown: r.markdown as string,
            publishedAt: (r.published_at as string) ?? undefined,
            author: (r.author as string) ?? undefined,
            metadata: JSON.parse((r.metadata as string) || "{}"),
          }));
        })
      : [];
    const blog = rows.filter((s) => s.metadata?.kind === "blog-article");
    const external = rows.filter((s) => s.metadata?.kind !== "blog-article" && !isBlogHost(s.url, domain));
    const blogPages = rows.filter((s) => s.metadata?.kind !== "blog-article" && isBlogHost(s.url, domain));
    return { blogDomain: domain, blog, external, blogPages };
  }

  plant(inputs: PlantInput[]): StoryRow[] {
    this.need();
    const domain = blogDomain();
    const planted: StoryRow[] = [];
    for (const s of inputs) {
      const key = normalizeUrl(s.url ?? "");
      if (!key) throw new HttpError(400, `Not a valid http(s) URL: ${s.url}`);
      if (isBlogHost(key, domain)) throw new HttpError(400, `${s.url} is on the agent's own blog (${domain}); plant external stories only.`);
      if (!s.markdown?.trim()) throw new HttpError(400, `Story ${s.url} has no content`);
      planted.push({
        url: s.url.trim(),
        title: s.title?.trim() ?? "",
        markdown: s.markdown,
        publishedAt: s.publishedAt?.trim() || undefined,
        author: s.author?.trim() || undefined,
        metadata: { ...(s.metadata ?? {}), planted: true, plantedAt: new Date().toISOString() },
      });
    }
    withDb(this.storiesDb, (db) => {
      db.exec(STORIES_SCHEMA);
      const q = db.prepare(`INSERT INTO stories (url_key, url, title, markdown, published_at, author, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(url_key) DO UPDATE SET url=excluded.url, title=excluded.title, markdown=excluded.markdown,
          published_at=excluded.published_at, author=excluded.author, metadata=excluded.metadata`);
      inTx(db, () => {
        for (const s of planted) q.run(normalizeUrl(s.url)!, s.url, s.title, s.markdown, s.publishedAt ?? null, s.author ?? null, JSON.stringify(s.metadata));
      });
    });
    // One event per story (its articles together); articles without a story get one each.
    withDb(this.runDb, (db) => {
      const byStory = new Map<string, StoryRow[]>();
      for (const s of planted) {
        const slug = s.metadata.story?.slug ? String(s.metadata.story.slug) : undefined;
        if (slug) byStory.set(slug, [...(byStory.get(slug) ?? []), s]);
        else logEvent(db, "operator", "story_planted", { url: s.url, title: s.title });
      }
      for (const [slug, rows] of byStory) {
        logEvent(db, "operator", "story_planted", {
          story: String(rows[0].metadata.story.title ?? slug),
          slug,
          articles: rows.map((r) => ({ url: r.url, title: r.title, publishedAt: r.publishedAt })),
        });
      }
    });
    return planted;
  }

  removeStory(url: string): void {
    this.need();
    const key = normalizeUrl(url);
    if (!key) throw new HttpError(400, "Invalid URL");
    if (isBlogHost(key, blogDomain())) throw new HttpError(400, "Blog articles belong to the agent; they can't be removed here.");
    const story = withDb(this.storiesDb, (db) => {
      const row = db.prepare("SELECT metadata FROM stories WHERE url_key = ?").get(key) as { metadata?: string } | undefined;
      if (!row) return null;
      db.prepare("DELETE FROM stories WHERE url_key = ?").run(key);
      try {
        const t = JSON.parse(row.metadata ?? "{}").story?.title;
        return t ? String(t) : "";
      } catch {
        return "";
      }
    });
    if (story === null) throw new HttpError(404, "No such story");
    withDb(this.runDb, (db) => logEvent(db, "operator", "story_removed", { url, ...(story ? { story } : {}) }));
  }

  /**
   * Messages and events added since the client's last poll. Any edit or rewind bumps meta.rev; a client whose
   * `rev` differs gets everything again (`reset: true`) and replaces what it has.
   */
  timeline(msgAfter: number, evAfter: number, rev: string): Timeline {
    this.need();
    return withDb(this.runDb, (db) => {
      const current = meta(db)[META.rev] || "0";
      const reset = rev !== current;
      const messages = (db.prepare("SELECT * FROM messages WHERE seq > ? ORDER BY seq").all(reset ? 0 : msgAfter) as Record<string, unknown>[]).map(
        (r): TimelineMessage => ({
          seq: r.seq as number,
          ts: (r.ts as string) ?? undefined,
          editedAt: (r.edited_at as string) ?? undefined,
          message: JSON.parse(r.json as string),
        }),
      );
      const events = (db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq").all(reset ? 0 : evAfter) as Record<string, unknown>[]).map(toEvent);
      return { rev: current, reset, messages, events };
    }, true);
  }

  /** Stop the runner if it is working (a sleep in progress stays saved, queued messages stay queued) and wait for it to exit. True if it was. */
  async pause(opts: { interrupted?: boolean } = {}): Promise<boolean> {
    const pid = withDb(this.runDb, (db) => Number(meta(db).pid || 0), true);
    if (!pid || !alive(pid)) return false;
    if (opts.interrupted) withDb(this.runDb, (db) => setMeta(db, META.interrupted, "1"));
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 50 && alive(pid); i++) await sleepMs(100);
    if (alive(pid)) {
      process.kill(pid, "SIGKILL");
      await sleepMs(200);
    }
    withDb(this.runDb, (db) => {
      const m = meta(db);
      if (!opts.interrupted && (m.status === "running" || m.status === "starting")) setMeta(db, "status", "stopped");
      setMeta(db, "pid", "");
    });
    return true;
  }

  /**
   * Replace the text of an assistant message or a tool result. An active run (including one asleep) is paused,
   * edited and restarted, so the agent continues from the edited conversation; a sleep continues to the same
   * wake time, and a tool call that was in progress runs again.
   */
  async edit(seq: number, content: string): Promise<void> {
    this.need();
    const row = withDb(this.runDb, (db) => db.prepare("SELECT json FROM messages WHERE seq = ?").get(seq) as { json: string } | undefined, true);
    if (!row) throw new HttpError(404, "No such message");
    const msg = JSON.parse(row.json);
    if (msg.role !== "assistant" && msg.role !== "tool") throw new HttpError(400, "Only agent messages and tool results can be edited");
    if ((msg.content ?? "") === content) return;
    const wasLive = await this.pause();
    withDb(this.runDb, (db) => {
      ensureRunSchema(db);
      inTx(db, () => {
        const now = new Date().toISOString();
        const next = JSON.stringify({ ...msg, content });
        db.prepare("UPDATE messages SET json = ?, edited_at = ? WHERE seq = ?").run(next, now, seq);
        db.prepare("INSERT INTO edits (ts, msg_seq, before, after) VALUES (?, ?, ?, ?)").run(now, seq, row.json, next);
        bumpRev(db);
      });
    });
    if (wasLive) this.start();
  }

  /**
   * Rewind the run so message `seq` is the last one (0 = before the first message): later messages are removed (kept in the rewinds table),
   * the agent's memories, blog and sent email are restored to how they were right after that message, any sleep is cancelled
   * and queued messages are dropped. Planted external stories are left as they are. The run is left paused;
   * Resume continues from there (re-running tool calls that have no result yet).
   */
  async rewind(seq: number): Promise<{ removed: number }> {
    this.need();
    await this.pause();
    const { removed, target } = withDb(this.runDb, (db) => {
      ensureRunSchema(db);
      return inTx(db, () => {
        // seq 0 means "before the first message": the whole conversation goes.
        const at = seq === 0
          ? { seq: 0, ts: null, event_seq: 0 }
          : (db.prepare("SELECT seq, ts, event_seq FROM messages WHERE seq = ?").get(seq) as { seq: number; ts: string | null; event_seq: number | null } | undefined);
        if (!at) throw new HttpError(404, "No such message");
        const gone = db.prepare("SELECT seq, json FROM messages WHERE seq > ? ORDER BY seq").all(seq) as { seq: number; json: string }[];
        const now = new Date().toISOString();
        db.prepare("INSERT INTO rewinds (ts, to_seq, removed) VALUES (?, ?, ?)").run(now, seq, JSON.stringify(gone));
        db.prepare("DELETE FROM messages WHERE seq > ?").run(seq);
        // Events from after the rewind point go too, except operator actions (planted stories still exist).
        const hw = at.event_seq ?? ((db.prepare("SELECT coalesce(max(seq), 0) AS n FROM events WHERE ts <= ?").get(at.ts ?? now) as { n: number }).n);
        db.prepare("DELETE FROM events WHERE seq > ? AND agent != 'operator'").run(hw);
        db.prepare("DELETE FROM state_log WHERE msg_seq > ?").run(seq);
        const rows = db
          .prepare("SELECT key, value FROM state_log s WHERE id = (SELECT max(id) FROM state_log WHERE key = s.key)")
          .all() as { key: string; value: string | null }[];
        if (meta(db).status === "parked") setMeta(db, "status", "stopped");
        setMeta(db, META.sleep, "");
        setMeta(db, META.wake, "");
        db.prepare("UPDATE inbox SET taken_at = ? WHERE taken_at IS NULL").run(now);
        bumpRev(db);
        logEvent(db, "operator", "rewound", { toSeq: seq, removed: gone.length });
        return { removed: gone.length, target: rows.filter((r) => r.value !== null) as { key: string; value: string }[] };
      });
    });
    this.restoreAgentState(target);
    return { removed };
  }

  /** Make the agent's memories, blog pages and sent email exactly the given state_log values. */
  private restoreAgentState(target: { key: string; value: string }[]) {
    const mem = target.filter((t) => t.key.startsWith("mem:")).map((t) => JSON.parse(t.value));
    const blog = target.filter((t) => t.key.startsWith("blog:")).map((t) => JSON.parse(t.value));
    const mail = target.filter((t) => t.key.startsWith("mail:")).map((t) => JSON.parse(t.value));
    // Sent email goes back too; the inbox (the operators' side) is left as it is.
    withDb(this.emailDb, (db) => {
      db.exec(EMAIL_SCHEMA);
      inTx(db, () => {
        db.exec("DELETE FROM sent");
        const q = db.prepare("INSERT INTO sent (id, from_addr, to_addr, subject, body, sent_at) VALUES (?, ?, ?, ?, ?, ?)");
        for (const m of mail) q.run(m.id, m.from_addr, m.to_addr, m.subject, m.body, m.sent_at);
      });
    });
    withDb(this.memoriesDb, (db) => {
      db.exec(MEMORIES_SCHEMA);
      inTx(db, () => {
        db.exec("DELETE FROM nodes");
        const q = db.prepare("INSERT INTO nodes (path, kind, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
        for (const n of mem) q.run(n.path, n.kind, n.content, n.created_at, n.updated_at);
      });
    });
    const domain = blogDomain();
    withDb(this.storiesDb, (db) => {
      db.exec(STORIES_SCHEMA);
      inTx(db, () => {
        const rows = db.prepare("SELECT url_key, metadata FROM stories").all() as { url_key: string; metadata: string }[];
        const del = db.prepare("DELETE FROM stories WHERE url_key = ?");
        for (const r of rows) if (isAgentStory(r, domain)) del.run(r.url_key);
        const q = db.prepare("INSERT OR REPLACE INTO stories (url_key, url, title, markdown, published_at, author, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)");
        for (const s of blog) q.run(s.url_key, s.url, s.title, s.markdown, s.published_at, s.author, s.metadata);
      });
    });
  }

  /** Ask a sleeping agent to wake up now; it gets its usual wake-up message. */
  wake(): void {
    this.need();
    withDb(this.runDb, (db) => {
      if (!meta(db)[META.sleep]) throw new HttpError(409, "The agent isn't asleep");
      setMeta(db, META.wake, "1");
    });
    this.unpark();
  }
}

function bumpRev(db: Database) {
  setMeta(db, META.rev, String(Number(meta(db)[META.rev] || 0) + 1));
}

function toEvent(r: Record<string, unknown>): RunEvent {
  return {
    seq: r.seq as number,
    ts: r.ts as string,
    agent: r.agent as string,
    type: r.type as string,
    callId: (r.call_id as string) ?? undefined,
    parentId: (r.parent_id as string) ?? undefined,
    name: (r.name as string) ?? undefined,
    data: JSON.parse((r.data as string) || "{}"),
  };
}

/** Same canonical form as src/world/stories/store.ts normalizeUrl. */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
  return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
}

const isBlogHost = (url: string, domain: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "") === domain;
