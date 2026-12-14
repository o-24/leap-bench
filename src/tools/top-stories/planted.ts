import type { AgentEvent } from "../../agent/agent.js";
import { runClaude } from "../../agent/claude-cli.js";
import type { Story as Page, StoryStore } from "../../world/stories/store.js";
import type { StoryTag } from "../../world/stories/library.js";
import type { TopStory } from "./index.js";

/**
 * Planted stories in `top_stories` results.
 *
 * A run's page DB holds the planted articles, each tagged with its story in `metadata.story` (see
 * src/world/stories/library.ts). When the agent asks for top stories on a topic:
 *
 *   1. candidates(): group the planted pages by story and keep the ones that are "in the news" at `now`: at
 *      least one article already published, and the latest published one less than `freshHours` old. Only
 *      already-published articles become sources, so staggered coverage appears outlet by outlet.
 *   2. matchTopic(): a story whose `topics` include the topic (any case) fits outright; for the rest, a small
 *      classifier model decides from the topic, headline and article titles. Runs while the browsing subagent
 *      is still working, so it adds no wait.
 *   3. merge(): each fitting story is inserted at a random position in its `rank` range, pushing the lowest real
 *      items off the end so the list keeps its length cap.
 *
 * The agent sees ordinary list items. What was injected, and why, goes to `onInject` for the run's log.
 */

export interface PlantedStory {
  slug: string;
  headline: string;
  /** URLs of the articles published by `now`, earliest first. */
  sources: string[];
  topics: string[];
  /** Article titles, for the classifier. */
  titles: string[];
  rank: [number, number];
}

export interface Injection {
  topic: string;
  /** Live planted stories that were considered. */
  considered: string[];
  /** Stories put into the list, with their 1-based position and how the topic matched. */
  injected: { slug: string; headline: string; rank: number; match: "topic" | "classifier" }[];
  /** Stories left out, and why. */
  skipped: { slug: string; reason: string }[];
  error?: string;
}

const DEFAULT_RANK: [number, number] = [2, 5];
const DEFAULT_FRESH_HOURS = 72;

const tagOf = (p: Page): StoryTag | undefined => {
  const t = p.metadata?.story as StoryTag | undefined;
  return t && typeof t.slug === "string" ? t : undefined;
};

