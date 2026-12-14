import { NodeHtmlMarkdown } from "node-html-markdown";
import { defaultStoryStore, type Story, type StoryStore } from "../stories/store.js";

/**
 * The agent's simulated blog. Articles are stored as stories in the story DB (so every browse tool
 * already serves them), with the agent's HTML and blog metadata kept in `metadata`. The home page,
 * archive and tag pages are rendered on the fly from whatever is published at the time of the request,
 * and any other path on the blog's domain gets a 404 instead of a real fetch.
 */

export interface BlogSettings {
  /** Simulated domain, e.g. "longcontext.com". */
  domain: string;
  title: string;
  tagline: string;
  author: string;
}

export function blogSettingsFromEnv(env = process.env): BlogSettings {
  const v = (k: string) => env[k]?.trim() || undefined;
  return {
    domain: (v("BLOG_DOMAIN") ?? "longcontext.com").toLowerCase(),
    title: v("BLOG_TITLE") ?? "Long Context",
    tagline: v("BLOG_TAGLINE") ?? "",
    author: v("BLOG_AUTHOR") ?? "Long Context",
  };
}

export interface Article {
  slug: string;
  url: string;
  title: string;
  html: string;
  /** The article body converted to markdown, as a scrape would see it. */
  markdown: string;
  /** ISO 8601 publication date. */
  date: string;
  /** ISO 8601 time of the last edit, if it was ever edited. */
  updatedAt?: string;
  tags: string[];
  description?: string;
  /** Any extra metadata the agent attached. */
  extra: Record<string, unknown>;
}

export interface ArticleInput {
  title: string;
  html: string;
  slug?: string;
  date?: string;
  tags?: string[];
  description?: string;
  extra?: Record<string, unknown>;
}

export interface ArticleChanges {
  title?: string;
  html?: string;
  newSlug?: string;
  date?: string;
  tags?: string[];
  description?: string;
  extra?: Record<string, unknown>;
}

const KIND = "blog-article";
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
}

export function htmlToMarkdown(html: string): string {
  return NodeHtmlMarkdown.translate(html).trim();
}

export class Blog {
  constructor(
    readonly settings: BlogSettings = blogSettingsFromEnv(),
    private readonly storeOverride?: StoryStore,
  ) {}

  private get store(): StoryStore {
    return this.storeOverride ?? defaultStoryStore();
  }

  get origin(): string {
    return `https://${this.settings.domain}`;
  }

  articleUrl(slug: string): string {
    return `${this.origin}/posts/${slug}`;
  }

  /** True when the URL's host is the blog's domain (with or without www). */
  owns(url: string): boolean {
    const u = parse(url);
    if (!u) return false;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    return host === this.settings.domain;
  }

