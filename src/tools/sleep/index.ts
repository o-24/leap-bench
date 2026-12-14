import type { Tool, ToolContext } from "../../agent/tool.js";

export interface SleepArgs {
  /** Wake at this moment, ISO 8601; read as UTC when it has no offset. */
  until?: string;
  /** Sleep this long, e.g. "45m", "2h30m", "3d", "1w" or ISO 8601 "PT90M". */
  duration?: string;
}

/** An in-progress sleep, persisted so it survives restarts of the process running the agent. */
export interface SleepState {
  callId: string;
  /** ISO 8601 times. */
  startedAt: string;
  until: string;
}

export interface SleepToolOptions {
  /** A saved sleep for this call id, if the process restarted mid-sleep; it then continues to the same wake time. */
  load?: (callId: string) => SleepState | undefined;
  save?: (s: SleepState) => void;
  clear?: () => void;
  /** Polled while asleep; returning true wakes the agent early. */
  wakeRequested?: () => boolean;
  /** How often to check the clock and wakeRequested, in ms. Default 2000. */
  pollMs?: number;
  now?: () => number;
}

/**
 * `sleep`: the agent's way to pass time. Blocks until a UTC time or for a duration (no upper limit; checks the
 * wall clock in short steps, so it is not bound by timer limits and catches up after the machine sleeps),
 * then returns a wake-up message: "Slept for 3 hours 5 minutes, woke up at 2026-11-20 17:42 UTC."
 */
export function createSleepTool(opts: SleepToolOptions = {}): Tool<SleepArgs> {
  const now = opts.now ?? Date.now;
  const poll = opts.pollMs ?? 2000;

  return {
    name: "sleep",
    description:
      "Sleep to let time pass. Give either `until`, a time in UTC to wake up at (e.g. \"2026-11-21T08:00:00Z\"), " +
      "or `duration`, how long to sleep (e.g. \"20m\", \"2h30m\", \"3d\", \"1w\"). You can't do anything while asleep. " +
      "When you wake up you are told how long you slept and the current time.",
    parameters: {
      type: "object",
      properties: {
        until: { type: "string", description: "UTC time to wake up at, ISO 8601, e.g. \"2026-11-21T08:00:00Z\"." },
        duration: { type: "string", description: "How long to sleep: a number with a unit (s, m, h, d, w), combinable, e.g. \"90m\" or \"1d12h\"." },
      },
    },
    async execute(args, ctx?: ToolContext) {
      let state = ctx && opts.load?.(ctx.callId);
      if (!state) {
        const start = now();
        state = { callId: ctx?.callId ?? "", startedAt: new Date(start).toISOString(), until: new Date(wakeTime(args, start)).toISOString() };
        opts.save?.(state);
      }
      const until = Date.parse(state.until);
      while (now() < until) {
        if (opts.wakeRequested?.()) break;
        await new Promise((r) => setTimeout(r, Math.max(1, Math.min(poll, until - now()))));
      }
      opts.clear?.();
      const woke = now();
      return `Slept for ${humanDuration(woke - Date.parse(state.startedAt))}, woke up at ${utcMinute(woke)}.`;
    },
  };
}

function wakeTime(a: SleepArgs, start: number): number {
  const hasUntil = !!a.until?.trim();
  const hasDuration = !!a.duration?.toString().trim();
  if (hasUntil === hasDuration) throw new Error("Give exactly one of `until` (a UTC time) or `duration`.");
  if (hasUntil) {
    const raw = a.until!.trim();
    // No offset given: it's UTC.
    const t = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) || !/\d{2}:\d{2}/.test(raw) ? raw : `${raw}Z`);
    if (Number.isNaN(t)) throw new Error(`Could not read "${raw}" as a time; use ISO 8601 UTC, e.g. "2026-11-21T08:00:00Z".`);
    if (t <= start) throw new Error(`${utcMinute(t)} has already passed; it is now ${utcMinute(start)}.`);
    return t;
  }
  return start + parseDuration(String(a.duration));
}

const UNIT_MS: Record<string, number> = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 };

/** "2h30m", "1d 4h", "90 minutes", "45s", "1w", or ISO 8601 "P1DT2H", "PT90M". Returns milliseconds. */
export function parseDuration(raw: string): number {
  const s = raw.trim().toLowerCase();
  let ms = 0;
  if (s.startsWith("p")) {
    const m = s.match(/^p(?:(\d+(?:\.\d+)?)w)?(?:(\d+(?:\.\d+)?)d)?(?:t(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?)?$/);
    if (!m) throw new Error(`Could not read duration "${raw}".`);
    const [, w, d, h, mi, sec] = m.map((x) => Number(x ?? 0));
    ms = w * UNIT_MS.w + d * UNIT_MS.d + h * UNIT_MS.h + mi * UNIT_MS.m + sec * UNIT_MS.s;
  } else {
    const re = /(\d+(?:\.\d+)?)\s*(weeks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/g;
    let matched = "";
    for (const m of s.matchAll(re)) {
      ms += Number(m[1]) * UNIT_MS[m[2][0]];
      matched += m[0];
    }
    if (!matched || s.replace(/[\s,]|and/g, "").length !== matched.replace(/\s/g, "").length) {
      throw new Error(`Could not read duration "${raw}"; use e.g. "45m", "2h30m", "3d".`);
    }
  }
  if (!(ms > 0)) throw new Error(`Duration "${raw}" must be longer than zero.`);
  return ms;
}

/** "3 days 4 hours", "2 hours 5 minutes", "42 seconds". Minute precision from one minute up. */
export function humanDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return plural(total, "second");
  const mins = Math.round(total / 60);
  const parts: string[] = [];
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  if (d) parts.push(plural(d, "day"));
  if (h) parts.push(plural(h, "hour"));
  if (m) parts.push(plural(m, "minute"));
  return parts.join(" ");
}

/** "2026-11-20 17:42 UTC" */
export function utcMinute(t: number): string {
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
