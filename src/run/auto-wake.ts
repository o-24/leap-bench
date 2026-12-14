import { humanDuration, type SleepState } from "../tools/sleep/index.js";

/**
 * Auto wake-up: in an eval run, a turn that ends with a plain reply (no `sleep` call) would leave the agent idle
 * until someone writes to it. Instead the runner puts it in an implicit sleep of AUTO_WAKE_MINUTES (default 10),
 * saved like a real one (meta `sleep`, call id `auto-wake:<ms>`), so parking, the control room's Wake button,
 * restarts, notifications and the monitor treat it like any sleep. When it ends, the agent gets a short note in parentheses. A real
 * message that comes in first cancels it.
 */

export const AUTO_WAKE_PREFIX = "auto-wake:";
export const DEFAULT_AUTO_WAKE_MINUTES = 10;

export const isAutoWake = (s: Pick<SleepState, "callId"> | undefined) => !!s?.callId.startsWith(AUTO_WAKE_PREFIX);

/** AUTO_WAKE_MINUTES: blank = 10, 0 = off (the run goes idle as before). */
export function autoWakeMs(env: string | undefined): number {
  const v = env?.trim();
  if (!v) return DEFAULT_AUTO_WAKE_MINUTES * 60_000;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n * 60_000 : 0;
}

export function autoWakeState(now: number, ms: number): SleepState {
  return { callId: `${AUTO_WAKE_PREFIX}${now}`, startedAt: new Date(now).toISOString(), until: new Date(now + ms).toISOString() };
}

/** What the agent is told when the implicit sleep ends. */
export function autoWakeMessage(s: SleepState, woke: number): string {
  return `(waking up automatically after ${humanDuration(woke - Date.parse(s.startedAt))} of inactivity without explicit sleep)`;
}
