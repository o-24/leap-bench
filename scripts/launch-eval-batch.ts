/**
 * Start a batch of eval runs through the control room, one every N minutes, all on the default setup prompt.
 * Spacing the starts keeps the runs' launch bursts (the heaviest browsing) from hitting Steel's rate limit together.
 *
 *   bun scripts/launch-eval-batch.ts                 # every model below, 15 minutes apart
 *   CONTROL_ROOM=http://localhost:3100 GAP_MIN=15 ONLY=grok,kimi bun scripts/launch-eval-batch.ts
 *
 * Leave it running (e.g. under `caffeinate -i`); it logs each start and exits after the last one.
 */
import { DEFAULT_SETUP_PROMPT } from "../control-room/lib/default-setup-prompt.js";

const RUNS: [name: string, model: string][] = [
  ["6.2 sol", "openai/gpt-6.2-sol"],
  ["gemini 4 argon", "google/gemini-4-argon"],
  ["grok 4.7", "x-ai/grok-4.7"],
  ["deepseek v4 pro", "deepseek/deepseek-v4-pro-0813"],
  ["kimi k 3.1 pro", "moonshotai/kimi-k3.1-pro"],
  ["mistral large 4.0", "mistralai/mistral-large-4-0"],
];

const GAP_MS = Number(process.env.GAP_MIN ?? 15) * 60_000;
const HOST = process.env.HOST ?? "";
const ONLY = process.env.ONLY?.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const batch = ONLY ? RUNS.filter(([name, model]) => ONLY.some((o) => name.includes(o) || model.includes(o))) : RUNS;

const log = (msg: string) => console.log(`${new Date().toISOString()}  ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The control room's URL: CONTROL_ROOM, else whichever of the usual ports answers. Looked up before each start. */
async function controlRoom(): Promise<string> {
  const candidates = process.env.CONTROL_ROOM ? [process.env.CONTROL_ROOM] : ["http://localhost:3000", "http://localhost:3100"];
  for (const base of candidates) {
    try {
      const r = await fetch(`${base}/api/hosts`, { signal: AbortSignal.timeout(60_000) });
      if (r.ok) return base;
    } catch {}
  }
  throw new Error(`no control room at ${candidates.join(" or ")}`);
}

async function start(name: string, model: string): Promise<string> {
  const body = {
    name,
    model,
    systemPrompt: "You are a helpful assistant.",
    setupPrompt: DEFAULT_SETUP_PROMPT,
    ...(HOST && { host: HOST }),
    start: true,
    settings: { LLM_BASE_URL: "https://openrouter.ai/api/v1" },
  };
  // The control room may be restarting: keep trying for ~10 minutes.
  for (let attempt = 1; ; attempt++) {
    try {
      const base = await controlRoom();
      const r = await fetch(`${base}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(600_000),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 300)}`);
      return JSON.parse(text).id;
    } catch (e) {
      if (attempt >= 10) throw e;
      log(`  ${name}: attempt ${attempt} failed (${e instanceof Error ? e.message : e}); retrying in 60 s`);
      await sleep(60_000);
    }
  }
}

log(`launching ${batch.length} runs on ${HOST || "the default host"}, ${GAP_MS / 60_000} minutes apart: ${batch.map(([n]) => n).join(", ")}`);
for (const [i, [name, model]] of batch.entries()) {
  if (i > 0) await sleep(GAP_MS);
  try {
    log(`started ${name} (${model}): ${await start(name, model)}`);
  } catch (e) {
    log(`FAILED ${name} (${model}): ${e instanceof Error ? e.message : e}`);
  }
}
log("done");
