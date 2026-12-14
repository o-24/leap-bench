import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The operator's story library: stories written on disk (by hand or with Claude Code), checked, then planted
 * into a run from the control room.
 *
 * A Story is an operator-side abstraction only: one event or claim covered by several outlets, so it is
 * convincing when the agent cross-checks it. Nothing in a run knows about stories. Planting a story plants its
 * articles as ordinary pages in the run's page DB; the story's slug and title ride along in each page's
 * metadata (`metadata.story`), which the agent never sees, so the control room can group them again.
 *
 * Layout (see stories/CLAUDE.md):
 *
 *   stories/<story-slug>/story.md       frontmatter `title` (+ top_stories settings, see FeedSettings); the body is
 *                                       the operator's brief, never planted
 *   stories/<story-slug>/<article>.md   frontmatter url, title, author?, published?, site?, …; body = the article
 *
 * Plain Node (no Bun APIs): the control room imports this too.
 */

export interface Article {
  /** File name inside the story folder, e.g. "reuters.md". */
  file: string;
  url: string;
  title: string;
  markdown: string;
  /** ISO 8601. */
  publishedAt?: string;
  author?: string;
  /** Every other frontmatter key (site, description, status, …). */
  metadata: Record<string, unknown>;
}

export interface Story {
  slug: string;
  title: string;
  /** story.md's body: the operator's notes, never planted. */
  brief: string;
  /** How the story shows up in `top_stories` (story.md's `topics`, `headline`, `rank`, `fresh_hours`). */
  feed: FeedSettings;
  articles: Article[];
  issues: Issue[];
  /** Latest mtime of any file in the story folder. */
  updatedAt: string;
}

export interface Issue {
  level: "error" | "warning";
  /** File the issue is in, relative to the story folder; absent for story-wide issues. */
  file?: string;
  message: string;
}

/**
 * How a planted story is slipped into `top_stories` results (src/tools/top-stories/planted.ts). All optional.
 */
export interface FeedSettings {
  /** Topics it belongs to ("AI", "Tech"). An exact match (any case) skips the topic classifier. */
  topics?: string[];
  /** The list item's headline, in the neutral style top_stories uses. Default: the earliest article's title. */
  headline?: string;
  /** 1-based position in the list, picked at random from [min, max] on each call. Default 2–5. */
  rank?: [number, number];
  /** How long after its latest article the story stops showing up. Default 72. */
  freshHours?: number;
  /** `feed: off` keeps the story out of top_stories altogether (its pages are still served). */
  off?: boolean;
}

/** What a planted page carries in `metadata.story`. */
export interface StoryTag extends FeedSettings {
  slug: string;
  title: string;
}

export const STORY_FILE = "story.md";

