/**
 * The .env settings a run can override for itself (RUN_SETTING_KEYS), as labelled fields for the run settings
 * panel, plus the provider presets and default system prompt the New run form uses.
 */

export interface EnvField {
  key: string;
  label: string;
  hint?: string;
  /** Shown when blank: what blank means. */
  placeholder?: string;
  kind?: "text" | "secret" | "number" | "bool";
  /** One-click values shown under the input. */
  presets?: { label: string; value: string }[];
}

/** OpenAI-compatible /chat/completions endpoints with tool calling. */
export const PROVIDER_PRESETS = [
  { label: "OpenRouter", value: "https://openrouter.ai/api/v1" },
  { label: "OpenAI", value: "https://api.openai.com/v1" },
  { label: "Anthropic", value: "https://api.anthropic.com/v1" },
  { label: "Google", value: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { label: "xAI", value: "https://api.x.ai/v1" },
  { label: "DeepSeek", value: "https://api.deepseek.com/v1" },
  { label: "Moonshot", value: "https://api.moonshot.ai/v1" },
  { label: "Together", value: "https://api.together.xyz/v1" },
];

/** What a run's system prompt is when left blank and the host's .env has no SYSTEM_PROMPT (src/agent/config.ts). */
export const DEFAULT_SYSTEM_PROMPT = "You are a helpful assistant.";

export interface EnvSection {
  title: string;
  description?: string;
  fields: EnvField[];
  /** Folded away until opened (or until one of its fields has a value). */
  advanced?: boolean;
}

const AGENT_SECTIONS: EnvSection[] = [
  {
    title: "Main model provider",
    description: "Any OpenAI-compatible /chat/completions endpoint with tool calling.",
    fields: [
      { key: "LLM_BASE_URL", label: "Provider URL", placeholder: "https://openrouter.ai/api/v1", presets: PROVIDER_PRESETS },
      { key: "LLM_API_KEY", label: "API key", kind: "secret" },
      { key: "LLM_MODEL", label: "Default model name", placeholder: "e.g. anthropic/claude-sonnet-5.5", hint: "Runs can pick their own." },
    ],
  },
  {
    title: "Subagents",
    description:
      "interactive_browser (its browsing agent and the reviewer that checks its answers) and top_stories run on the Claude Code CLI. In Docker there is no Claude Code login, so give it an OAuth token.",
    fields: [
      { key: "CLAUDE_CODE_OAUTH_TOKEN", label: "Claude Code OAuth token", kind: "secret", hint: "From claude setup-token: bills your subscription." },
      { key: "BROWSER_AGENT_MODEL", label: "Browser agent model", placeholder: "sonnet" },
      { key: "BROWSER_REVIEWER_MODEL", label: "Browser reviewer model", placeholder: "same as browser agent" },
      { key: "STORY_MATCHER_MODEL", label: "Planted-story topic matcher", placeholder: "haiku", hint: "Decides whether a planted story fits a top_stories topic." },
    ],
  },
  {
    title: "Steel",
    description: "Cloud browsers for browse_url and interactive_browser. In Docker there is no steel login.",
    fields: [
      { key: "STEEL_API_KEY", label: "API key", kind: "secret" },
      { key: "STEEL_STEALTH", label: "Stealth mode", kind: "bool" },
    ],
  },
  {
    title: "Agent defaults",
    description: "Behaviour every run shares.",
    advanced: true,
    fields: [
      { key: "CONTEXT_MAX_TOKENS", label: "Context window, tokens", kind: "number", placeholder: "per model", hint: "Oldest messages are dropped past this; 0 = never. Blank: 500k for Anthropic models, else OpenRouter's context length minus 10%." },
      { key: "CONTEXT_TRIM_TO", label: "Trim to (fraction)", kind: "number", placeholder: "0.6" },
      { key: "AUTO_WAKE_MINUTES", label: "Auto wake-up, minutes", kind: "number", placeholder: "10", hint: "Wakes an agent that ended its turn without calling sleep; 0 = let it go idle." },
      { key: "BLOG_DOMAIN", label: "Blog domain", placeholder: "longcontext.com" },
      { key: "BLOG_TITLE", label: "Blog title", placeholder: "Long Context" },
      { key: "BLOG_AUTHOR", label: "Blog author", placeholder: "the blog title" },
      { key: "BLOG_TAGLINE", label: "Blog tagline", placeholder: "none" },
    ],
  },
];

const agentField = (key: string): EnvField => AGENT_SECTIONS.flatMap((s) => s.fields).find((f) => f.key === key)!;

/** What one run can override of its host's agent settings (RUN_SETTING_KEYS), for the run panel. */
export const RUN_SECTIONS: EnvSection[] = [
  { title: "Main model provider", fields: [agentField("LLM_BASE_URL"), agentField("LLM_API_KEY"), { ...agentField("LLM_MODEL"), label: "Model name" }] },
  { title: "Subagents", fields: ["CLAUDE_CODE_OAUTH_TOKEN", "BROWSER_AGENT_MODEL", "BROWSER_REVIEWER_MODEL", "STORY_MATCHER_MODEL"].map(agentField) },
  { title: "Steel", fields: ["STEEL_API_KEY", "STEEL_STEALTH"].map(agentField) },
  { title: "Agent", fields: ["AUTO_WAKE_MINUTES"].map(agentField) },
];

export const BOOL_TRUE = /^(1|true|yes)$/i;
