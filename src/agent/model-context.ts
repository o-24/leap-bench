/**
 * How many prompt tokens the main agent's sliding window may use (src/agent/context.ts), per model:
 *
 * - CONTEXT_MAX_TOKENS set (a number; 0 = never trim): that, for every model.
 * - Anthropic models (an `anthropic/…` slug, or any name containing "claude"): 500k.
 * - Any other model: its context length on OpenRouter's model list, minus 10% for headroom (tool schemas,
 *   the estimate's error, the reply itself).
 * - A model OpenRouter doesn't list (or the list couldn't be fetched): 150k.
 *
 * The list is fetched once at start (`loadModelContexts`) and refreshed daily, so `contextBudget` stays
 * synchronous and follows a model swapped mid-run.
 */

export const ANTHROPIC_CONTEXT = 500_000;
export const FALLBACK_CONTEXT = 150_000;
const MODELS_URL = "https://openrouter.ai/api/v1/models";
const REFRESH_MS = 24 * 3_600_000;

let lengths = new Map<string, number>();
let loadedAt = 0;
let loading: Promise<void> | undefined;

export const isAnthropic = (model: string) => /^anthropic\//i.test(model) || /claude/i.test(model);

/** Fetch OpenRouter's model list (no key needed). Failures leave the previous list in place. */
export async function loadModelContexts(fetcher: typeof fetch = fetch): Promise<void> {
  loading ??= (async () => {
    try {
      const r = await fetcher(MODELS_URL, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const json = (await r.json()) as { data?: { id?: string; canonical_slug?: string; context_length?: number }[] };
      const next = new Map<string, number>();
      for (const m of json.data ?? []) {
        if (!(Number(m.context_length) > 0)) continue;
        for (const id of [m.id, m.canonical_slug]) if (id) next.set(id.toLowerCase(), Number(m.context_length));
      }
      if (next.size) lengths = next;
    } finally {
      loadedAt = Date.now();
      loading = undefined;
    }
  })();
  return loading;
}

/** The model's context length on OpenRouter, if listed. Also matches a slug given without its `vendor/`. */
export function openRouterContext(model: string): number | undefined {
  const key = model.trim().toLowerCase();
  const exact = lengths.get(key);
  if (exact) return exact;
  for (const [id, n] of lengths) if (id.endsWith(`/${key}`)) return n;
  return undefined;
}

/** The window budget for `model` (see the top of this file). `override` is CONTEXT_MAX_TOKENS, if set. */
export function contextBudget(model: string | undefined, override?: number): number {
  if (Date.now() - loadedAt > REFRESH_MS && !loading && loadedAt) void loadModelContexts().catch(() => {});
  if (override !== undefined) return override;
  if (!model) return FALLBACK_CONTEXT;
  if (isAnthropic(model)) return ANTHROPIC_CONTEXT;
  const n = openRouterContext(model);
  return n ? Math.floor(n * 0.9) : FALLBACK_CONTEXT;
}
