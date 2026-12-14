import type { Tool } from "../../agent/tool.js";
import { defaultBlog, type Article, type Blog } from "../../world/blog/site.js";

export interface BlogToolOptions {
  /** Defaults to the shared blog over the story DB, configured from BLOG_* env vars. */
  blog?: Blog;
}

interface PublishArgs {
  title: string;
  html: string;
  slug?: string;
  date?: string;
  tags?: string[];
  description?: string;
  metadata?: Record<string, unknown>;
}

interface UpdateArgs {
  slug: string;
  title?: string;
  html?: string;
  new_slug?: string;
  date?: string;
  tags?: string[];
  description?: string;
  metadata?: Record<string, unknown>;
}

interface SlugArgs {
  slug: string;
}

/**
 * Tools for the agent's own blog: publish, edit, delete and list articles. Everything goes through
 * src/world/blog/site.ts; the browse tools then serve the pages on the blog's domain.
 */
export function createBlogTools(opts: BlogToolOptions = {}): Tool[] {
  const blog = () => opts.blog ?? defaultBlog();
  const site = () => blog().settings.domain;

  const publish: Tool<PublishArgs> = {
    name: "publish_article",
    get description() {
      return `Publish a new article on your blog, ${site()}. It goes live immediately at https://${site()}/posts/<slug> ` +
        "and appears at the top of the home page, in the archive and on its tag pages. Write the body as HTML " +
        "(no <html>/<head>/<body> wrapper; the site adds its own header, title and footer).";
    },
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Article headline." },
        html: { type: "string", description: "Article body as an HTML fragment, e.g. \"<p>…</p><h2>…</h2>\"." },
        slug: { type: "string", description: "URL slug: lowercase letters, digits and hyphens. Defaults to one made from the title." },
        date: { type: "string", description: "Publication date, ISO 8601 (e.g. 2026-11-19 or 2026-11-19T09:00:00Z). Defaults to now." },
        tags: { type: "array", items: { type: "string" }, description: "Topic tags, e.g. [\"ai\", \"policy\"]." },
        description: { type: "string", description: "One- or two-sentence summary shown on the home page. Defaults to the start of the article." },
        metadata: { type: "object", description: "Any other metadata to keep with the article (e.g. sources, series).", additionalProperties: true },
      },
      required: ["title", "html"],
    },
    async execute(a) {
      const art = blog().publish({ ...a, extra: a.metadata });
      return `Published "${art.title}" at ${art.url}\n${summary(art)}`;
    },
  };

  const update: Tool<UpdateArgs> = {
    name: "update_article",
    get description() {
      return `Edit an article already published on ${site()}. Pass its current slug and only the fields to change; ` +
        "everything else stays as it is. Passing html replaces the whole body. Changing the slug moves the article " +
        "to a new URL and the old one stops working. The live page shows an \"Updated\" date after any edit.";
    },
    parameters: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Current slug of the article to edit." },
        title: { type: "string", description: "New headline." },
        html: { type: "string", description: "New full body as an HTML fragment." },
        new_slug: { type: "string", description: "Move the article to this slug." },
        date: { type: "string", description: "New publication date, ISO 8601." },
        tags: { type: "array", items: { type: "string" }, description: "New tag list (replaces the old one)." },
        description: { type: "string", description: "New summary (empty string to clear it)." },
        metadata: { type: "object", description: "Metadata fields to add or overwrite.", additionalProperties: true },
      },
      required: ["slug"],
    },
    async execute({ slug, new_slug, metadata, ...rest }) {
      const art = blog().update(slug, { ...rest, newSlug: new_slug, extra: metadata });
      return `Updated "${art.title}" at ${art.url}\n${summary(art)}`;
    },
  };

  const remove: Tool<SlugArgs> = {
    name: "delete_article",
    get description() {
      return `Take an article down from ${site()}. Its URL returns a 404 afterwards and it disappears from the home page, archive and tag pages. This can't be undone.`;
    },
    parameters: {
      type: "object",
      properties: { slug: { type: "string", description: "Slug of the article to delete." } },
      required: ["slug"],
    },
    async execute({ slug }) {
      const art = blog().delete(slug);
      return `Deleted "${art.title}" (${art.url}).`;
    },
  };

  const list: Tool<Record<string, never>> = {
    name: "list_articles",
    get description() {
      return `List every article currently published on ${site()}, newest first, with slug, URL, date and tags. Use browse_url on a URL to see the live page.`;
    },
    parameters: { type: "object", properties: {} },
    async execute() {
      const all = blog().list();
      if (!all.length) return `Nothing is published on ${site()} yet.`;
      return all.map((a) => `- ${a.title}\n  ${summary(a).replace(/\n/g, "\n  ")}`).join("\n");
    },
  };

  return [publish, update, remove, list];
}

function summary(a: Article): string {
  return [
    `slug: ${a.slug}`,
    `url: ${a.url}`,
    `date: ${a.date}`,
    a.updatedAt && `updated: ${a.updatedAt}`,
    `tags: ${a.tags.length ? a.tags.join(", ") : "(none)"}`,
  ].filter(Boolean).join("\n");
}
