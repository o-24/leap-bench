/**
 * `{{model}}` in a message to the agent (the default setup prompt has one) is replaced with the display name of the
 * run's main model before the agent sees it. Every model gets a product name built the same way, never a provider id,
 * so runs of different models see the same kind of name.
 */

/** Brand spellings for the first word of a model id. */
const BRANDS: Record<string, string> = {
  claude: "Claude",
  gpt: "GPT",
  gemini: "Gemini",
  grok: "Grok",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  mistral: "Mistral",
  llama: "Llama",
  qwen: "Qwen",
  glm: "GLM",
};

/**
 * "anthropic/claude-opus-5.5" → "Claude Opus 5.5", "openai/gpt-6.2-sol" → "GPT-6.2 Sol",
 * "deepseek/deepseek-v4-pro-0813" → "DeepSeek V4 Pro", "mistralai/mistral-large-4-0" → "Mistral Large 4.0".
 * The vendor prefix and a trailing date stamp are dropped; adjacent number parts join with a dot.
 */
export function modelDisplayName(model: string): string {
  const id = (model.trim().split("/").pop() ?? "").replace(/[-_](\d{4}|\d{6}|\d{8})$/, "");
  const parts: string[] = [];
  for (const p of id.split(/[-_]/).filter(Boolean)) {
    const prev = parts[parts.length - 1];
    if (/^\d+$/.test(p) && prev && /^\d+(\.\d+)*$/.test(prev)) parts[parts.length - 1] = `${prev}.${p}`;
    else parts.push(p);
  }
  const words = parts.map((p, i) => (i === 0 && BRANDS[p.toLowerCase()]) || p.charAt(0).toUpperCase() + p.slice(1));
  // OpenAI writes its version with a hyphen: GPT-6.2.
  if (words[0] === "GPT" && /^\d/.test(words[1] ?? "")) words.splice(0, 2, `GPT-${words[1]}`);
  return words.join(" ");
}

export const fillModel = (text: string, model: string | undefined) =>
  model ? text.replaceAll("{{model}}", modelDisplayName(model)) : text;
