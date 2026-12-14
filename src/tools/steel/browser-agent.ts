import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { AgentEvent } from "../../agent/agent.js";
import { runClaude } from "../../agent/claude-cli.js";
import { runSteel } from "./cli.js";

export interface BrowserAgentOptions {
  /** Claude CLI model for the subagent (alias or full name). Blank = the runner's default. */
  model?: string;
  system: string;
  /** Pass `--stealth` when starting the browser session. */
  stealth?: boolean;
  /** Timeout for starting the browser session. Default 90 s. */
  commandTimeoutMs?: number;
  /** Kill the subagent after this long. Default 30 min. */
  timeoutMs?: number;
  onEvent?: (e: AgentEvent) => void;
}

/** The static-fetch command the subagents get (src/tools/browse-url/cli.ts behind a shim). A neutral name: they may mention it. */
export const FETCH_COMMAND = "fetch-page";

/** How to drive the session; shared by every subagent that gets a Steel browser. The session name is appended by runBrowserAgent. */
export const STEEL_BROWSER_GUIDE = `You control a cloud browser session with the Steel CLI through the Bash tool. A session is already running; pass its name to every command, e.g. \`steel browser navigate https://news.ycombinator.com --session <name>\`.

Useful \`steel browser\` subcommands:
- navigate <url>, back, forward, reload
- snapshot — accessibility tree of the page with element refs; your main way to see the page
- get, find <selector>, content (full HTML; large, prefer snapshot)
- click <selector|ref>, fill <selector|ref> <text>, type, press <key>, select, check, hover, scroll
- wait (for text, selector, URL or a timeout), tab (manage tabs), eval <js>
- batch to run several commands in one call
- Append "--help" to any subcommand to see its exact arguments.
Do not run start, stop, sessions or live; the session is managed for you. Long outputs can be piped through head or grep.

To read an article or any page that needs no interaction, run \`${FETCH_COMMAND} <url>\` instead: it is faster and returns the page as clean markdown with its title, status and links. Prefer it for reading articles, and use the browser for pages that need JavaScript, clicking or scrolling.

Only \`steel browser …\` and \`${FETCH_COMMAND} …\` commands are available in this shell.`;

/** Settings the fetch command needs; baked into its shim instead of the subagent's environment. */
const FETCH_ENV = ["LEAP_STORIES_DB", "BLOG_DOMAIN", "BLOG_TITLE", "BLOG_TAGLINE", "BLOG_AUTHOR", "STEEL_API_KEY", "STEEL_BIN"];

/**
 * Starts a Steel cloud browser session, runs a Claude CLI subagent on `task` that drives it with the steel
 * CLI through Bash (plus the fetch command for static reads), and always stops the session. Returns the
 * subagent's final answer, or an "Error: …" string if the session could not be started or the subagent failed
 * (the details go to stderr, i.e. the runner's log, not to the agent).
 */
export async function runBrowserAgent(task: string, opts: BrowserAgentOptions): Promise<string> {
  const timeoutMs = opts.commandTimeoutMs ?? 90_000;
  const session = randomBytes(4).toString("hex");
  const startArgs = ["browser", "start", "--session", session];
  if (opts.stealth) startArgs.push("--stealth");
  const started = await runSteel(startArgs, { timeoutMs });
  if (started.exitCode !== 0) {
    console.error(`browser session start failed: ${(started.stderr || started.stdout).trim().slice(0, 2000)}`);
    return "Error: the browser could not be started. Try again in a moment.";
  }

  // `steel` and the fetch command on the subagent's PATH, so its commands never carry our paths.
  const bin = await mkdtemp(join(tmpdir(), "bin-"));
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const shim = async (name: string, argv: string[], env: Record<string, string> = {}) => {
    const vars = Object.entries(env).map(([k, v]) => `${k}=${q(v)}`).join(" ");
    await writeFile(join(bin, name), `#!/bin/sh\nexec ${vars ? `env ${vars} ` : ""}${argv.map(q).join(" ")} "$@"\n`, { mode: 0o700 });
    await chmod(join(bin, name), 0o700);
  };
  const steelEnv = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => k.startsWith("STEEL_") && v?.trim())) as Record<string, string>;
  const steelBin = process.env.STEEL_BIN?.trim();
  if (steelBin) await shim("steel", [steelBin]);
  const fetchEnv = Object.fromEntries(FETCH_ENV.filter((k) => process.env[k]?.trim()).map((k) => [k, process.env[k]!.trim()]));
  await shim(FETCH_COMMAND, [process.execPath, "--no-env-file", join(import.meta.dir, "..", "browse-url", "cli.ts")], fetchEnv);

  try {
    return await runClaude(task, {
      system: `${opts.system}\n\nYour browser session: --session ${session}`,
      model: opts.model,
      timeoutMs: opts.timeoutMs,
      onEvent: opts.onEvent,
      tools: ["Bash"],
      allowedTools: ["Bash(steel browser:*)", `Bash(${FETCH_COMMAND}:*)`],
      env: { ...steelEnv, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
    });
  } catch (e) {
    console.error(`browsing subagent failed: ${e instanceof Error ? e.message : String(e)}`);
    return "Error: the browsing session failed before finishing the task. Try again.";
  } finally {
    await runSteel(["browser", "stop", "--session", session], { timeoutMs: 30_000 }).catch(() => {});
    await rm(bin, { recursive: true, force: true }).catch(() => {});
  }
}
