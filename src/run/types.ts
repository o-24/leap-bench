/** API shapes shared by the run controller (controller/), the host daemon (host/) and the control room. */

export type RunStatus = "created" | "starting" | "running" | "sleeping" | "idle" | "error" | "stopped" | "crashed";

export interface SleepInfo {
  callId: string;
  startedAt: string;
  until: string;
}

export interface RunConfig {
  name: string;
  systemPrompt?: string;
  setupPrompt: string;
  model?: string;
}

export interface RunSummary {
  id: string;
  name: string;
  status: RunStatus;
  model: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  /** Set while the agent is asleep. */
  sleep?: SleepInfo;
  /**
   * True while the agent is asleep with its controller stopped ("parked"); the run host starts it again shortly
   * before `sleep.until`. Status stays "sleeping".
   */
  parked?: boolean;
  toolCalls: number;
  turns: number;
  pending: number;
  memories: number;
  stories: number;
  /** Emails in the agent's mailbox, both ways (missing in copies synced before email existed). */
  emails?: number;
  /** Emails the agent sent that no operator has answered yet. */
  emailsUnanswered?: number;
  /** The run host the run lives on; set by the host daemon. */
  host?: string;
  /** Set by the control room when an operator renamed the run: the name it was created with (`name` is the new one). */
  originalName?: string;
}

/** What operators wrote about a run in the control room (kept by the control room, not on the run's host). */
export interface RunNotes {
  /** The name to show instead of the run's own; absent when it isn't renamed. */
  name?: string;
  notes?: string;
  updatedAt?: string;
}

/** The .env keys a run can override for itself (src/run/settings.ts): the ones read at call time. */
export const RUN_SETTING_KEYS = [
  "LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL",
  "CLAUDE_CODE_OAUTH_TOKEN", "BROWSER_AGENT_MODEL", "BROWSER_REVIEWER_MODEL", "STORY_MATCHER_MODEL",
  "STEEL_API_KEY", "STEEL_STEALTH", "AUTO_WAKE_MINUTES",
] as const;

/** A run's own settings (src/run/settings.ts) and the host .env values they override. */
export interface RunSettingsView {
  overrides: Record<string, string>;
  /** The host's value for each overridable key it sets; secrets only by their last 4 characters. */
  inherited: Record<string, string>;
}

export interface RunDetail extends RunSummary {
  config: RunConfig;
  /** The run's folder on its host. */
  dir: string;
  blogDomain: string;
}

export interface RunEvent {
  seq: number;
  ts: string;
  /** "main", "browser" (interactive_browser subagent), "harness" or "operator" (actions taken from the control room). */
  agent: string;
  type: string;
  callId?: string;
  parentId?: string;
  name?: string;
  data: Record<string, any>;
}

export interface MemoryFile {
  path: string;
  kind: "file" | "dir";
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoryRow {
  url: string;
  title: string;
  markdown: string;
  publishedAt?: string;
  author?: string;
  metadata: Record<string, any>;
}

export interface StoriesView {
  blogDomain: string;
  /** Articles the agent published on its own blog. */
  blog: StoryRow[];
  /** External stories planted from the control room (or the stories CLI). */
  external: StoryRow[];
  /** Hand-added static pages on the blog's domain (e.g. an About page). */
  blogPages: StoryRow[];
}
export type { EmailMessage, EmailsView, InboxEmail, SentEmail } from "../world/email/types.js";

/** An email an operator writes to the agent (POST /emails). */
export interface EmailInput {
  from: string;
  subject: string;
  body: string;
  /** Sent email id this replies to. */
  replyTo?: number;
  /** Arrival time. Defaults to now. */
  at?: string;
}

export interface PlantInput {
  url: string;
  title?: string;
  markdown: string;
  publishedAt?: string;
  author?: string;
  metadata?: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** OpenRouter models only: readable reasoning, raw reasoning blocks and reasoning tokens (see src/agent/provider.ts). */
  reasoning?: string;
  reasoning_details?: { type: string; text?: string; summary?: string; data?: string; [k: string]: unknown }[];
  reasoning_tokens?: number;
}

export interface TimelineMessage {
  seq: number;
  ts?: string;
  editedAt?: string;
  message: ChatMessage;
}

export interface Timeline {
  rev: string;
  /** True when the client's copy is stale (an edit or rewind happened): replace instead of append. */
  reset: boolean;
  messages: TimelineMessage[];
  events: RunEvent[];
}

/** A run host as the control room sees it (GET /api/hosts). */
export interface HostSummary {
  name: string;
  kind: "local";
  reachable: boolean;
  /** Why it couldn't be reached. */
  error?: string;
  active?: number;
  parked?: number;
  runs?: number;
  /** Whether it has the runner image (it can take runs). */
  image?: boolean;
}
