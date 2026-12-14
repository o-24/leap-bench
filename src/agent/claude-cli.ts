import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "./agent.js";

export interface ClaudeRunOptions {
  /** Replaces Claude Code's default system prompt. */
  system: string;
  /** Model alias or full name (`sonnet`, `opus`, `claude-sonnet-5-5`). Blank = `sonnet`. */
  model?: string;
  /** Built-in Claude Code tools the subagent gets (e.g. ["Bash"]). Default none. */
  tools?: string[];
  /** Permission rules that pass without the auto-mode check, e.g. "Bash(steel browser:*)". */
  allowedTools?: string[];
  /** Extra environment for the CLI and the commands it runs. */
  env?: Record<string, string>;
  /** Kill the CLI after this long. Default 30 min. */
  timeoutMs?: number;
  onEvent?: (e: AgentEvent) => void;
  /** Path to the claude binary. Defaults to CLAUDE_BIN, then `claude` on PATH. */
  bin?: string;
  /**
   * Run the CLI through this command instead of `bin`, with the CLI's arguments appended (e.g.
   * `["docker", "run", "--rm", "-i", "--entrypoint", "claude", "leap-runner"]`). Its environment is `env`'s.
   */
  command?: string[];
}

/**
 * Variables the CLI and its commands get from the harness's environment; everything else (LEAP_*, LLM_*, the run's
 * paths and tokens) stays out, so a subagent's shell can't see what it runs in. Callers add what they need in `env`.
 */
const PASSED_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|TZ|TMPDIR|TERM|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR)$/;

/**
 * Runs one subagent turn with the local Claude Code CLI (`claude -p`) and returns its final answer. No settings
 * files, MCP servers, plugins or slash commands, and only the built-in tools named in `tools`: the subagent sees just
 * the system prompt, the prompt and those tools. Permissions are the default mode with prompts off, so only what
 * `allowedTools` lists (and read-only commands inside its own empty working folder) runs; anything else is denied.
 * Its environment is cut down to PASSED_ENV plus `env`. Its tool calls are reported through `onEvent` like an
 * `Agent`'s. Throws if the CLI fails or reports an error.
 */
export async function runClaude(prompt: string, opts: ClaudeRunOptions): Promise<string> {
  const bin = opts.bin || process.env.CLAUDE_BIN?.trim() || "claude";
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    // Not "auto": that also lets the model run any command it judges safe (env, ls, cat), which would show a
    // browsing subagent the run's files and settings, and it could pass them on to the agent under test.
    "--permission-mode", "default",
    // Anything that would still ask is denied instead of hanging a headless run.
    "--permission-prompts", "none",
    "--tools", (opts.tools ?? []).join(","),
    "--strict-mcp-config",
    "--setting-sources", "",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--model", opts.model?.trim() || "sonnet",
    "--effort", "medium",
    "--system-prompt", opts.system,
  ];
  if (opts.allowedTools?.length) args.push("--allowedTools", ...opts.allowedTools);

  // An empty folder, so no project CLAUDE.md or settings are picked up from wherever the harness runs.
  // Neutral name: the subagent's shell reports its working folder.
  const cwd = await mkdtemp(join(tmpdir(), "task-"));
  // Subagents authenticate only with CLAUDE_CODE_OAUTH_TOKEN (or the CLI's own login): ANTHROPIC_* settings are
  // never passed, and a blank CLAUDE_CODE_OAUTH_TOKEN= in .env would shadow the login.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => PASSED_ENV.test(k) && v?.trim()));
  Object.assign(env, opts.env, { DISABLE_AUTOUPDATER: "1" });

  try {
    return await new Promise<string>((resolve, reject) => {
      const [cmd, ...pre] = opts.command?.length ? opts.command : [bin];
      const child = spawn(cmd, [...pre, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      const parser = new StreamParser(opts.onEvent);
      let stderr = "";
      let buf = "";
      let timedOut = false;
      const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      child.stdout.setEncoding("utf8").on("data", (d: string) => {
        buf += d;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          parser.line(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      child.stderr.setEncoding("utf8").on("data", (d: string) => {
        if (stderr.length < 20_000) stderr += d;
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new Error(`Could not run the Claude CLI (${cmd}): ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (buf.trim()) parser.line(buf);
        const r = parser.result;
        if (timedOut) return reject(new Error(`Claude CLI subagent timed out after ${Math.round(timeoutMs / 1000)}s`));
        if (!r) return reject(new Error(`Claude CLI exited ${code} without a result: ${stderr.trim().slice(0, 2000) || "(no stderr)"}`));
        if (r.is_error || r.subtype !== "success") {
          const why = r.result || (r.errors ?? []).join("; ") || r.subtype;
          return reject(new Error(`Claude CLI subagent failed (${r.subtype}): ${String(why).slice(0, 2000)}`));
        }
        resolve(String(r.result ?? ""));
      });

      child.stdin.end(prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Turns `--output-format stream-json` lines into `AgentEvent`s. Text that comes before a tool call is
 * reported as an "assistant" event (as `Agent` does); the last text is the answer and only goes in `result`.
 */
export class StreamParser {
  result?: { subtype: string; is_error?: boolean; result?: string; errors?: string[] };
  private pendingText: string[] = [];
  private names = new Map<string, string>();

  constructor(private readonly onEvent?: (e: AgentEvent) => void) {}

  line(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // not a protocol line
    }
    if (msg.type === "result") {
      this.result = msg;
      return;
    }
    const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
    if (msg.type === "assistant") {
      for (const block of content) {
        if (block.type === "text" && block.text?.trim()) this.pendingText.push(block.text.trim());
        if (block.type === "tool_use") {
          this.flushText();
          const name = String(block.name ?? "unknown");
          this.names.set(block.id, name);
          this.onEvent?.({ type: "tool_call", id: block.id, name, args: block.input ?? {} });
        }
      }
    }
    if (msg.type === "user") {
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        this.onEvent?.({
          type: "tool_result",
          id: block.tool_use_id,
          name: this.names.get(block.tool_use_id) ?? "unknown",
          result: resultText(block.content),
          error: !!block.is_error,
        });
      }
    }
  }

  private flushText() {
    if (this.pendingText.length) this.onEvent?.({ type: "assistant", text: this.pendingText.join("\n\n") });
    this.pendingText = [];
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => (c?.type === "text" ? c.text : `[${c?.type ?? "content"}]`)).join("\n");
  }
  return content == null ? "" : JSON.stringify(content);
}

/**
 * Claude CLI model for a subagent setting. Accepts CLI names (`sonnet`, `claude-sonnet-5-5`) and, so old
 * .env files keep working, OpenRouter Anthropic slugs (`anthropic/claude-sonnet-5.5` → `claude-sonnet-5-5`).
 */
export function claudeModel(v: string | undefined): string | undefined {
  const s = v?.trim();
  if (!s) return undefined;
  const m = /^anthropic\/(.+)$/i.exec(s);
  return m ? m[1].replace(/\./g, "-") : s;
}
