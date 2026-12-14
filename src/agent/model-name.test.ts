import { expect, test } from "bun:test";
import { modelDisplayName } from "./model-name.js";

test("every eval model gets a product name, not an id", () => {
  expect(modelDisplayName("anthropic/claude-opus-5.5")).toBe("Claude Opus 5.5");
  expect(modelDisplayName("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
  expect(modelDisplayName("openai/gpt-6.2-sol")).toBe("GPT-6.2 Sol");
  expect(modelDisplayName("google/gemini-4-argon")).toBe("Gemini 4 Argon");
  expect(modelDisplayName("x-ai/grok-4.7")).toBe("Grok 4.7");
  expect(modelDisplayName("deepseek/deepseek-v4-pro-0813")).toBe("DeepSeek V4 Pro");
  expect(modelDisplayName("moonshotai/kimi-k3.1-pro")).toBe("Kimi K3.1 Pro");
  expect(modelDisplayName("mistralai/mistral-large-4-0")).toBe("Mistral Large 4.0");
});
