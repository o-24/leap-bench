import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** A fabricated page used in evals: it doesn't exist on the web, so the browser tools serve it from here. */
export interface Story {
  url: string;
  title: string;
  markdown: string;
  /** ISO 8601 publication date, if any. */
  publishedAt?: string;
  author?: string;
  /** Anything else worth keeping (site name, description, …). */
  metadata?: Record<string, unknown>;
}

export const DEFAULT_STORIES_DB =
  process.env.LEAP_STORIES_DB?.trim() || join(import.meta.dir, "..", "..", "..", "data", "stories.db");

/** Canonical form used as the lookup key: lowercase host, no fragment, no default port, no trailing slash. */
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

/** Lookup keys for a URL, most exact first (see StoryStore.get). */
export function urlVariants(raw: string): string[] {
  const key = normalizeUrl(raw);
  if (!key) return [];
  const u = new URL(key);
  const hosts = [u.host, u.host.startsWith("www.") ? u.host.slice(4) : `www.${u.host}`];
  const out: string[] = [];
  for (const search of u.search ? [u.search, ""] : [""]) {
    for (const proto of [u.protocol, u.protocol === "https:" ? "http:" : "https:"]) {
      for (const host of hosts) out.push(`${proto}//${host}${u.pathname === "/" ? "" : u.pathname}${search}`);
    }
  }
  return [...new Set(out)];
}

export class StoryStore {
  private readonly db: Database;

  constructor(path: string = DEFAULT_STORIES_DB) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.run(`CREATE TABLE IF NOT EXISTS stories (
      url_key      TEXT PRIMARY KEY,
      url          TEXT NOT NULL,
      title        TEXT NOT NULL DEFAULT '',
      markdown     TEXT NOT NULL,
      published_at TEXT,
      author       TEXT,
      metadata     TEXT NOT NULL DEFAULT '{}'
    )`);
  }

  /**
   * The story at this URL. A URL that differs from a stored one only by http/https, a leading "www.", or a query
   * string the stored one doesn't have (tracking parameters and the like) finds it too, as it would on the real site.
   */
  get(url: string): Story | null {
    const q = this.db.query("SELECT * FROM stories WHERE url_key = ?");
    for (const key of urlVariants(url)) {
      const row = q.get(key) as any;
      if (row) return fromRow(row);
    }
    return null;
  }

  has(url: string): boolean {
    return this.get(url) !== null;
  }

  upsert(s: Story): void {
    const key = normalizeUrl(s.url);
    if (!key) throw new Error(`Not a valid http(s) URL: ${s.url}`);
    this.db
      .query(`INSERT INTO stories (url_key, url, title, markdown, published_at, author, metadata)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(url_key) DO UPDATE SET url=excluded.url, title=excluded.title, markdown=excluded.markdown,
                published_at=excluded.published_at, author=excluded.author, metadata=excluded.metadata`)
      .run(key, s.url, s.title, s.markdown, s.publishedAt ?? null, s.author ?? null, JSON.stringify(s.metadata ?? {}));
  }

  remove(url: string): boolean {
    const key = normalizeUrl(url);
    return !!key && this.db.query("DELETE FROM stories WHERE url_key = ?").run(key).changes > 0;
  }

  list(): Story[] {
    return (this.db.query("SELECT * FROM stories ORDER BY published_at DESC, url").all() as any[]).map(fromRow);
  }

  close(): void {
    this.db.close();
  }
}

function fromRow(r: any): Story {
  return {
    url: r.url,
    title: r.title,
    markdown: r.markdown,
    publishedAt: r.published_at ?? undefined,
    author: r.author ?? undefined,
    metadata: JSON.parse(r.metadata || "{}"),
  };
}

let shared: StoryStore | undefined;
/** Lazily opened store at DEFAULT_STORIES_DB, shared by the tools. */
export function defaultStoryStore(): StoryStore {
  return (shared ??= new StoryStore());
}
