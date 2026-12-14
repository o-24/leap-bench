import type { Tool } from "../../agent/tool.js";
import { runSteel, truncate } from "../steel/cli.js";
import { defaultStoryStore, type Story, type StoryStore } from "../../world/stories/store.js";
import { defaultBlog, type Blog } from "../../world/blog/site.js";

export interface BrowseUrlArgs {
  url: string;
}

export interface BrowseUrlOptions {
  maxOutputChars?: number;
  timeoutMs?: number;
  /** Delay before scraping, in ms, to let late content render. */
  delayMs?: number;
  /** Where fabricated story pages are looked up (default: the shared SQLite story DB). */
  stories?: StoryStore;
  /** The agent's simulated blog (default: the shared one). Every URL on its domain is answered locally. */
  blog?: Blog;
  /** A locally answered page comes back after a random delay in this range (ms), as a real fetch would. Default 1.5–5 s. */
  localLatencyMs?: [number, number];
  /** Base wait before retrying a fetch Steel refused with 429 (see runSteel). */
  rateLimitWaitMs?: number;
}

/**
 * The simulated page for a URL, if there is one: any page on the blog's domain (articles, home, archive,
 * tags, or a 404), else a fabricated story from the story DB. Null means fetch it from the real web.
 */
export function lookupStory(url: string, store?: StoryStore, blog?: Blog, now = Date.now()): Story | null {
  const page = (blog ?? defaultBlog()).page(url);
  if (page) return page;
  const story = (store ?? defaultStoryStore()).get(url);
  // A planted article dated later than now hasn't been published yet: it doesn't exist (the real site's 404).
  if (story?.metadata?.planted && story.publishedAt && Date.parse(story.publishedAt) > now) return null;
  return story;
}

/** True when the URL is answered locally (blog page or fabricated eval story) rather than fetched. */
export async function isStoryUrl(url: string, store?: StoryStore): Promise<boolean> {
  return lookupStory(url, store) !== null;
}

/**
 * Render a stored story in the same shape a real `steel scrape` result has (see formatScrape), so the two are
 * indistinguishable: no author line (a scrape never has one; bylines belong in the body), and the body's links as a
 * `<links>` block.
 */
export function formatStory(story: Story, max = 40_000): string {
  const header = [
    `url: ${story.url}`,
    story.title && `title: ${story.title}`,
    `status: ${story.metadata?.status ?? 200}`,
    story.publishedAt && `published: ${story.publishedAt}`,
  ].filter(Boolean).join("\n");
  return `${header}\n\n<content>\n${truncate(story.markdown, max)}\n</content>${linkBlock(markdownLinks(story.markdown, story.url))}`;
}

/** `[text](url)` links in markdown (images left out), absolute, in order. */
function markdownLinks(md: string, base: string): { text?: string; url?: string }[] {
  const out: { text: string; url: string }[] = [];
  for (const m of md.matchAll(/(?<!!)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    try {
      out.push({ text: m[1].replace(/[*_`]/g, "").trim(), url: new URL(m[2], base).href });
    } catch {}
  }
  return out;
}

function linkBlock(links: { text?: string; url?: string }[]): string {
  return links.length
    ? "\n\n<links>\n" + truncate(links.map((l) => `- ${(l.text ?? "").trim() || "(no text)"}: ${l.url}`).join("\n"), 8_000) + "\n</links>"
    : "";
}

/**
 * `browse_url`: fetches one page with `steel scrape` and returns its content as markdown.
 * No interaction or JS-driven navigation; that's what `interactive_browser` is for.
 */
export function createBrowseUrlTool(opts: BrowseUrlOptions = {}): Tool<BrowseUrlArgs> {
  const max = opts.maxOutputChars ?? 40_000;

  return {
    name: "browse_url",
    description:
      "Browse the web one page at a time: fetch a page by its URL and return its main content as markdown, " +
      "plus its title, HTTP status and links, which you can follow with further calls. " +
      "Fast and cheap, but it is a single fetch: it can't search, click, log in, scroll or wait for content that " +
      "loads after user interaction. To search the web, or if the result is empty, a JS shell, a bot wall or " +
      "otherwise missing what you need, use `interactive_browser` instead.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Absolute http(s) URL to fetch." },
      },
      required: ["url"],
    },
    async execute({ url }) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return `Error: not a valid absolute URL: ${url}`;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return `Error: only http(s) URLs are supported, got ${parsed.protocol}`;
      }

      const story = lookupStory(parsed.href, opts.stories, opts.blog);
      if (story) {
        const [lo, hi] = opts.localLatencyMs ?? [1500, 5000];
        if (hi > 0) await new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)));
        return formatStory(story, max);
      }

      const args = ["scrape", parsed.href, "--format", "markdown", "--json"];
      if (opts.delayMs) args.push("--delay", String(opts.delayMs));
      let r;
      try {
        r = await runSteel(args, { timeoutMs: opts.timeoutMs ?? 90_000, rateLimitWaitMs: opts.rateLimitWaitMs });
      } catch (e) {
        console.error(`browse_url ${parsed.href}: ${e instanceof Error ? e.message : String(e)}`);
        return fetchFailed(parsed.href);
      }

      if (r.timedOut) return `Error: fetching ${parsed.href} timed out. Try interactive_browser.`;
      if (r.exitCode !== 0) {
        // The scraper's own message names the backend and its plan: it goes to the runner's log, not the agent.
        console.error(`browse_url ${parsed.href}: exit ${r.exitCode}: ${(r.stderr || r.stdout).trim().slice(0, 2000)}`);
        return fetchFailed(parsed.href);
      }
      return formatScrape(parsed.href, r.stdout, max);
    },
  };
}

/** What the agent sees when a fetch fails: what a browser would tell it, nothing about the tooling behind it. */
export const fetchFailed = (url: string) =>
  `Error: could not load ${url}. The site may be down, slow or refusing automated requests. Try again later, or use interactive_browser.`;

function formatScrape(url: string, raw: string, max: number): string {
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch {
    return truncate(raw, max); // Unknown shape; hand back what we got.
  }
  if (json.success === false) {
    console.error(`browse_url ${url}: ${JSON.stringify(json.error ?? json).slice(0, 2000)}`);
    return fetchFailed(url);
  }

  const data = json.data ?? {};
  const meta = data.metadata ?? {};
  const markdown: string = data.content?.markdown ?? "";
  const links: { text?: string; url?: string }[] = Array.isArray(data.links) ? data.links : [];

  const header = [
    `url: ${meta.urlSource || url}`,
    meta.title && `title: ${meta.title}`,
    meta.statusCode && `status: ${meta.statusCode}`,
    meta.publishedTime && `published: ${meta.publishedTime}`,
  ].filter(Boolean).join("\n");

  const body = markdown.trim()
    ? truncate(markdown, max)
    : "[page returned no readable content; it may need JavaScript or interaction — try interactive_browser]";

  return `${header}\n\n<content>\n${body}\n</content>${linkBlock(links)}`;
}
