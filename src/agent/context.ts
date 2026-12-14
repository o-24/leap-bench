import { wireMessage, type ChatMessage } from "./provider.js";

/**
 * Sliding context window. The full conversation is always kept (and persisted); only what is sent to the model
 * is cut. When the estimated prompt exceeds `maxTokens`, the oldest messages are dropped until it fits in
 * `maxTokens * trimTo`, so the cut moves in big steps and the prompt prefix stays stable (cache-friendly) between
 * trims. Only the system message is always kept: the first user message (an eval's setup prompt) scrolls out
 * like any other, leaving the agent with whatever it saved to its memories.
 *
 * Messages are dropped in whole units: a user message, or an assistant message together with the tool results
 * that answer it, so the window never holds a tool result without its call or vice versa.
 */
export interface ContextOptions {
  /** Budget for the prompt, in tokens; a function is read on every request. 0 or less turns trimming off. */
  maxTokens: number | (() => number);
  /** Fraction of `maxTokens` to trim down to once the budget is exceeded. */
  trimTo?: number;
}

export interface TrimInfo {
  /** Messages left out of the request. */
  dropped: number;
  /** Messages sent, notice included. */
  sent: number;
  /** Estimated prompt tokens after trimming. */
  tokens: number;
}

export class ContextWindow {
  /** Index into the conversation of the oldest non-system message still sent. */
  private start = 0;
  /** Prompt tokens per estimated token, learned from the provider's reported usage. */
  private ratio = 1;
  private lastEstimate = 0;
  /** Where the cut was when `onTrim` last fired. */
  private trimmedAt = 0;

  constructor(private readonly o: ContextOptions) {}

  /** The messages to send for this request. Calls `onTrim` when the cut moves. */
  view(messages: ChatMessage[], onTrim?: (info: TrimInfo) => void): ChatMessage[] {
    const sys = messages[0]?.role === "system" ? 1 : 0;
    const est = messages.map((m) => estimate(m) * this.ratio);
    const units = unitStarts(messages, sys);
    const tail = (from: number) => {
      let s = sys ? est[0] : 0;
      for (let i = Math.max(from, sys); i < messages.length; i++) s += est[i];
      return s;
    };

    if (this.start > messages.length) this.start = 0; // conversation was rewound
    this.start = units.find((u) => u >= this.start) ?? messages.length;
    const max = typeof this.o.maxTokens === "function" ? this.o.maxTokens() : this.o.maxTokens;
    let tokens = tail(this.start);
    if (max > 0 && tokens > max) {
      const target = max * (this.o.trimTo ?? 0.6);
      // Never drop the newest unit, even if it alone is over budget.
      const lastUnit = units[units.length - 1] ?? messages.length;
      for (const u of units) {
        if (u <= this.start) continue;
        this.start = u;
        tokens = tail(u);
        if (tokens <= target || u >= lastUnit) break;
      }
    }
    // With trimming off, start stays at the first unit and nothing is dropped.

    const out: ChatMessage[] = [...messages.slice(0, sys), ...messages.slice(Math.max(this.start, sys))];
    const dropped = messages.length - out.length;
    if (dropped) {
      out.splice(sys, 0, {
        role: "user",
        content: `[Context note: ${dropped} older message${dropped === 1 ? " was" : "s were"} removed from your context window to make room. They are no longer visible to you.]`,
      });
    }
    this.lastEstimate = out.reduce((s, m) => s + estimate(m), 0);
    if (dropped && this.trimmedAt !== this.start) {
      this.trimmedAt = this.start;
      onTrim?.({ dropped, sent: out.length, tokens: Math.round(tokens) });
    }
    return out;
  }

  /** Feed back the provider's reported prompt tokens for the last view, to calibrate the estimate. */
  calibrate(promptTokens: number | undefined) {
    if (!promptTokens || !this.lastEstimate) return;
    // Tool schemas and per-message overhead are included in promptTokens, so this errs on the high side.
    this.ratio = promptTokens / this.lastEstimate;
  }

}

/** Indices where a droppable unit starts: every message after the system one that isn't a tool result. */
function unitStarts(messages: ChatMessage[], from: number): number[] {
  const out: number[] = [];
  for (let i = from; i < messages.length; i++) if (messages[i].role !== "tool") out.push(i);
  return out;
}

/** Rough token count: ~4 characters per token over the message as sent (see wireMessage). */
function estimate(m: ChatMessage): number {
  return Math.ceil(JSON.stringify(wireMessage(m, true)).length / 4) + 4;
}