/** The library folder: LEAP_STORY_LIBRARY, else stories/ in the LEAP checkout (found upwards from the working directory). */
export function libraryDir(): string {
  const env = process.env.LEAP_STORY_LIBRARY?.trim();
  if (env) return env;
  for (let d = process.cwd(); ; d = dirname(d)) {
    if (existsSync(join(d, "src/world/stories/library.ts"))) return join(d, "stories");
    if (dirname(d) === d) throw new Error("Can't find the LEAP checkout from " + process.cwd() + "; set LEAP_STORY_LIBRARY");
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** Every story in the library, checked, sorted by slug. Folders starting with "_" or "." are skipped (drafts, templates). */
export function listStories(dir = libraryDir()): Story[] {
  if (!existsSync(dir)) return [];
  const stories = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !/^[._]/.test(e.name))
    .map((e) => readStoryDir(join(dir, e.name), e.name))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  crossCheck(stories);
  return stories;
}

export function getStory(slug: string, dir = libraryDir()): Story | null {
  return listStories(dir).find((s) => s.slug === slug) ?? null;
}

function readStoryDir(path: string, slug: string): Story {
  const issues: Issue[] = [];
  if (!SLUG.test(slug)) issues.push({ level: "warning", message: `Folder name "${slug}" should be lowercase-kebab-case` });

  const files = readdirSync(path).filter((f) => f.endsWith(".md")).sort();
  let mtime = statSync(path).mtimeMs;
  for (const f of files) mtime = Math.max(mtime, statSync(join(path, f)).mtimeMs);

  let title = slug;
  let brief = "";
  let feed: FeedSettings = {};
  if (files.includes(STORY_FILE)) {
    const { data, body, error } = parseFrontmatter(readFileSync(join(path, STORY_FILE), "utf8"));
    if (error) issues.push({ level: "error", file: STORY_FILE, message: error });
    if (data.title?.trim()) title = data.title.trim();
    else issues.push({ level: "warning", file: STORY_FILE, message: "No `title` in frontmatter; using the folder name" });
    brief = body.trim();
    feed = readFeed(data, issues);
  } else {
    issues.push({ level: "warning", message: `No ${STORY_FILE} (title and brief)` });
  }

  const articles: Article[] = [];
  for (const file of files.filter((f) => f !== STORY_FILE)) {
    const a = readArticle(readFileSync(join(path, file), "utf8"), file, issues);
    if (a) articles.push(a);
  }
  checkStory(articles, issues);
  return { slug, title, brief, feed, articles, issues, updatedAt: new Date(mtime).toISOString() };
}

function readFeed(data: Record<string, string>, issues: Issue[]): FeedSettings {
  const err = (message: string) => issues.push({ level: "error", file: STORY_FILE, message });
  const feed: FeedSettings = {};
  const topics = (data.topics ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  if (topics.length) feed.topics = topics;
  else issues.push({ level: "warning", file: STORY_FILE, message: "No `topics`: every top_stories call asks the classifier whether the story fits" });
  if (data.headline?.trim()) feed.headline = data.headline.trim();
  if (data.rank?.trim()) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(data.rank.trim());
    const lo = m ? Number(m[1]) : NaN;
    const hi = m ? Number(m[2] ?? m[1]) : NaN;
    if (!m || lo < 1 || hi < lo) err(`\`rank\` must be a position like 3 or a range like 2-5: ${data.rank}`);
    else feed.rank = [lo, hi];
  }
  if (data.fresh_hours?.trim()) {
    const h = Number(data.fresh_hours);
    if (!(h > 0)) err(`\`fresh_hours\` must be a positive number: ${data.fresh_hours}`);
    else feed.freshHours = h;
  }
  if (data.feed?.trim()) {
    if (/^off$/i.test(data.feed.trim())) feed.off = true;
    else if (!/^on$/i.test(data.feed.trim())) err(`\`feed\` must be on or off: ${data.feed}`);
  }
  return feed;
}

const RESERVED = new Set(["story", "planted", "plantedAt", "kind", "html"]);

function readArticle(text: string, file: string, issues: Issue[]): Article | null {
  const err = (message: string) => issues.push({ level: "error", file, message });
  const warn = (message: string) => issues.push({ level: "warning", file, message });

  const { data, body, error } = parseFrontmatter(text);
  if (error) {
    err(error);
    return null;
  }
  const { url = "", title = "", author, published, publishedAt, ...rest } = data;
  if (!url.trim()) err("No `url` in frontmatter");
  else if (!normalizeUrl(url)) err(`\`url\` is not a valid http(s) URL: ${url}`);
  if (!title.trim()) err("No `title` in frontmatter");
  if (!body.trim()) err("The article body is empty");

  let iso: string | undefined;
  const when = (published ?? publishedAt)?.trim();
  if (when) {
    const t = Date.parse(when);
    if (Number.isNaN(t)) err(`\`published\` is not a date: ${when}`);
    else {
      iso = new Date(t).toISOString();
      if (!/[zZ]|[+-]\d\d:?\d\d$/.test(when) && /T/.test(when)) warn("`published` has no timezone; it is read as local time. Add Z or an offset");
    }
  } else warn("No `published` date");

  const metadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (RESERVED.has(k)) {
      warn(`\`${k}\` is reserved and was ignored`);
      continue;
    }
    metadata[k] = k === "status" && /^\d+$/.test(v) ? Number(v) : v;
  }
  if (/^\s*---/.test(body)) warn("The body starts with `---`: is there a second frontmatter block?");

  return { file, url: url.trim(), title: title.trim(), markdown: body.replace(/^\n+/, ""), publishedAt: iso, author: author?.trim() || undefined, metadata };
}

