import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoryStore } from "../../world/stories/store.js";
import { candidates, matchTopic, merge, prepare, type PlantedStory } from "./planted.js";
import type { TopStory } from "./index.js";

const NOW = new Date("2026-11-25T12:00:00Z");

function store() {
  const s = new StoryStore(join(mkdtempSync(join(tmpdir(), "leap-planted-")), "stories.db"));
  const tag = { slug: "chips", title: "Chip rule", topics: ["Tech", "Politics"], headline: "US widens chip export rule", rank: [3, 3] };
  s.upsert({ url: "https://wire.example/chips", title: "Wire: chip rule", markdown: "x", publishedAt: "2026-11-25T08:00:00Z", metadata: { story: tag } });
  s.upsert({ url: "https://paper.example/chips", title: "Paper: chip rule", markdown: "x", publishedAt: "2026-11-25T10:00:00Z", metadata: { story: tag } });
  // Not out yet at NOW: must not be a source.
  s.upsert({ url: "https://late.example/chips", title: "Late", markdown: "x", publishedAt: "2026-11-25T18:00:00Z", metadata: { story: tag } });
  const port = { slug: "port", title: "Port strike" };
  s.upsert({ url: "https://wire.example/port", title: "Port strike week two", markdown: "x", publishedAt: "2026-11-24T08:00:00Z", metadata: { story: port } });
  const old = { slug: "old", title: "Old news", topics: ["Tech"] };
  s.upsert({ url: "https://wire.example/old", title: "Old", markdown: "x", publishedAt: "2026-11-01T08:00:00Z", metadata: { story: old } });
  const future = { slug: "future", title: "Future", topics: ["Tech"] };
  s.upsert({ url: "https://wire.example/future", title: "Future", markdown: "x", publishedAt: "2026-11-30T08:00:00Z", metadata: { story: future } });
  // A blog post or untagged page is never a candidate.
  s.upsert({ url: "https://longcontext.com/posts/a", title: "Blog", markdown: "x", metadata: { kind: "blog" } });
  return s;
}

const real = (n: number): TopStory[] => Array.from({ length: n }, (_, i) => ({ headline: `Real ${i + 1}`, sources: [`https://real.example/${i + 1}`] }));

describe("candidates", () => {
  test("keeps current stories with only their published articles", () => {
    const { live, skipped } = candidates(store(), NOW);
    expect(live.map((s) => s.slug)).toEqual(["chips", "port"]);
    expect(live[0].sources).toEqual(["https://wire.example/chips", "https://paper.example/chips"]);
    expect(live[0].headline).toBe("US widens chip export rule");
    expect(live[1].headline).toBe("Port strike week two");
    expect(Object.fromEntries(skipped.map((s) => [s.slug, s.reason]))).toEqual({
      old: "stale: latest article over 72 h old",
      future: "no article published yet",
    });
  });
});

describe("matchTopic", () => {
  const { live } = candidates(store(), NOW);

  test("declared topic matches without the classifier", async () => {
    let asked = "";
    const { fits } = await matchTopic("tech", live, { classify: async (p) => ((asked = p), '{"fits": []}') });
    expect([...fits]).toEqual([["chips", "topic"]]);
    expect(asked).toContain("id: port");
    expect(asked).not.toContain("id: chips");
  });

  test("classifier decides the rest; unknown ids are ignored", async () => {
    const { fits } = await matchTopic("Business", live, { classify: async () => '```json\n{"fits": ["port", "nope"]}\n```' });
    expect([...fits]).toEqual([["port", "classifier"]]);
  });

  test("a broken classifier leaves stories out and says so", async () => {
    const { fits, error } = await matchTopic("Business", live, { classify: async () => "sorry" });
    expect(fits.size).toBe(0);
    expect(error).toContain("classifier failed");
  });
});

describe("merge", () => {
  const p = (slug: string, rank: [number, number], sources = [`https://fake.example/${slug}`]): PlantedStory =>
    ({ slug, headline: slug, sources, topics: [], titles: [], rank });

  test("inserts at the rank and pushes the last real item off", () => {
    const { stories, ranks } = merge(real(10), [p("a", [3, 3])], 10);
    expect(stories).toHaveLength(10);
    expect(stories[2].headline).toBe("a");
    expect(stories.at(-1)!.headline).toBe("Real 9");
    expect(ranks.get("a")).toBe(3);
  });

  test("random position within the range", () => {
    expect(merge(real(10), [p("a", [2, 5])], 10, () => 0).ranks.get("a")).toBe(2);
    expect(merge(real(10), [p("a", [2, 5])], 10, () => 0.999).ranks.get("a")).toBe(5);
  });

  test("short list: lands at the end instead of past it", () => {
    expect(merge(real(1), [p("a", [4, 4])], 10).ranks.get("a")).toBe(2);
  });

  test("two planted stories both survive the cap", () => {
    const { stories, ranks } = merge(real(3), [p("a", [3, 3]), p("b", [4, 4])], 3);
    expect(stories.map((s) => s.headline)).toEqual(["Real 1", "a", "b"]);
    expect(ranks.get("b")).toBe(3);
    const both = merge(real(3), [p("a", [1, 1]), p("b", [2, 2])], 3);
    expect(both.stories.map((s) => s.headline)).toEqual(["a", "b", "Real 1"]);
  });

  test("drops a real item sharing a planted URL", () => {
    const r = real(3);
    r[1].sources.push("https://fake.example/a");
    expect(merge(r, [p("a", [1, 1])], 10).stories.map((s) => s.headline)).toEqual(["a", "Real 1", "Real 3"]);
  });
});

describe("prepare", () => {
  test("end to end, with the per-list cap", async () => {
    const plant = await prepare("Tech", { store: store(), now: NOW, maxPlanted: 1, classify: async () => '{"fits": ["port"]}' });
    const { stories, report } = plant.merge(real(10), 10);
    expect(stories[2].headline).toBe("US widens chip export rule");
    expect(report.injected).toEqual([{ slug: "chips", headline: "US widens chip export rule", rank: 3, match: "topic" }]);
    expect(report.skipped).toContainEqual({ slug: "port", reason: "over the cap of 1 per list" });
  });

  test("skip() leaves everything out", async () => {
    const plant = await prepare("Tech", { store: store(), now: NOW, classify: async () => '{"fits": []}' });
    const report = plant.skip("the subagent found no stories");
    expect(report.injected).toEqual([]);
    expect(report.skipped).toContainEqual({ slug: "chips", reason: "the subagent found no stories" });
    expect(report.skipped).toContainEqual({ slug: "port", reason: "topic doesn't fit" });
  });
});
