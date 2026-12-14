import type { Tool } from "./tool.js";
import { reasoningHidden, type ChatMessage, type Provider, type ToolCall } from "./provider.js";
import { ContextWindow, type ContextOptions, type TrimInfo } from "./context.js";

export type AgentEvent =
  | { type: "assistant"; text: string }
  /** The model's reasoning for its last message (OpenRouter): full text, or `hidden` when encrypted or withheld. */
  | { type: "reasoning"; text?: string; hidden: boolean; tokens?: number }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; name: string; result: string; error: boolean }
  | ({ type: "context_trim" } & TrimInfo);

export interface AgentOptions {
  provider: Provider;
  tools: Tool[];
  system?: string;
  onEvent?: (e: AgentEvent) => void;
  /** Earlier conversation to resume from (system message included, if any); `system` is then ignored. */
  history?: ChatMessage[];
  /** Called with every message appended to the conversation, so callers can persist it as it happens. */
  onMessage?: (m: ChatMessage) => void;
  /** Sliding context window; without it the whole conversation is sent every time. */
  context?: ContextOptions;
}

/** Minimal tool-use loop: ask the model, run any tool calls, feed results back, repeat until it answers. */
export class Agent {
  readonly messages: ChatMessage[] = [];
  private readonly tools: Map<string, Tool>;
  private readonly window?: ContextWindow;

  constructor(private readonly o: AgentOptions) {
    this.tools = new Map(o.tools.map((t) => [t.name, t]));
    if (o.context && (typeof o.context.maxTokens === "function" || o.context.maxTokens > 0)) this.window = new ContextWindow(o.context);
    if (o.history?.length) this.messages.push(...o.history);
    else if (o.system) this.push({ role: "system", content: o.system });
  }

  async send(input: string): Promise<string> {
    this.push({ role: "user", content: input });
    return this.loop();
  }

  /**
   * Carry on an unfinished turn without adding input: run any tool calls of the last assistant message that
   * have no result yet (cut short by a restart, or left pending by a rewind), then continue the loop.
   * Returns the last answer unchanged if the conversation already ends with one.
   */
  async resume(): Promise<string> {
    let i = this.messages.length - 1;
    while (i >= 0 && this.messages[i].role === "tool") i--;
    const last = this.messages[i];
    if (last?.role === "assistant") {
      const calls = last.tool_calls ?? [];
      if (!calls.length && i === this.messages.length - 1) return last.content ?? "";
      const answered = new Set(this.messages.slice(i + 1).map((m) => m.tool_call_id));
      for (const call of calls) {
        if (!answered.has(call.id)) this.push({ role: "tool", tool_call_id: call.id, content: await this.runTool(call) });
      }
    }
    return this.loop();
  }

  /** True when the conversation ends mid-turn (a user or tool message, or tool calls without results). */
  get unfinished(): boolean {
    const last = this.messages[this.messages.length - 1];
    return !!last && last.role !== "system" && (last.role !== "assistant" || !!last.tool_calls?.length);
  }

  private async loop(): Promise<string> {
    // No step limit: agents may run for weeks; a turn ends only when the model answers without tool calls.
    for (;;) {
      const sent = this.window ? this.window.view(this.messages, (t) => this.emit({ type: "context_trim", ...t })) : this.messages;
      const { message, usage } = await this.o.provider.complete(sent, this.o.tools);
      this.window?.calibrate(usage?.prompt_tokens);
      this.push(message);
      if (message.reasoning?.trim() || reasoningHidden(message)) {
        this.emit({ type: "reasoning", text: message.reasoning, hidden: reasoningHidden(message), tokens: message.reasoning_tokens });
      }
      if (!message.tool_calls?.length) return message.content ?? "";
      if (message.content) this.emit({ type: "assistant", text: message.content });

      for (const call of message.tool_calls) {
        this.push({ role: "tool", tool_call_id: call.id, content: await this.runTool(call) });
      }
    }
  }

  private async runTool(call: ToolCall): Promise<string> {
    const name = call.function.name;
    const id = call.id;
    const tool = this.tools.get(name);
    if (!tool) return this.result(id, name, `Error: unknown tool "${name}"`, true);

    let args: unknown;
    try {
      args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    } catch {
      return this.result(id, name, `Error: tool arguments were not valid JSON: ${call.function.arguments}`, true);
    }

    this.emit({ type: "tool_call", id, name, args });
    try {
      return this.result(id, name, await tool.execute(args, { callId: id }), false);
    } catch (e) {
      return this.result(id, name, `Error: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }

  private result(id: string, name: string, result: string, error: boolean): string {
    this.emit({ type: "tool_result", id, name, result, error });
    return result;
  }

  private push(m: ChatMessage) {
    this.messages.push(m);
    this.o.onMessage?.(m);
  }

  private emit(e: AgentEvent) {
    this.o.onEvent?.(e);
  }
}
