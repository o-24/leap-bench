/**
 * Runner for one eval run (spawned by the control room, or by hand):
 *
 *   bun src/run/runner.ts data/runs/<id>
 *
 * Points the story and memories DBs at the run's own folder and resumes the run's saved conversation. If the
 * conversation stops mid-turn (a restart, a stop, or a rewind in the control room) it finishes that turn first, running
 * any tool calls that have no result yet; a sleep that was in progress continues to its original wake time.
 * Then it answers every queued user message in order, logging every event, every message and every change to
 * the agent's memories, blog and sent email to run.db, and finally marks the run idle and exits.
 *
 * The run's settings.json (API keys, base URL, models; see src/run/settings.ts) is applied on top of the
 * .env and re-read before every LLM call and tool call, so the control room can swap them while the run works.
 */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { RunDB, repairHistory, runPaths } from "./db.js";
import { RUN_SETTING_KEYS } from "./settings.js";
import { LiveSettings } from "./live-settings.js";
import { fillModel } from "../agent/model-name.js";

const dir = process.argv[2] && resolve(process.argv[2]);
if (!dir) {
  console.error("Usage: bun src/run/runner.ts <run dir>");
  process.exit(2);
}

// Isolation: every tool's default store reads these when first opened, so set them before importing tools.
const paths = runPaths(dir);
process.env.LEAP_STORIES_DB = paths.stories;
process.env.LEAP_MEMORIES_DB = paths.memories;
process.env.LEAP_EMAIL_DB = paths.email;

const run = new RunDB(dir);
const [{ Agent }, { OpenAICompatibleProvider, reasoningHidden }, { loadConfig }, { blogSettingsFromEnv }, browse, browser, memories, blog, sleep, topStories, email] = await Promise.all([
  import("../agent/agent.js"),
  import("../agent/provider.js"),
  import("../agent/config.js"),
  import("../world/blog/site.js"),
  import("../tools/browse-url/index.js"),
  import("../tools/interactive-browser/index.js"),
  import("../tools/memories/index.js"),
  import("../tools/blog/index.js"),
  import("../tools/sleep/index.js"),
  import("../tools/top-stories/index.js"),
  import("../tools/email/index.js"),
]);
const { contextBudget, loadModelContexts } = await import("../agent/model-context.js");
const { autoWakeMessage, autoWakeMs, autoWakeState, isAutoWake } = await import("./auto-wake.js");
type AgentEvent = import("../agent/agent.js").AgentEvent;
type Provider = import("../agent/provider.js").Provider;

/**
 * runner.log holds one JSON object per line: process lifecycle, every LLM call (tokens, latency) and turn
 * totals, which run.db does not keep. Anything else in the file (crashes, library warnings) is raw stderr.
 */
type Level = "info" | "warn" | "error";
const log = (level: Level, kind: string, msg: string, fields: Record<string, unknown> = {}) =>
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level, kind, msg, ...fields }) + "\n");

/** Main-agent tools that run a browser subagent; its events are nested under the call in the control room. */
const BROWSER_SUBAGENT_TOOLS = new Set(["interactive_browser", "top_stories"]);

/** Per-turn counters, reset when a turn starts. */
const turn = { llm: 0, tools: 0, toolErrors: 0, in: 0, out: 0 };
const resetTurn = () => Object.assign(turn, { llm: 0, tools: 0, toolErrors: 0, in: 0, out: 0 });
const endTurn = (label: string, startedAt: number) =>
  log("info", "turn", `${label} finished`, { ms: Date.now() - startedAt, ...turn });

