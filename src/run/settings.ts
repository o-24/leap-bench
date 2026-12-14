import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_SETTING_KEYS } from "./types.js";

/**
 * Per-run settings: overrides of the host's agent .env for one run, kept in `settings.json` in the run's folder.
 * The host daemon reads and writes the file itself (so a parked run's container needn't start), and the runner
 * re-reads it before every LLM call and tool call (src/run/live-settings.ts), so a new API key or base URL takes
 * effect on the agent's next step without a restart. The file never leaves the host.
 *
 * Only RUN_SETTING_KEYS (src/run/types.ts) can be overridden: the ones the runner reads at call time.
 */
export { RUN_SETTING_KEYS };

export type RunSettingKey = (typeof RUN_SETTING_KEYS)[number];
export type RunSettings = Partial<Record<RunSettingKey, string>>;

const KEYS = new Set<string>(RUN_SETTING_KEYS);
export const isSecretKey = (k: string) => /KEY|TOKEN/.test(k);

export const runSettingsFile = (dir: string) => join(dir, "settings.json");

/**
 * Keep only known keys with non-blank string values. Throws on an unknown key, unless `lenient` (reading a file
 * written before a key was retired, such as ANTHROPIC_API_KEY): then it is skipped.
 */
export function cleanRunSettings(input: unknown, lenient = false): RunSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Settings must be an object");
  const out: RunSettings = {};
  for (const [k, v] of Object.entries(input)) {
    if (!KEYS.has(k)) {
      if (lenient) continue;
      throw new Error(`${k} can't be set per run`);
    }
    const s = typeof v === "string" ? v.replace(/\r?\n/g, " ").trim() : v == null ? "" : String(v).trim();
    if (s) out[k as RunSettingKey] = s;
  }
  return out;
}

/** The run's overrides; {} if it has none (or the file is unreadable). */
export function readRunSettings(dir: string): RunSettings {
  try {
    return cleanRunSettings(JSON.parse(readFileSync(runSettingsFile(dir), "utf8")), true);
  } catch {
    return {};
  }
}

/** Replace the run's overrides (atomically; only the box's user can read the file). */
export function writeRunSettings(dir: string, settings: RunSettings): void {
  const tmp = join(dir, ".settings.json.tmp");
  writeFileSync(tmp, JSON.stringify(settings, null, 2), { mode: 0o600 });
  renameSync(tmp, runSettingsFile(dir));
}

/** A .env file's non-blank variables (quotes removed, comments skipped); {} if it doesn't exist. */
export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim().replace(/^export\s+/, "");
    const eq = line.indexOf("=");
    if (!line || line.startsWith("#") || eq < 1) continue;
    let v = line.slice(eq + 1).trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.lastIndexOf(q) > 0) {
      v = v.slice(1, v.lastIndexOf(q));
      if (q === '"') v = v.replace(/\\(["\\])/g, "$1");
    } else {
      v = v.replace(/\s+#.*$/, "");
    }
    if (v) out[line.slice(0, eq).trim()] = v;
  }
  return out;
}

/** A secret shown only by its last 4 characters. */
export const maskSecret = (v: string) => (v.length > 8 ? `…${v.slice(-4)}` : "••••");
