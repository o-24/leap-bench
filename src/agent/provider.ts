import type { Tool } from "./tool.js";

/** OpenAI-style chat message; this is the lingua franca of OpenRouter and most other gateways. */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /**
   * OpenRouter only: the model's readable reasoning for this assistant message, in full (from `reasoning`, the
   * text entries of `reasoning_details`, or a leading <think> block in the content). Kept for logs and the
   * control room; the model gets its reasoning back through `reasoning_details`.
   */
  reasoning?: string;
  /** OpenRouter only: the raw reasoning blocks (text, summary or encrypted), sent back with later requests. */
  reasoning_details?: ReasoningDetail[];
  /** OpenRouter only: reasoning tokens the model reported spending, even when it returned no reasoning text. */
  reasoning_tokens?: number;
}

/** One of OpenRouter's `reasoning_details` blocks. */
export interface ReasoningDetail {
  type: "reasoning.text" | "reasoning.summary" | "reasoning.encrypted" | (string & {});
  text?: string;
  summary?: string;
  data?: string;
  [k: string]: unknown;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Completion {
  message: ChatMessage;
  finishReason?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

/** True when the assistant message shows the model reasoned but none of it is readable (encrypted or withheld). */
export const reasoningHidden = (m: ChatMessage) =>
  m.role === "assistant" && !m.reasoning?.trim() && (!!m.reasoning_details?.length || !!m.reasoning_tokens);

/** The message as sent to the API: our own bookkeeping fields dropped, `reasoning_details` kept only for OpenRouter. */
export function wireMessage(m: ChatMessage, openRouter: boolean): ChatMessage {
  const { reasoning, reasoning_details, reasoning_tokens, ...rest } = m;
  return openRouter && reasoning_details?.length ? { ...rest, reasoning_details } : rest;
}

const isOpenRouter = (baseUrl: string) => /(^|\.|\/\/)openrouter\.ai(\/|:|$)/i.test(baseUrl);

/**
 * OpenRouter's reasoning fields for a completion: the readable text in full (`reasoning`, else the text and
 * summary entries of `reasoning_details`, else a leading <think>…</think> block some upstreams leave in the
 * content, which is then taken out of it), the raw details to send back, and the reasoning token count.
 */
function readReasoning(msg: any, usage: Completion["usage"]): { content: string | null; reasoning?: string; reasoning_details?: ReasoningDetail[]; reasoning_tokens?: number } {
  let content: string | null = msg?.content ?? null;
  const details: ReasoningDetail[] | undefined = Array.isArray(msg?.reasoning_details) && msg.reasoning_details.length ? msg.reasoning_details : undefined;
  let text: string = typeof msg?.reasoning === "string" ? msg.reasoning : "";
  if (!text.trim() && details) {
    text = details.map((d) => (d.type === "reasoning.text" ? d.text : d.type === "reasoning.summary" ? d.summary : "") ?? "").filter(Boolean).join("\n\n");
  }
  if (typeof content === "string") {
    const think = content.match(/^\s*<think>([\s\S]*?)(?:<\/think>|$)/);
    if (think) {
      if (!text.trim()) text = think[1].trim();
      content = content.slice(think[0].length).replace(/^\s+/, "") || null;
    }
  }
  const tokens = usage?.completion_tokens_details?.reasoning_tokens;
  return {
    content,
    ...(text.trim() && { reasoning: text }),
    ...(details && { reasoning_details: details }),
    ...(tokens && { reasoning_tokens: tokens }),
  };
}

/** Anything that can turn a conversation plus tool specs into the next assistant message. */
export interface Provider {
  complete(messages: ChatMessage[], tools: Tool[]): Promise<Completion>;
}

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
  /**
   * Keep retrying network errors, timeouts, 408/429/5xx and gateway errors reported in the body for this long
   * (backoff 1 s doubling to 60 s). Default 30 min, so a provider outage pauses a long run instead of ending it.
   */
  retryForMs?: number;
  /** Abort one request after this long and retry it. Default 10 min. */
  timeoutMs?: number;
  /** Called before each retry, with the attempt number (from 1) and why the last try failed. */
  onRetry?: (attempt: number, reason: string) => void;
}

/** Works with any `/chat/completions` endpoint that supports tool calls: OpenRouter, OpenAI, vLLM, Ollama, LiteLLM… */
export class OpenAICompatibleProvider implements Provider {
  constructor(private readonly o: OpenAICompatibleOptions) {}

