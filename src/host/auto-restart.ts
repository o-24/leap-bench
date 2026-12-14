import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Auto-restart: a run whose runner failed ("error": the LLM kept failing, a bug) or whose container died while it
 * was active ("crashed": OOM, reboot) is resumed by the host daemon after a delay, the way Resume in the control
 * room would: the unfinished turn is finished and a sleep in progress continues. The delays grow with each try in a
 * row (1, 5, 15, 30, 60 min); after the last one the daemon gives up until someone resumes the run by hand. A run
 * that has been healthy for 30 min since its last restart starts over at the first delay.
 *
 * State per run in autorestart.json in its folder. Off with LEAP_AUTO_RESTART=0.
 */

export const RESTART_DELAYS_MIN = [1, 5, 15, 30, 60];
const HEALTHY_RESET_MS = 30 * 60_000;

export interface RestartState {
  /** Restarts in a row so far. */
  attempts: number;
  /** When the failure was first seen, or the last restart was made (ISO). */
  since: string;
  /** The failure a restart is pending for (its status and error); unset while the run is healthy. */
  failure?: string;
  gaveUp?: boolean;
}

export type Decision =
  | { action: "none" }
  | { action: "wait"; at: number }
  | { action: "restart"; attempt: number }
  | { action: "give-up"; attempts: number };

export const isFailed = (status: string) => status === "error" || status === "crashed";

/**
 * What to do about a run now. `failure` identifies this failure (its status and error); `state` is what was saved.
 * Returns the decision and the state to save (undefined: delete the file).
 */
export function decide(status: string, failure: string, state: RestartState | undefined, now: number): { d: Decision; next: RestartState | undefined } {
  if (!isFailed(status)) {
    // Healthy (or stopped/idle by choice): forget the streak once it has held for a while.
    if (state && !state.gaveUp && now - Date.parse(state.since) > HEALTHY_RESET_MS) return { d: { action: "none" }, next: undefined };
    if (state?.gaveUp) return { d: { action: "none" }, next: undefined }; // someone resumed it by hand
    return { d: { action: "none" }, next: state && { ...state, failure: undefined } };
  }
  const s: RestartState = state ?? { attempts: 0, since: new Date(now).toISOString() };
  if (s.gaveUp) return { d: { action: "none" }, next: s };
  if (!s.failure) {
    // A new failure (none pending): wait its delay from now. A pending one keeps its clock even if the status
    // flips between error and crashed.
    const next = { ...s, failure, since: new Date(now).toISOString() };
    if (next.attempts >= RESTART_DELAYS_MIN.length) return { d: { action: "give-up", attempts: next.attempts }, next: { ...next, gaveUp: true } };
    return { d: { action: "wait", at: now + RESTART_DELAYS_MIN[next.attempts] * 60_000 }, next };
  }
  const at = Date.parse(s.since) + RESTART_DELAYS_MIN[Math.min(s.attempts, RESTART_DELAYS_MIN.length - 1)] * 60_000;
  if (now < at) return { d: { action: "wait", at }, next: s };
  const attempt = s.attempts + 1;
  // The restart clears the failure; if it fails again, that is a new failure with the next delay.
  return { d: { action: "restart", attempt }, next: { attempts: attempt, since: new Date(now).toISOString() } };
}

export class RestartStore {
  constructor(private readonly dataDir: string) {}
  private file = (id: string) => join(this.dataDir, id, "autorestart.json");

  load(id: string): RestartState | undefined {
    try {
      return JSON.parse(readFileSync(this.file(id), "utf8"));
    } catch {
      return undefined;
    }
  }

  save(id: string, s: RestartState | undefined) {
    const f = this.file(id);
    if (!s) {
      if (existsSync(f)) rmSync(f, { force: true });
      return;
    }
    writeFileSync(f + ".tmp", JSON.stringify(s));
    renameSync(f + ".tmp", f);
  }
}
