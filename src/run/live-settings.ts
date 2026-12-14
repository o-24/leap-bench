import { readFileSync } from "node:fs";
import { cleanRunSettings, RUN_SETTING_KEYS, runSettingsFile, type RunSettings } from "./settings.js";

/**
 * Applies a run's settings.json (see src/run/settings.ts) on top of the environment the runner started
 * with, and again whenever the file changes. `refresh()` is cheap (one small file read) and is called before every
 * LLM call and tool call, so the provider, the Steel CLI and the Claude CLI subagents all see the current values.
 * A key removed from the file goes back to the host's value.
 */
export class LiveSettings {
  private readonly base: Record<string, string | undefined>;
  private raw: string | undefined;
  private current: RunSettings = {};

  constructor(private readonly dir: string, private readonly onChange: (changed: string[], now: RunSettings) => void) {
    this.base = Object.fromEntries(RUN_SETTING_KEYS.map((k) => [k, process.env[k]]));
    this.refresh(true);
  }

  /** The run's overrides as last applied. */
  get overrides(): RunSettings {
    return this.current;
  }

  /** Re-read the file and apply it if it changed. Returns the keys whose value changed. */
  refresh(silent = false): string[] {
    let raw = "";
    try {
      raw = readFileSync(runSettingsFile(this.dir), "utf8");
    } catch {}
    if (raw === this.raw) return [];
    let next: RunSettings;
    try {
      next = raw.trim() ? cleanRunSettings(JSON.parse(raw), true) : {};
    } catch {
      // Half-written or hand-edited badly: keep what we have and try again next time.
      return [];
    }
    this.raw = raw;
    const changed: string[] = [];
    for (const k of RUN_SETTING_KEYS) {
      const before = process.env[k];
      const v = next[k] ?? this.base[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      if (before !== process.env[k]) changed.push(k);
    }
    this.current = next;
    if (changed.length && !silent) this.onChange(changed, next);
    return changed;
  }
}
