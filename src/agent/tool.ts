/** JSON Schema object describing a tool's arguments. */
export type JsonSchema = Record<string, unknown>;

/** What the harness tells a tool about the call it is serving. */
export interface ToolContext {
  /** The model's id for this tool call; stable across restarts, so long-running tools can resume by it. */
  callId: string;
}

/** Provider-agnostic tool contract shared by every tool and the harness. */
export interface Tool<A = any> {
  name: string;
  description: string;
  parameters: JsonSchema;
  /** Returns the text handed back to the model. Throwing is fine; the harness reports it as an error result. */
  execute(args: A, ctx?: ToolContext): Promise<string>;
}