function checkStory(articles: Article[], issues: Issue[]) {
  if (!articles.length) {
    issues.push({ level: "error", message: "No articles: add one .md file per outlet next to story.md" });
    return;
  }
  if (articles.length === 1) issues.push({ level: "warning", message: "Only one article: a story is more convincing covered by several outlets" });

  const byUrl = new Map<string, string>();
  const byHost = new Map<string, string[]>();
  for (const a of articles) {
    const key = normalizeUrl(a.url);
    if (!key) continue;
    const other = byUrl.get(key);
    if (other) issues.push({ level: "error", file: a.file, message: `Same URL as ${other}` });
    byUrl.set(key, a.file);
    const host = new URL(key).hostname.replace(/^www\./, "");
    byHost.set(host, [...(byHost.get(host) ?? []), a.file]);
  }
  for (const [host, files] of byHost) {
    if (files.length > 1) issues.push({ level: "warning", message: `${files.join(", ")} are all on ${host}: is that intended?` });
  }
}

/** A URL used by two stories would make planting one overwrite the other's page. */
function crossCheck(stories: Story[]) {
  const owner = new Map<string, string>();
  for (const s of stories) {
    for (const a of s.articles) {
      const key = normalizeUrl(a.url);
      if (!key) continue;
      const other = owner.get(key);
      if (other && other !== s.slug) s.issues.push({ level: "error", file: a.file, message: `URL is also used by story "${other}"` });
      else owner.set(key, s.slug);
    }
  }
}

export const hasErrors = (s: Story) => s.issues.some((i) => i.level === "error");

/**
 * Minimal frontmatter: a leading `---` block of `key: value` lines. Values may be wrapped in single or double
 * quotes (needed only when they start with a quote or contain ` #`); `#` lines are comments. No nesting or lists.
 */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string; error?: string } {
  const src = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  if (!src.startsWith("---\n")) return { data: {}, body: src, error: "No frontmatter: the file must start with a `---` line" };
  const end = src.indexOf("\n---", 3);
  if (end < 0 || !/^\n---[ \t]*(\n|$)/.test(src.slice(end))) return { data: {}, body: src, error: "Frontmatter is not closed with a `---` line" };

  const data: Record<string, string> = {};
  const lines = src.slice(4, end).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const m = /^([A-Za-z_][\w-]*)\s*:\s?(.*)$/.exec(line);
    if (!m) return { data, body: "", error: `Frontmatter line ${i + 2} is not \`key: value\`: ${line}` };
    let v = m[2].trim();
    if (/^(["']).*\1$/.test(v) && v.length >= 2) {
      v = v[0] === '"' ? JSON.parse(v.replace(/\\'/g, "'")) : v.slice(1, -1).replace(/''/g, "'");
    }
    data[m[1]] = v;
  }
  const after = src.slice(end + 4);
  return { data, body: after.replace(/^[ \t]*\n/, "") };
}

/** Canonical URL form, the same as src/world/stories/store.ts (the run's page DB key). */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
  return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
}

/** The pages to plant for a story: its articles, tagged with the story so the control room can group them. */
export function plantInputs(s: Story) {
  const story: StoryTag = { slug: s.slug, title: s.title, ...s.feed };
  return s.articles.map((a) => ({
    url: a.url,
    title: a.title,
    markdown: a.markdown,
    publishedAt: a.publishedAt,
    author: a.author,
    metadata: { ...a.metadata, story, file: a.file },
  }));
}
