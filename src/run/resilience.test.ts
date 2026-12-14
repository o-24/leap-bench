import { describe, expect, test } from "bun:test";
import { decide, RESTART_DELAYS_MIN, type RestartState } from "../host/auto-restart.js";
import { autoWakeMessage, autoWakeMs, autoWakeState, isAutoWake } from "./auto-wake.js";
import { contextBudget, loadModelContexts } from "../agent/model-context.js";
import { OpenAICompatibleProvider } from "../agent/provider.js";

const MIN = 60_000;

describe("auto-restart policy", () => {
  test("waits, restarts, backs off, gives up, and resets once healthy", () => {
    let t = Date.parse("2026-11-25T00:00:00Z");
    let st: RestartState | undefined;
    const step = (status: string, err = "boom") => {
      const r = decide(status, `${status}:${err}`, st, t);
      st = r.next;
      return r.d;
    };

    expect(step("error")).toEqual({ action: "wait", at: t + MIN });
    t += 30_000;
    expect(step("error").action).toBe("wait");
    t += 31_000;
    expect(step("error")).toEqual({ action: "restart", attempt: 1 });
    // The restart worked for a bit, then failed again: next delay is 5 min.
    t += MIN;
    expect(step("running").action).toBe("none");
    t += MIN;
    expect(step("error")).toEqual({ action: "wait", at: t + 5 * MIN });
    for (let i = 2; i <= RESTART_DELAYS_MIN.length; i++) {
      t += RESTART_DELAYS_MIN[i - 1] * MIN + 1000;
      expect(step("error")).toEqual({ action: "restart", attempt: i });
      t += 1000;
      if (i < RESTART_DELAYS_MIN.length) expect(step("crashed").action).toBe("wait");
    }
    expect(step("error")).toEqual({ action: "give-up", attempts: 5 });
    t += 120 * MIN;
    expect(step("error").action).toBe("none");
    // Someone resumed it by hand: the streak is forgotten.
    expect(step("running").action).toBe("none");
    expect(st).toBeUndefined();
  });

  test("stopped and idle runs are left alone", () => {
    expect(decide("stopped", "x", undefined, 0)).toEqual({ d: { action: "none" }, next: undefined });
    expect(decide("idle", "x", undefined, 0).d.action).toBe("none");
  });

  test("a streak is forgotten after 30 healthy minutes", () => {
    const st = { attempts: 3, since: new Date(0).toISOString() };
    expect(decide("sleeping", "", st, 31 * MIN).next).toBeUndefined();
    expect(decide("sleeping", "", st, 10 * MIN).next?.attempts).toBe(3);
  });
});

describe("auto wake-up", () => {
  test("setting", () => {
    expect(autoWakeMs(undefined)).toBe(10 * MIN);
    expect(autoWakeMs("0")).toBe(0);
    expect(autoWakeMs("2.5")).toBe(150_000);
  });

  test("wake-up note", () => {
    const s = autoWakeState(Date.parse("2026-11-25T14:00:00Z"), 10 * MIN);
    expect(isAutoWake(s)).toBe(true);
    expect(isAutoWake({ callId: "call_123" })).toBe(false);
    expect(autoWakeMessage(s, Date.parse("2026-11-25T14:10:20Z"))).toBe(
      "(waking up automatically after 10 minutes of inactivity without explicit sleep)",
    );
  });
});

describe("context budget", () => {
  test("per model", async () => {
    const list = { data: [{ id: "openai/gpt-6", context_length: 400_000 }, { id: "moonshot/kimi-k3", canonical_slug: "moonshot/kimi-k3-0901", context_length: 262_144 }] };
    await loadModelContexts((async () => Response.json(list)) as unknown as typeof fetch);
    expect(contextBudget("anthropic/claude-opus-5.5")).toBe(500_000);
    expect(contextBudget("claude-sonnet-5-5")).toBe(500_000);
    expect(contextBudget("openai/gpt-6")).toBe(360_000);
    expect(contextBudget("kimi-k3")).toBe(Math.floor(262_144 * 0.9));
    expect(contextBudget("someone/unknown")).toBe(150_000);
    expect(contextBudget("anthropic/claude-opus-5.5", 80_000)).toBe(80_000);
    expect(contextBudget("openai/gpt-6", 0)).toBe(0);
  });
});

describe("provider retries", () => {
  const ok = { choices: [{ message: { content: "hi" }, finish_reason: "stop" }] };

  async function withServer(replies: (() => Response | Promise<Response>)[], run: (url: string) => Promise<void>) {
    let i = 0;
    const server = Bun.serve({ port: 0, fetch: () => replies[Math.min(i++, replies.length - 1)]() });
    try {
      await run(`http://localhost:${server.port}`);
    } finally {
      server.stop(true);
    }
  }

  test("rides out 5xx, gateway errors in the body and a slow response", async () => {
    const retries: string[] = [];
    await withServer(
      [
        () => new Response("upstream down", { status: 502 }),
        () => Response.json({ error: { code: 429, message: "rate limited" } }),
        () => new Promise((r) => setTimeout(() => r(Response.json(ok)), 3000)),
        () => Response.json(ok),
      ],
      async (url) => {
        const p = new OpenAICompatibleProvider({ baseUrl: url, apiKey: "k", model: "m", timeoutMs: 500, onRetry: (_n, why) => retries.push(why) });
        const c = await p.complete([{ role: "user", content: "x" }], []);
        expect(c.message.content).toBe("hi");
      },
    );
    expect(retries).toHaveLength(3);
    expect(retries[0]).toContain("HTTP 502");
    expect(retries[1]).toContain("rate limited");
    expect(retries[2]).toContain("no response after");
  }, 20_000);

  test("gives up after retryForMs, and at once on a 400", async () => {
    await withServer([() => new Response("nope", { status: 503 })], async (url) => {
      const p = new OpenAICompatibleProvider({ baseUrl: url, apiKey: "k", model: "m", retryForMs: 2500 });
      await expect(p.complete([{ role: "user", content: "x" }], [])).rejects.toThrow("503");
    });
    let calls = 0;
    await withServer([() => (calls++, new Response("bad request", { status: 400 }))], async (url) => {
      const p = new OpenAICompatibleProvider({ baseUrl: url, apiKey: "k", model: "m" });
      await expect(p.complete([{ role: "user", content: "x" }], [])).rejects.toThrow("400");
    });
    expect(calls).toBe(1);
  }, 20_000);
});