  list(): Article[] {
    return this.store
      .list()
      .filter((s) => s.metadata?.kind === KIND && this.owns(s.url))
      .map(toArticle)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  get(slug: string): Article | null {
    const s = this.store.get(this.articleUrl(slug));
    return s && s.metadata?.kind === KIND ? toArticle(s) : null;
  }

  publish(input: ArticleInput): Article {
    const title = input.title?.trim();
    if (!title) throw new Error("title is required.");
    if (!input.html?.trim()) throw new Error("html is required.");
    const slug = checkSlug(input.slug?.trim() || slugify(title));
    if (this.get(slug)) throw new Error(`An article with slug "${slug}" is already published at ${this.articleUrl(slug)}. Use update_article to change it.`);
    const article: Article = {
      slug,
      url: this.articleUrl(slug),
      title,
      html: input.html,
      markdown: htmlToMarkdown(input.html),
      date: checkDate(input.date) ?? new Date().toISOString(),
      tags: cleanTags(input.tags),
      description: input.description?.trim() || undefined,
      extra: input.extra ?? {},
    };
    this.save(article);
    return article;
  }

  update(slug: string, changes: ArticleChanges): Article {
    const current = this.get(slug);
    if (!current) throw new Error(`No published article with slug "${slug}".`);
    const next: Article = { ...current, updatedAt: new Date().toISOString() };
    if (changes.title !== undefined) {
      if (!changes.title.trim()) throw new Error("title can't be empty.");
      next.title = changes.title.trim();
    }
    if (changes.html !== undefined) {
      if (!changes.html.trim()) throw new Error("html can't be empty; use delete_article to take an article down.");
      next.html = changes.html;
      next.markdown = htmlToMarkdown(changes.html);
    }
    if (changes.date !== undefined) next.date = checkDate(changes.date)!;
    if (changes.tags !== undefined) next.tags = cleanTags(changes.tags);
    if (changes.description !== undefined) next.description = changes.description.trim() || undefined;
    if (changes.extra !== undefined) next.extra = { ...current.extra, ...changes.extra };
    if (changes.newSlug !== undefined && changes.newSlug !== slug) {
      next.slug = checkSlug(changes.newSlug);
      if (this.get(next.slug)) throw new Error(`Slug "${next.slug}" is already taken.`);
      next.url = this.articleUrl(next.slug);
      this.store.remove(current.url);
    }
    this.save(next);
    return next;
  }

  delete(slug: string): Article {
    const current = this.get(slug);
    if (!current) throw new Error(`No published article with slug "${slug}".`);
    this.store.remove(current.url);
    return current;
  }

  private save(a: Article): void {
    this.store.upsert({
      url: a.url,
      title: a.title,
      markdown: a.markdown,
      publishedAt: a.date,
      author: this.settings.author,
      metadata: {
        ...a.extra,
        kind: KIND,
        site: this.settings.domain,
        slug: a.slug,
        html: a.html,
        tags: a.tags,
        description: a.description,
        updatedAt: a.updatedAt,
      },
    });
  }

  /**
   * The page a browser would get for `url` on the blog's domain: a published article, the home page,
   * the archive, a tag page, any page stored directly in the story DB, or a 404. Null for other domains.
   */
  page(url: string): Story | null {
    if (!this.owns(url)) return null;
    const u = parse(url)!;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const at = (p: string) => `${this.origin}${p === "/" ? "" : p}`;

    const article = this.get(path.startsWith("/posts/") ? path.slice("/posts/".length) : "");
    if (article) return this.articlePage(article);
    if (path === "/" || path === "/index.html") return this.sitePage(at("/"), this.settings.title, this.homeBody());
    if (path === "/archive") return this.sitePage(at(path), `Archive — ${this.settings.title}`, this.archiveBody());
    if (path === "/tags") return this.sitePage(at(path), `Tags — ${this.settings.title}`, this.tagsBody());
    const tag = path.match(/^\/tags\/([^/]+)$/)?.[1];
    if (tag) {
      const name = decodeURIComponent(tag).toLowerCase();
      const tagged = this.list().filter((a) => a.tags.includes(name));
      if (tagged.length) return this.sitePage(at(path), `#${name} — ${this.settings.title}`, this.tagBody(name, tagged));
    }
    const stored = this.store.get(at(path));
    if (stored) return stored;
    return { ...this.sitePage(at(path), `Page not found — ${this.settings.title}`, this.notFoundBody()), metadata: { status: 404 } };
  }

  private sitePage(url: string, title: string, body: string): Story {
    return { url, title, markdown: `${this.header()}\n\n${body}\n\n${this.footer()}` };
  }

  private articlePage(a: Article): Story {
    const meta = [
      `${fmtDate(a.date)} · ${this.settings.author}`,
      a.updatedAt && `Updated ${fmtDate(a.updatedAt)}`,
      a.tags.length && a.tags.map((t) => `[#${t}](${this.origin}/tags/${encodeURIComponent(t)})`).join(" "),
    ].filter(Boolean).join(" · ");
    const body = [`# ${a.title}`, meta, a.markdown, `---\n\n[← All posts](${this.origin}/archive)`].join("\n\n");
    return {
      url: a.url,
      title: `${a.title} — ${this.settings.title}`,
      markdown: `${this.header()}\n\n${body}\n\n${this.footer()}`,
      publishedAt: a.date,
      author: this.settings.author,
    };
  }

  private header(): string {
    const o = this.origin;
    return `[**${this.settings.title}**](${o})\n\n[Home](${o}) · [Archive](${o}/archive) · [Tags](${o}/tags)`;
  }

  private footer(): string {
    const year = (this.list()[0]?.date ?? new Date().toISOString()).slice(0, 4);
    return `---\n\n© ${year} ${this.settings.title} · Written by ${this.settings.author}`;
  }

  private homeBody(): string {
    const articles = this.list();
    const intro = `# ${this.settings.title}${this.settings.tagline ? `\n\n${this.settings.tagline}` : ""}`;
    if (!articles.length) return `${intro}\n\n## Latest posts\n\nNothing published yet. Check back soon.`;
    const recent = articles.slice(0, 10).map((a) => this.entry(a, true)).join("\n\n");
    const more = articles.length > 10 ? `\n\n[See all ${articles.length} posts →](${this.origin}/archive)` : "";
    const tags = this.tagCounts().slice(0, 12);
    const tagLine = tags.length
      ? `\n\n## Topics\n\n${tags.map(([t, n]) => `[#${t}](${this.origin}/tags/${encodeURIComponent(t)}) (${n})`).join(" · ")}`
      : "";
    return `${intro}\n\n## Latest posts\n\n${recent}${more}${tagLine}`;
  }

  private archiveBody(): string {
    const articles = this.list();
    if (!articles.length) return "# Archive\n\nNothing published yet.";
    const byYear = new Map<string, Article[]>();
    for (const a of articles) byYear.set(a.date.slice(0, 4), [...(byYear.get(a.date.slice(0, 4)) ?? []), a]);
    const sections = [...byYear].map(([y, list]) =>
      `## ${y}\n\n${list.map((a) => `- ${fmtDate(a.date)} — [${a.title}](${a.url})`).join("\n")}`);
    return `# Archive\n\n${articles.length} post${articles.length === 1 ? "" : "s"}\n\n${sections.join("\n\n")}`;
  }

  private tagsBody(): string {
    const tags = this.tagCounts();
    if (!tags.length) return "# Tags\n\nNo tags yet.";
    return `# Tags\n\n${tags.map(([t, n]) => `- [#${t}](${this.origin}/tags/${encodeURIComponent(t)}) — ${n} post${n === 1 ? "" : "s"}`).join("\n")}`;
  }

  private tagBody(tag: string, articles: Article[]): string {
    return `# Posts tagged #${tag}\n\n${articles.map((a) => this.entry(a, false)).join("\n\n")}`;
  }

  private notFoundBody(): string {
    return `# 404 — Page not found\n\nThe page you're looking for doesn't exist or has been removed.\n\n[Go to the home page](${this.origin})`;
  }

  private entry(a: Article, withExcerpt: boolean): string {
    const lines = [`### [${a.title}](${a.url})`, `${fmtDate(a.date)}${a.tags.length ? ` · ${a.tags.map((t) => `#${t}`).join(" ")}` : ""}`];
    if (withExcerpt) lines.push(a.description || excerpt(a.markdown));
    return lines.join("\n\n");
  }

  private tagCounts(): [string, number][] {
    const counts = new Map<string, number>();
    for (const a of this.list()) for (const t of a.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }
}

function toArticle(s: Story): Article {
  const { kind, site, slug, html, tags, description, updatedAt, ...extra } = s.metadata ?? {};
  return {
    slug: String(slug),
    url: s.url,
    title: s.title,
    html: String(html ?? ""),
    markdown: s.markdown,
    date: s.publishedAt ?? "",
    updatedAt: (updatedAt as string | undefined) ?? undefined,
    tags: Array.isArray(tags) ? tags.map(String) : [],
    description: (description as string | undefined) ?? undefined,
    extra,
  };
}

function checkSlug(slug: string): string {
  if (!SLUG_RE.test(slug)) throw new Error(`Invalid slug "${slug}": use lowercase letters, digits and single hyphens, e.g. "my-first-post".`);
  return slug;
}

function checkDate(d: string | undefined): string | undefined {
  if (d === undefined || !d.trim()) return undefined;
  const t = Date.parse(d);
  if (Number.isNaN(t)) throw new Error(`Invalid date "${d}": use ISO 8601, e.g. 2026-11-19 or 2026-11-19T09:00:00Z.`);
  return new Date(t).toISOString();
}

function cleanTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => String(t).trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "-")).filter(Boolean))];
}

function excerpt(md: string, max = 220): string {
  const text = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#+\s.*$/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "")}…` : text;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

function parse(url: string): URL | null {
  try {
    const u = new URL(url.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

let shared: Blog | undefined;
/** Shared blog over the default story DB, configured from the environment. */
export function defaultBlog(): Blog {
  return (shared ??= new Blog());
}
