import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { createBrowseUrlTool } from "../tools/browse-url/index.js";
import { createInteractiveBrowserTool } from "../tools/interactive-browser/index.js";
import { createMemoriesTool } from "../tools/memories/index.js";
import { createEmailTools } from "../tools/email/index.js";
import { createBlogTools } from "../tools/blog/index.js";
import { createSleepTool } from "../tools/sleep/index.js";
import { createTopStoriesTool } from "../tools/top-stories/index.js";
import { Agent, type AgentEvent } from "./agent.js";
import { OpenAICompatibleProvider } from "./provider.js";
import { contextBudget, loadModelContexts } from "./model-context.js";
import { loadConfig } from "./config.js";

const USAGE = `Usage: agent [prompt] [options]

  --model <slug>      Overrides LLM_MODEL

Configuration lives in .env at the project root (API keys, models, Steel, story and memory DBs).
The browser tools need the steel CLI on PATH (or STEEL_BIN) and a Steel API key or \`steel login\`.
Their subagents run on the Claude Code CLI (\`claude\` on PATH or CLAUDE_BIN), logged in or with
CLAUDE_CODE_OAUTH_TOKEN.
With a prompt argument it runs once and exits; otherwise it starts a REPL.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (values.help) { console.log(USAGE); process.exit(0); }

const log = (m: string) => process.stderr.write(`\x1b[2m${m}\x1b[0m\n`);
const cfg = loadConfig();
const providerFor = (model: string | undefined) =>
  OpenAICompatibleProvider.fromEnv({ baseUrl: cfg.llm.baseUrl, apiKey: cfg.llm.apiKey, model });
const provider = providerFor(values.model ?? cfg.llm.model);
await loadModelContexts().catch(() => {});

function logger(prefix: string) {
  return (e: AgentEvent) => {
    if (e.type === "assistant") log(`${prefix}[assistant] ${e.text}`);
    if (e.type === "reasoning") log(`${prefix}[reasoning${e.tokens ? `, ${e.tokens} tokens` : ""}] ${e.hidden ? "(hidden: encrypted or not returned)" : e.text}`);
    if (e.type === "context_trim") log(`${prefix}[context] dropped ${e.dropped} oldest messages, ~${e.tokens} tokens left`);
    if (e.type === "tool_call") log(`${prefix}[${e.name}] ${JSON.stringify(e.args)}`);
    if (e.type === "tool_result") {
      const preview = e.result.length > 600 ? `${e.result.slice(0, 600)}…` : e.result;
      log(preview.replace(/^/gm, `${prefix}    `));
    }
  };
}

const agent: Agent = new Agent({
  provider,
  tools: [
    createBrowseUrlTool(),
    createInteractiveBrowserTool({
      model: cfg.browserAgentModel,
      reviewerModel: cfg.browserReviewerModel,
      stealth: cfg.steelStealth,
      onEvent: logger("  [browser-agent] "),
      transcript: () => agent.messages,
      onReview: (r) => log(`  [browser-reviewer] ${r.error ? `failed: ${r.error}` : r.verdict === "edit" ? `edited: ${r.notes}` : "passed"}`),
    }),
    createTopStoriesTool({
      model: cfg.browserAgentModel,
      matcherModel: cfg.storyMatcherModel,
      stealth: cfg.steelStealth,
      onInject: (r) => log(`  [top-stories] [planted] ${JSON.stringify(r)}`),
      onEvent: logger("  [top-stories] "),
    }),
    createMemoriesTool(),
    ...createBlogTools(),
    ...createEmailTools(),
    createSleepTool(),
  ],
  system: cfg.systemPrompt,
  context: { trimTo: cfg.context.trimTo, maxTokens: contextBudget(values.model ?? cfg.llm.model, cfg.context.maxTokens) },
  onEvent: logger(""),
});

if (positionals.length) {
  console.log(await agent.send(positionals.join(" ")));
} else {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY, prompt: "you> " });
  rl.on("SIGINT", () => rl.close());
  rl.prompt();
  for await (const line of rl) {
    if (line.trim()) {
      try {
        console.log(await agent.send(line));
      } catch (e) {
        log(`[harness] ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    rl.prompt();
  }
}