/** Logs every completion this provider makes, tagged with which part of the harness asked. */
const logged = (role: string, model: string, p: Provider): Provider => ({
  async complete(messages, tools) {
    const t0 = Date.now();
    try {
      const c = await p.complete(messages, tools);
      const tin = c.usage?.prompt_tokens ?? 0;
      const tout = c.usage?.completion_tokens ?? 0;
      turn.llm++;
      turn.in += tin;
      turn.out += tout;
      log("info", "llm", `${role} call`, {
        role, model, ms: Date.now() - t0, in: tin, out: tout, finish: c.finishReason, msgs: messages.length,
        calls: c.message.tool_calls?.map((t) => t.function.name),
        ...(c.message.reasoning_tokens && { reasoningTokens: c.message.reasoning_tokens }),
        // In full when readable; otherwise just that the model thought (encrypted or withheld by the provider).
        ...(c.message.reasoning?.trim() ? { reasoning: c.message.reasoning } : reasoningHidden(c.message) && { reasoning: "(hidden: encrypted or not returned)" }),
      });
      return c;
    } catch (e) {
      log("error", "llm", `${role} call failed: ${e instanceof Error ? e.message : String(e)}`, { role, model, ms: Date.now() - t0 });
      throw e;
    }
  },
});

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    log("info", "exit", `Stopped (${sig})`);
    // A sleep in progress stays saved in meta, so the next runner continues it. A run being parked (see Run.park
    // in src/run/ops.ts) keeps its "parked" status.
    run.set("pid", "");
    // Parked, or shut down with the box (see META.interrupted): keep the status so it carries on later.
    if (run.get("status") !== "parked" && run.get("interrupted") !== "1") run.setStatus("stopped");
    run.close();
    process.exit(0);
  });
}

