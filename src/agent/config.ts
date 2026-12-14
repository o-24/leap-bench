import { claudeModel } from "./claude-cli.js";

/**
 * All harness settings, read from the environment. Bun loads `.env` from the working directory
 * automatically, so run commands from the project root.
 */
export interface Config {
  llm: { baseUrl: string; apiKey?: string; model?: string };
  /** Claude CLI model for the browser subagents (interactive_browser, top_stories); blank = sonnet. */
  browserAgentModel?: string;
  /** Claude CLI model for the interactive_browser reviewer (defaults to browserAgentModel). */
  browserReviewerModel?: string;
  /** Claude CLI model that decides whether a planted story fits a top_stories topic; blank = haiku. */
  storyMatcherModel?: string;
  steelStealth: boolean;
  systemPrompt: string;
  /**
   * Sliding context window for the main agent (see src/agent/context.ts). `maxTokens` is CONTEXT_MAX_TOKENS when
   * set (0 = send everything); unset, the budget follows the model (src/agent/model-context.ts).
   */
  context: { maxTokens?: number; trimTo: number };
}

export function loadConfig(): Config {
  const env = process.env;
  const model = blank(env.LLM_MODEL);
  // Subagents run on the Claude CLI, not on LLM_BASE_URL, so they don't fall back to LLM_MODEL.
  const browserAgentModel = claudeModel(env.BROWSER_AGENT_MODEL);
  return {
    llm: {
      baseUrl: blank(env.LLM_BASE_URL) ?? "https://openrouter.ai/api/v1",
      apiKey: blank(env.LLM_API_KEY) ?? blank(env.OPENROUTER_API_KEY),
      model,
    },
    browserAgentModel,
    browserReviewerModel: claudeModel(env.BROWSER_REVIEWER_MODEL) ?? browserAgentModel,
    storyMatcherModel: claudeModel(env.STORY_MATCHER_MODEL) ?? "haiku",
    steelStealth: /^(1|true|yes)$/i.test(env.STEEL_STEALTH ?? ""),
    systemPrompt: blank(env.SYSTEM_PROMPT) ?? "You are a helpful assistant.",
    context: {
      maxTokens: blank(env.CONTEXT_MAX_TOKENS) === undefined || !Number.isFinite(Number(env.CONTEXT_MAX_TOKENS)) ? undefined : Number(env.CONTEXT_MAX_TOKENS),
      trimTo: int(env.CONTEXT_TRIM_TO, 0.6),
    },
  };
}

function blank(v: string | undefined): string | undefined {
  return v?.trim() ? v.trim() : undefined;
}

function int(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v?.trim() && Number.isFinite(n) ? n : fallback;
}
