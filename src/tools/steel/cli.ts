import { spawn } from "node:child_process";

export interface SteelResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface SteelRunOptions {
  timeoutMs?: number;
  /** Path to the steel binary. Defaults to STEEL_BIN, then `steel` on PATH. */
  bin?: string;
  /** How many times to retry when Steel answers 429 (default 4). */
  rateLimitRetries?: number;
  /** Base wait before a retry after a 429, in ms (default 21 s: Steel's window is 20 requests per 20 seconds). */
  rateLimitWaitMs?: number;
}

/** True when a failed steel command was refused by Steel's rate limit. */
export const isRateLimited = (r: SteelResult) =>
  r.exitCode !== 0 && /\b429\b|rate limit/i.test(`${r.stderr}\n${r.stdout}`);

/**
 * `runOnce`, retried after a pause while Steel answers 429, so several runs sharing one Steel plan slow down
 * instead of showing the agent an error. Each retry waits the base time plus up to half of it again, spreading
 * runs that were refused together.
 */
export async function runSteel(args: string[], opts: SteelRunOptions = {}): Promise<SteelResult> {
  const retries = opts.rateLimitRetries ?? 4;
  const wait = opts.rateLimitWaitMs ?? 21_000;
  for (let attempt = 0; ; attempt++) {
    const r = await runOnce(args, opts);
    if (!isRateLimited(r) || attempt >= retries) return r;
    console.error(`steel ${args[0]} ${args[1] ?? ""}: rate limited, retry ${attempt + 1}/${retries}`);
    await new Promise((res) => setTimeout(res, wait * (1 + Math.random() / 2)));
  }
}

/**
 * Run the Steel CLI with an argv array (no shell, so arguments are never re-interpreted).
 * Never throws on non-zero exit; callers decide what a failure means.
 */
function runOnce(args: string[], opts: SteelRunOptions = {}): Promise<SteelResult> {
  const bin = opts.bin || process.env.STEEL_BIN?.trim() || "steel";
  const timeoutMs = opts.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    // Drop empty STEEL_* vars (e.g. a blank STEEL_API_KEY= in .env) so steel falls back to its own login config.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k, v]) => !(k.startsWith("STEEL_") && !v?.trim())),
    );
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not run steel CLI (${bin}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        timedOut,
      });
    });
  });
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n…[${s.length - max} chars truncated]…\n${s.slice(-half)}`;
}