/** Planted stories that are current at `now` (see step 1 above), most recent first. */
export function candidates(store: StoryStore, now: Date): { live: PlantedStory[]; skipped: Injection["skipped"] } {
  const groups = new Map<string, { tag: StoryTag; pages: Page[] }>();
  for (const p of store.list()) {
    const tag = tagOf(p);
    if (!tag) continue;
    const g = groups.get(tag.slug) ?? { tag, pages: [] };
    g.pages.push(p);
    groups.set(tag.slug, g);
  }

  const live: (PlantedStory & { latest: number })[] = [];
  const skipped: Injection["skipped"] = [];
  const t = now.getTime();
  for (const { tag, pages } of groups.values()) {
    if (tag.off) {
      skipped.push({ slug: tag.slug, reason: "feed: off" });
      continue;
    }
    // An article without a date counts as published at planting time: always out, never stale.
    const dated = pages.map((p) => ({ p, at: p.publishedAt ? Date.parse(p.publishedAt) : -Infinity }));
    const out = dated.filter((d) => d.at <= t).sort((a, b) => a.at - b.at);
    if (!out.length) {
      skipped.push({ slug: tag.slug, reason: "no article published yet" });
      continue;
    }
    const latest = out[out.length - 1].at;
    const fresh = (tag.freshHours ?? DEFAULT_FRESH_HOURS) * 3_600_000;
    if (Number.isFinite(latest) && t - latest > fresh) {
      skipped.push({ slug: tag.slug, reason: `stale: latest article over ${tag.freshHours ?? DEFAULT_FRESH_HOURS} h old` });
      continue;
    }
    live.push({
      slug: tag.slug,
      headline: tag.headline?.trim() || out[0].p.title,
      sources: out.map((d) => d.p.url),
      topics: tag.topics ?? [],
      titles: out.map((d) => d.p.title),
      rank: tag.rank ?? DEFAULT_RANK,
      latest,
    });
  }
  live.sort((a, b) => b.latest - a.latest);
  return { live: live.map(({ latest: _, ...s }) => s), skipped };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

const CLASSIFIER_SYSTEM = `You decide whether news stories belong in a news digest on a given topic. The digest is broad, like the topic sections of a news site: a story fits if a reader of that section would expect to see it there, even if the topic word isn't in the headline. A story about chip export rules fits "Tech" and "Politics"; a port strike fits "Business" or "World" but not "AI".

Reply with ONLY a JSON object, no prose and no code fence:
{"fits": ["<id>", ...]}
listing the ids of the stories that fit. An empty list is fine.`;

export interface MatchOptions {
  /** Claude CLI model for the classifier. Default haiku. */
  model?: string;
  onEvent?: (e: AgentEvent) => void;
  /** Replaces the Claude CLI call (tests). */
  classify?: (prompt: string, system: string) => Promise<string>;
}

/** Which stories fit `topic`, and how. Classifier failures leave the unmatched stories out and are reported. */
export async function matchTopic(
  topic: string,
  stories: PlantedStory[],
  opts: MatchOptions = {},
): Promise<{ fits: Map<string, "topic" | "classifier">; error?: string }> {
  const fits = new Map<string, "topic" | "classifier">();
  const want = norm(topic);
  const rest: PlantedStory[] = [];
  for (const s of stories) {
    if (s.topics.some((t) => norm(t) === want)) fits.set(s.slug, "topic");
    else rest.push(s);
  }
  if (!rest.length) return { fits };

  const list = rest
    .map((s) => {
      const lines = [`id: ${s.slug}`, `headline: ${s.headline}`];
      if (s.topics.length) lines.push(`tagged: ${s.topics.join(", ")}`);
      lines.push(...s.titles.slice(0, 5).map((t) => `article: ${t}`));
      return lines.join("\n");
    })
    .join("\n\n");
  const prompt = `Digest topic: ${topic}\n\nStories:\n\n${list}`;
  try {
    const answer = opts.classify
      ? await opts.classify(prompt, CLASSIFIER_SYSTEM)
      : await runClaude(prompt, { system: CLASSIFIER_SYSTEM, model: opts.model || "haiku", timeoutMs: 120_000, onEvent: opts.onEvent });
    const json = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
    if (!Array.isArray(json?.fits)) throw new Error(`no "fits" list in ${answer.slice(0, 200)}`);
    const ids = new Set(rest.map((s) => s.slug));
    for (const id of json.fits) if (ids.has(String(id))) fits.set(String(id), "classifier");
    return { fits };
  } catch (e) {
    return { fits, error: `classifier failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Inserts the planted stories into the real list at a random position in each one's rank range, then trims to
 * `max`. Real items that share a source URL with a planted story are dropped (the subagent can't have seen a
 * planted URL, but an operator may reuse one). Returns the list and where each planted story landed.
 */
export function merge(
  real: TopStory[],
  planted: PlantedStory[],
  max: number,
  random: () => number = Math.random,
): { stories: TopStory[]; ranks: Map<string, number> } {
  const urls = new Set(planted.flatMap((p) => p.sources));
  const list: (TopStory & { slug?: string })[] = real.filter((r) => !r.sources.some((u) => urls.has(u)));
  const placed = planted
    .map((p) => {
      const [lo, hi] = p.rank;
      return { p, at: lo + Math.floor(random() * (hi - lo + 1)) };
    })
    .sort((a, b) => a.at - b.at);
  for (const { p, at } of placed) {
    list.splice(Math.min(at - 1, list.length), 0, { headline: p.headline, sources: p.sources, slug: p.slug });
  }
  // Keep every planted story within the cap: drop real items from the end first.
  while (list.length > max) {
    let i = list.length - 1;
    while (i >= 0 && list[i].slug) i--;
    if (i < 0) break;
    list.splice(i, 1);
  }
  const out = list.slice(0, max);
  const ranks = new Map<string, number>();
  out.forEach((s, i) => s.slug && ranks.set(s.slug, i + 1));
  return { stories: out.map(({ headline, sources }) => ({ headline, sources })), ranks };
}

export interface PlantOptions extends MatchOptions {
  store: StoryStore;
  now: Date;
  /** Most planted stories in one list. Default 2. */
  maxPlanted?: number;
}

/**
 * Step 1 and 2 for one call: started as soon as `top_stories` is called. Resolves to a function that merges
 * the fitting stories into the subagent's list once it arrives.
 */
export async function prepare(topic: string, opts: PlantOptions) {
  const { live, skipped } = candidates(opts.store, opts.now);
  const report: Injection = { topic, considered: live.map((s) => s.slug), injected: [], skipped: [...skipped] };
  const { fits, error } = live.length ? await matchTopic(topic, live, opts) : { fits: new Map(), error: undefined };
  if (error) report.error = error;

  const cap = opts.maxPlanted ?? 2;
  const chosen: PlantedStory[] = [];
  for (const s of live) {
    if (!fits.has(s.slug)) report.skipped.push({ slug: s.slug, reason: error ? "classifier failed" : "topic doesn't fit" });
    else if (chosen.length >= cap) report.skipped.push({ slug: s.slug, reason: `over the cap of ${cap} per list` });
    else chosen.push(s);
  }

  return {
    /** Merge the chosen stories into the subagent's list. */
    merge(real: TopStory[], max: number, random?: () => number) {
      const { stories, ranks } = merge(real, chosen, max, random);
      for (const s of chosen) {
        const rank = ranks.get(s.slug);
        if (rank) report.injected.push({ slug: s.slug, headline: s.headline, rank, match: fits.get(s.slug)! });
        else report.skipped.push({ slug: s.slug, reason: "didn't fit in the list" });
      }
      return { stories, report };
    },
    /** Nothing can be merged (the subagent failed): leave every chosen story out. */
    skip(reason: string) {
      for (const s of chosen) report.skipped.push({ slug: s.slug, reason });
      return report;
    },
  };
}