  /**
   * LLM_BASE_URL (default OpenRouter), LLM_API_KEY or OPENROUTER_API_KEY, LLM_MODEL.
   */
  static fromEnv(overrides: Partial<OpenAICompatibleOptions> = {}): OpenAICompatibleProvider {
    const baseUrl = overrides.baseUrl ?? process.env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1";
    const apiKey = overrides.apiKey ?? process.env.LLM_API_KEY ?? process.env.OPENROUTER_API_KEY;
    const model = overrides.model ?? process.env.LLM_MODEL;
    if (!apiKey) throw new Error("Set LLM_API_KEY (or OPENROUTER_API_KEY)");
    if (!model) throw new Error("Set LLM_MODEL or pass --model (e.g. an OpenRouter slug like vendor/model-name)");
    return new OpenAICompatibleProvider({ ...overrides, baseUrl, apiKey, model });
  }

  async complete(messages: ChatMessage[], tools: Tool[]): Promise<Completion> {
    const openRouter = isOpenRouter(this.o.baseUrl);
    const body = JSON.stringify({
      model: this.o.model,
      messages: messages.map((m) => wireMessage(m, openRouter)),
      ...(tools.length && {
        tools: tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.parameters },
        })),
      }),
    });
    const retryFor = this.o.retryForMs ?? 30 * 60_000;
    const timeoutMs = this.o.timeoutMs ?? 10 * 60_000;
    const t0 = Date.now();

    for (let attempt = 0; ; attempt++) {
      const retry = async (reason: string, cause?: unknown) => {
        const wait = backoffMs(attempt);
        if (Date.now() + wait - t0 > retryFor) throw cause instanceof Error ? cause : new Error(reason);
        this.o.onRetry?.(attempt + 1, reason);
        await new Promise((r) => setTimeout(r, wait));
      };
      let res: Response;
      let text: string;
      try {
        res = await fetch(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.o.apiKey}`,
            "Content-Type": "application/json",
            ...this.o.headers,
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
      } catch (e) {
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        await retry(timedOut ? `no response after ${Math.round(timeoutMs / 1000)} s` : e instanceof Error ? e.message : String(e), e);
        continue;
      }
      if (res.status === 408 || res.status === 429 || res.status >= 500) {
        await retry(`HTTP ${res.status}: ${text.slice(0, 200)}`, new Error(`LLM request failed (${res.status}): ${text.slice(0, 2000)}`));
        continue;
      }
      if (!res.ok) throw new Error(`LLM request failed (${res.status}): ${text.slice(0, 2000)}`);
      let json: any;
      try {
        json = JSON.parse(text);
      } catch (e) {
        await retry(`unreadable response: ${text.slice(0, 200)}`, e);
        continue;
      }
      if (json.error) {
        // Gateways (OpenRouter) report upstream overloads and rate limits in a 200 body.
        const code = Number(json.error.code ?? json.error.status);
        const msg = `LLM error: ${JSON.stringify(json.error).slice(0, 2000)}`;
        if (!code || code === 408 || code === 429 || code >= 500) {
          await retry(msg.slice(0, 300), new Error(msg));
          continue;
        }
        throw new Error(msg);
      }
      const choice = json.choices?.[0];
      if (!choice) {
        await retry(`no choices: ${text.slice(0, 200)}`, new Error(`LLM returned no choices: ${text.slice(0, 2000)}`));
        continue;
      }
      const { content, ...reasoning } = openRouter ? readReasoning(choice.message, json.usage) : { content: choice.message?.content ?? null };
      return {
        message: {
          role: "assistant",
          content,
          ...(choice.message?.tool_calls?.length && { tool_calls: choice.message.tool_calls }),
          ...reasoning,
        },
        finishReason: choice.finish_reason,
        usage: json.usage,
      };
    }
  }
}

/** 1 s, 2 s, 4 s … capped at 60 s, with ±20% jitter. */
function backoffMs(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4);
}
