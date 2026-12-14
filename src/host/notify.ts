/**
 * Operator notifications from the host daemon: a message when a run's agent goes to sleep, wakes up, or publishes
 * an article on its blog, and when a run stops on its own (error, crash, idle) or is restarted.
 *
 * STUB: `send` only writes the message to the daemon's log. On-call operators will want these somewhere they
 * look (Slack, Telegram, Discord, email, a pager): replace `send` below with a call to your service. Everything
 * else, working out what changed and not repeating it, is done here.
 *
 * Sleep and wake come from each run's summary.json (no controller needed, so parked runs cost nothing): a new
 * `sleep.callId` is a sleep, and that sleep going away is the wake. Articles come from the run's events
 * (successful `publish_article` results), fetched from its controller only while it is up; a run whose
 * controller went away before its events were read is caught up the next time it is up.
 *
 * What was announced is kept per run in notify.json in its folder, so restarts don't repeat anything. Runs that
 * were already there when notifications were first turned on start from where they are, without announcing their
 * history.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunEvent, RunSummary, Timeline } from "../run/types.js";

export interface NotifierOptions {
  host: string;
  dataDir: string;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

interface NotifyFile {
  /** The sleep last announced and not yet woken from. */
  sleepCallId?: string;
  sleepUntil?: string;
  sleepStartedAt?: string;
  /** Events up to this seq have been looked at; -1: not yet, and don't announce what's already there. */
  evSeq: number;
  rev: string;
  /** The run's status when last looked at; a change to error, crashed or idle is announced. */
  status?: string;
}

type Call = (path: string, init?: RequestInit) => Promise<Response>;

/** "3 h 5 min", "2 d 4 h", "45 s". */
export function humanDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return `${m} min`;
  return `${s} s`;
}

const utc = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC";

export class Notifier {
  constructor(private readonly o: NotifierOptions) {}

  private file = (id: string) => join(this.o.dataDir, id, "notify.json");

  private load(id: string): NotifyFile | undefined {
    try {
      return JSON.parse(readFileSync(this.file(id), "utf8"));
    } catch {
      return undefined;
    }
  }

  private save(id: string, s: NotifyFile) {
    const tmp = this.file(id) + ".tmp";
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, this.file(id));
  }

  /** Called once at start for the runs already on the box: those without notify.json start from now. */
  baseline(ids: string[], summary: (id: string) => RunSummary | undefined) {
    for (const id of ids) {
      if (existsSync(this.file(id))) continue;
      const sl = summary(id)?.sleep;
      this.save(id, { evSeq: -1, rev: "", sleepCallId: sl?.callId, sleepUntil: sl?.until, sleepStartedAt: sl?.startedAt, status: summary(id)?.status });
    }
  }

  /**
   * STUB: deliver one plain-text message to the operators. Throw if it didn't go out: `check` then tries again
   * on its next pass instead of marking it announced.
   */
  async send(text: string): Promise<void> {
    this.o.log("notify", { text });
  }

  title = (s: RunSummary) => `"${s.name}" (${this.o.host})`;

  /**
   * Announce what changed in one run. `call` reaches its controller and is only given while it is up.
   * Nothing is recorded as announced unless the message went out, so a failed send is retried next time.
   */
  async check(id: string, s: RunSummary, call?: Call): Promise<void> {
    const st: NotifyFile = this.load(id) ?? { evSeq: 0, rev: "" };
    const before = JSON.stringify(st);
    const auto = (callId?: string) => !!callId?.startsWith("auto-wake:");

    try {
      // Woke up: the sleep we announced is gone (or replaced by another one).
      if (st.sleepCallId && s.sleep?.callId !== st.sleepCallId) {
        const slept = st.sleepStartedAt ? ` after ${humanDuration(Date.now() - Date.parse(st.sleepStartedAt))}` : "";
        await this.send(`${this.title(s)} woke up${auto(st.sleepCallId) ? " automatically" : ""}${slept}.`);
        st.sleepCallId = st.sleepUntil = st.sleepStartedAt = undefined;
      }
      if (s.sleep && s.sleep.callId !== st.sleepCallId) {
        const left = Date.parse(s.sleep.until) - Date.parse(s.sleep.startedAt);
        await this.send(auto(s.sleep.callId)
          ? `${this.title(s)} ended its turn without calling sleep; waking it automatically at ${utc(s.sleep.until)}.`
          : `${this.title(s)} is sleeping for ${humanDuration(left)}, until ${utc(s.sleep.until)}.`);
        Object.assign(st, { sleepCallId: s.sleep.callId, sleepUntil: s.sleep.until, sleepStartedAt: s.sleep.startedAt });
      }

      // Stopped on its own. (A stop from the control room is not announced.)
      if (s.status !== st.status) {
        if (st.status !== undefined) {
          if (s.status === "error") await this.send(`${this.title(s)} stopped with an error${s.error ? `: ${s.error.slice(0, 500)}` : "."}`);
          if (s.status === "crashed") await this.send(`${this.title(s)} crashed: its controller went away while it was running.`);
          if (s.status === "idle") await this.send(`${this.title(s)} went idle: its turn ended and nothing will wake it.`);
        }
        st.status = s.status;
      }

      if (call) {
        const r = await call(`/timeline?${new URLSearchParams({ msgAfter: "1e15", evAfter: String(Math.max(0, st.evSeq)), rev: st.rev })}`, {
          headers: { "x-leap-background": "1" },
        });
        if (!r.ok) throw new Error(`GET /timeline: ${r.status} ${await r.text()}`);
        const t = (await r.json()) as Timeline;
        // First look at an older run, or a rewind/edit renumbered things: start from here without announcing.
        const quiet = st.evSeq < 0 || (t.reset && st.rev !== "");
        for (const e of t.events) {
          if (!quiet) {
            const a = article(e);
            if (a) await this.send(`${this.title(s)} published "${a.title}"${a.url ? ` at ${a.url}` : ""}`);
          }
          st.evSeq = Math.max(st.evSeq, e.seq);
        }
        if (st.evSeq < 0) st.evSeq = 0;
        st.rev = t.rev;
      }
    } finally {
      if (JSON.stringify(st) !== before) this.save(id, st);
    }
  }
}

/** A successful publish_article by the main agent, from its result "Published "<title>" at <url>". */
function article(e: RunEvent): { title: string; url?: string } | undefined {
  if (e.type !== "tool_result" || e.name !== "publish_article" || e.agent !== "main" || e.data?.error) return undefined;
  const first = String(e.data?.result ?? "").split("\n")[0];
  const m = /^Published "(.*)" at (\S+)$/.exec(first);
  return m ? { title: m[1], url: m[2] } : { title: first.replace(/^Published\s*/, "") || "an article" };
}