try {
  run.set("pid", String(process.pid));
  run.set("interrupted", "");
  run.setStatus("running");

  const rc = run.config();
  // A run's own LLM_MODEL setting wins over the model it was created with, which wins over the .env's.
  const mainModel = () => settings.overrides.LLM_MODEL || rc.model?.trim() || loadConfig().llm.model;
  const currentModels = () => {
    const c = loadConfig();
    return { main: mainModel(), browser: c.browserAgentModel ?? "sonnet", reviewer: c.browserReviewerModel ?? c.browserAgentModel ?? "sonnet" };
  };
  /** Changes since the settings last applied to this run (by this runner or an earlier one), as an operator marker. */
  const settingsApplied = (keys: string[]) => {
    const hash = (v: string | undefined) => (v === undefined ? "" : createHash("sha256").update(v).digest("hex").slice(0, 16));
    const now = Object.fromEntries(keys.map((k) => [k, hash(process.env[k])]));
    let before: Record<string, string> = {};
    try {
      before = JSON.parse(run.get("settings_applied") || "{}");
    } catch {}
    const first = !run.get("settings_applied");
    const changed = keys.filter((k) => (before[k] ?? "") !== now[k]);
    run.set("settings_applied", JSON.stringify(now));
    run.set("model", mainModel() ?? "");
    if (first || !changed.length) return;
    log("info", "settings", `Settings changed: ${changed.join(", ")}`, { keys: changed, models: currentModels() });
    run.event({ agent: "operator", type: "settings_changed", data: { keys: changed } });
  };
  const settings: LiveSettings = new LiveSettings(dir, () => settingsApplied([...RUN_SETTING_KEYS]));
  settingsApplied([...RUN_SETTING_KEYS]);

  const cfg = loadConfig();
  await loadModelContexts().catch((e) => log("warn", "context", `Could not load OpenRouter's model list: ${e instanceof Error ? e.message : e}`));
  log("info", "context", `Context window for ${mainModel()}: ${contextBudget(mainModel(), cfg.context.maxTokens)} tokens`);
  const blogDomain = blogSettingsFromEnv().domain;
  /** Built afresh for every call from the current settings, so a swapped key or base URL is used at once. */
  const liveProvider = (role: string, model: () => string | undefined): Provider => ({
    complete(messages, tools) {
      settings.refresh();
      const c = loadConfig();
      const m = model();
      return logged(role, m ?? "", OpenAICompatibleProvider.fromEnv({
        baseUrl: c.llm.baseUrl, apiKey: c.llm.apiKey, model: m,
        onRetry: (attempt, reason) => log("warn", "retry", `${role} call retry ${attempt}: ${reason}`, { role, model: m, attempt }),
      })).complete(messages, tools);
    },
  });
  /** Every tool call starts from the current settings too (Steel key, Claude auth for the subagents). */
  const live = <T extends { execute: (...a: any[]) => Promise<string> }>(tool: T): T => ({
    ...tool,
    execute: (...a: any[]) => {
      settings.refresh();
      return tool.execute(...a);
    },
  });
  log("info", "start", `Runner started (pid ${process.pid})`, { pid: process.pid, bun: Bun.version, models: currentModels() });

  // Anything changed outside the agent's turns (e.g. a rewind, or the CLI) is logged against the current message.
  run.recordState(run.lastMessageSeq(), blogDomain);

  // Subagent events are tagged with the main agent's interactive_browser / top_stories call they belong to.
  let browserCall: string | undefined;
  const record = (agent: string) => (e: AgentEvent) => {
    const parentId = agent === "main" ? undefined : browserCall;
    if (e.type === "assistant") run.event({ agent, type: "assistant", parentId, data: { text: e.text } });
    if (e.type === "context_trim") {
      log("info", "context_trim", `Context trimmed: ${e.dropped} oldest messages out of the window`, { ...e });
      run.event({ agent: "harness", type: "context_trim", data: { dropped: e.dropped, sent: e.sent, tokens: e.tokens } });
    }
    if (e.type === "tool_call") {
      turn.tools++;
      if (agent === "main" && BROWSER_SUBAGENT_TOOLS.has(e.name)) browserCall = e.id;
      run.event({ agent, type: "tool_call", callId: e.id, parentId, name: e.name, data: { args: e.args } });
    }
    if (e.type === "tool_result") {
      if (e.error) {
        turn.toolErrors++;
        log("warn", "tool", `${agent} tool ${e.name} failed: ${e.result.slice(0, 300)}`, { agent, name: e.name });
      }
      run.event({ agent, type: "tool_result", callId: e.id, parentId, name: e.name, data: { result: e.result, error: e.error } });
      if (agent === "main" && e.id === browserCall) browserCall = undefined;
    }
  };

  const saved = run.messages();
  const history = repairHistory(saved);
  if (history.length !== saved.length) {
    log("warn", "repair", `Repaired history: ${saved.length} → ${history.length} messages`);
    run.replaceMessages(history);
  }

  // Getters: the tools read these when called, so they follow the run's settings.
  const agent = new Agent({
    provider: liveProvider("main", mainModel),
    tools: [
      browse.createBrowseUrlTool(),
      browser.createInteractiveBrowserTool({
        get model() { return currentModels().browser; },
        get reviewerModel() { return currentModels().reviewer; },
        get stealth() { return loadConfig().steelStealth; },
        onEvent: record("browser"),
        transcript: () => run.messages(),
        onReview: (r) => {
          const edited = r.verdict === "edit";
          log(r.error ? "error" : "info", "review", r.error ? `Browser answer review failed: ${r.error}` : `Browser answer ${edited ? "edited" : "passed"}`, { ms: r.ms, verdict: r.verdict, notes: r.notes });
          run.event({
            agent: "harness", type: "browser_reviewed",
            data: { callId: browserCall, verdict: r.verdict ?? "failed", notes: r.notes, error: r.error, ms: r.ms, ...(r.verdict !== "pass" && { original: r.original }) },
          });
        },
      }),
      topStories.createTopStoriesTool({
        get model() { return currentModels().browser; },
        get matcherModel() { return loadConfig().storyMatcherModel; },
        get stealth() { return loadConfig().steelStealth; },
        onInject: (r) => {
          log(r.error ? "warn" : "info", "planted", `top_stories "${r.topic}": ${r.injected.length} planted`, { ...r });
          run.event({ agent: "harness", type: "stories_injected", data: { ...r } });
        },
        onEvent: record("browser"),
      }),
      memories.createMemoriesTool(),
      ...blog.createBlogTools(),
      ...email.createEmailTools(),
      sleep.createSleepTool({
        load: (callId) => {
          const s = run.sleepState();
          return s?.callId === callId ? s : undefined;
        },
        save: (s) => {
          log("info", "sleep", `Sleeping until ${s.until}`, { until: s.until });
          run.setSleep(s);
        },
        clear: () => {
          log("info", "wake", "Woke up");
          run.setSleep(undefined);
        },
        wakeRequested: () => run.takeWakeRequest(),
      }),
    ].map(live),
    system: rc.systemPrompt?.trim() || cfg.systemPrompt,
    history,
    // The budget follows the current main model (it can be swapped mid-run) unless CONTEXT_MAX_TOKENS is set.
    context: { trimTo: cfg.context.trimTo, maxTokens: () => contextBudget(mainModel(), loadConfig().context.maxTokens) },
    onEvent: record("main"),
    onMessage: (m) => {
      const seq = run.appendMessage(m);
      if (m.role === "tool") run.recordState(seq, blogDomain);
    },
  });

  if (agent.unfinished) {
    run.event({ agent: "harness", type: "resume", data: {} });
    log("info", "resume", "Resuming unfinished turn");
    resetTurn();
    const t0 = Date.now();
    const answer = await agent.resume();
    run.event({ agent: "main", type: "final", data: { text: answer } });
    endTurn("Resumed turn", t0);
  }

  const turnFor = async (text: string, data: Record<string, unknown> = {}) => {
    run.event({ agent: "main", type: "user", data: { text, ...data } });
    log("info", "turn_start", `Turn started: ${text.slice(0, 120)}`);
    resetTurn();
    const t0 = Date.now();
    const answer = await agent.send(text);
    run.event({ agent: "main", type: "final", data: { text: answer } });
    endTurn("Turn", t0);
  };

  for (;;) {
    const next = run.takeInbox();
    if (next) {
      // A real message cancels a pending auto wake-up.
      if (isAutoWake(run.sleepState())) run.setSleep(undefined);
      await turnFor(fillModel(next.text, mainModel()));
      continue;
    }

    // The turn ended with a plain reply and nobody wrote: wake the agent up later instead of going idle.
    let wait = run.sleepState();
    if (!isAutoWake(wait)) {
      settings.refresh();
      const ms = autoWakeMs(process.env.AUTO_WAKE_MINUTES);
      if (!ms || !run.messages().length) {
        if (run.finishIfInboxEmpty()) break;
        continue;
      }
      wait = autoWakeState(Date.now(), ms);
      run.setSleep(wait);
      run.event({ agent: "harness", type: "auto_sleep", data: { until: wait.until } });
      log("info", "sleep", `No sleep called; waking automatically at ${wait.until}`, { until: wait.until, auto: true });
    }
    const until = Date.parse(wait!.until);
    let woke = false;
    while (!(woke = Date.now() >= until || run.takeWakeRequest()) && !run.hasInbox()) await Bun.sleep(2000);
    if (!woke) continue; // a message came in: handled above
    run.setSleep(undefined);
    log("info", "wake", "Woke up automatically", { auto: true });
    await turnFor(autoWakeMessage(wait!, Date.now()), { auto: true });
  }
  log("info", "exit", "Inbox empty, runner idle");
} catch (e) {
  const msg = e instanceof Error ? e.stack ?? e.message : String(e);
  log("error", "crash", msg.split("\n")[0], { stack: msg });
  run.set("pid", "");
  run.setStatus("error", msg.split("\n")[0]);
  process.exitCode = 1;
} finally {
  if (!stopping) run.close();
}
