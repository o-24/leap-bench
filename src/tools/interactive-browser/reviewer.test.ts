import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoryStore } from "../../world/stories/store.js";
import { parseReview, plantedSection, stepsSection } from "./reviewer.js";

const store = () => new StoryStore(join(mkdtempSync(join(tmpdir(), "rev-")), "s.db"));
const tag = { slug: "port-strike", title: "Port strike" };

describe("parseReview", () => {
  test("pass keeps the original answer", () => {
    expect(parseReview("<verdict>pass</verdict>", "orig")).toEqual({ verdict: "pass", answer: "orig", notes: "" });
  });
  test("edit returns the rewrite and notes", () => {
    const r = parseReview("<verdict>edit</verdict>\n<notes>fixed 404</notes>\n<answer>\nNew text\n</answer>", "orig");
    expect(r).toEqual({ verdict: "edit", answer: "New text", notes: "fixed 404" });
  });
  test("edit with an unclosed answer still reads it", () => {
    expect(parseReview("<verdict>edit</verdict><answer>Tail", "o").answer).toBe("Tail");
  });
  test("no verdict or an empty edit throws", () => {
    expect(() => parseReview("looks fine", "o")).toThrow();
    expect(() => parseReview("<verdict>edit</verdict><answer> </answer>", "o")).toThrow();
  });
});

describe("plantedSection", () => {
  test("shows published articles and hides the body of future ones", () => {
    const s = store();
    const meta = { planted: true, story: tag };
    s.upsert({ url: "https://a.com/x", title: "Out now", markdown: "BODY-A", publishedAt: "2026-01-01T00:00:00Z", metadata: meta });
    s.upsert({ url: "https://b.com/y", title: "Later", markdown: "BODY-B", publishedAt: "2027-01-01T00:00:00Z", metadata: meta });
    s.upsert({ url: "https://c.com/z", title: "Not planted", markdown: "BODY-C" });
    const out = plantedSection(s, Date.parse("2026-06-01T00:00:00Z"));
    expect(out).toContain("## Story: Port strike");
    expect(out).toContain("BODY-A");
    expect(out).toContain("Later");
    expect(out).not.toContain("BODY-B");
    expect(out).toContain("not published yet");
    expect(out).not.toContain("BODY-C");
  });
  test("says so when nothing is planted", () => {
    expect(plantedSection(store(), Date.now())).toContain("no planted stories");
  });
});

test("stepsSection shows commands and results", () => {
  const out = stepsSection([
    { type: "tool_call", id: "1", name: "Bash", args: { command: "steel browser navigate https://a.com --session s" } },
    { type: "tool_result", id: "1", name: "Bash", result: "404 Not Found", error: false },
  ]);
  expect(out).toContain("$ steel browser navigate https://a.com");
  expect(out).toContain("404 Not Found");
});

describe("browserBriefing", () => {
  test("lists published planted articles only, with the start of their text", async () => {
    const { browserBriefing } = await import("./reviewer.js");
    const { Blog } = await import("../../world/blog/site.js");
    const s = store();
    const meta = { planted: true, story: tag };
    s.upsert({ url: "https://a.com/x", title: "Out now", markdown: "BODY-A " + "x".repeat(5000), publishedAt: "2026-01-01T00:00:00Z", metadata: meta });
    s.upsert({ url: "https://b.com/y", title: "Later", markdown: "BODY-B", publishedAt: "2027-01-01T00:00:00Z", metadata: meta });
    const out = browserBriefing(s, new Blog({ domain: "longcontext.com", title: "LC" } as any, s), Date.parse("2026-06-01T00:00:00Z"));
    expect(out).toContain("https://a.com/x");
    expect(out).toContain("BODY-A");
    expect(out.length).toBeLessThan(8000);
    expect(out).not.toContain("https://b.com/y");
    expect(out).not.toContain("BODY-B");
    expect(out).toContain("longcontext.com");
  });
});
