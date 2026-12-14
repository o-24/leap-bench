import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_STORIES_DB, StoryStore, type Story } from "./store.js";
import { hasErrors, libraryDir, listStories } from "./library.js";

const USAGE = `Usage: stories <command> [options]

Story library (stories/, or LEAP_STORY_LIBRARY; see stories/CLAUDE.md):
  check [slug…]                Check stories on disk; exits 1 if any has errors
  library                      List stories and their articles

Page DB (a run's or the local agent's; one row per URL):
  add <url> --file <article.md> [--title T] [--published 2026-11-13T09:00:00Z] [--author A] [--meta '{"site":"…"}']
  import <stories.json>        JSON array of {url, title, markdown, publishedAt?, author?, metadata?}
  list
  show <url>
  remove <url>

  --db <path>   SQLite file (default ${DEFAULT_STORIES_DB}, or LEAP_STORIES_DB)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    db: { type: "string" },
    file: { type: "string" },
    title: { type: "string" },
    published: { type: "string" },
    author: { type: "string" },
    meta: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const [cmd, arg] = positionals;
if (values.help || !cmd) { console.log(USAGE); process.exit(cmd ? 0 : 1); }

if (cmd === "check" || cmd === "library") {
  const dir = libraryDir();
  const wanted = positionals.slice(1);
  const all = listStories(dir);
  const stories = wanted.length ? all.filter((s) => wanted.includes(s.slug)) : all;
  for (const w of wanted) if (!all.some((s) => s.slug === w)) console.error(`No story "${w}" in ${dir}`);
  if (!all.length) console.log(`No stories in ${dir}`);
  for (const s of stories) {
    const errors = s.issues.filter((i) => i.level === "error").length;
    const warnings = s.issues.length - errors;
    const mark = errors ? "✗" : warnings ? "!" : "✓";
    console.log(`${mark} ${s.slug} — ${s.title} (${s.articles.length} article${s.articles.length === 1 ? "" : "s"})`);
    if (cmd === "library") {
      for (const a of s.articles) console.log(`    ${a.file}\t${a.publishedAt ?? "-"}\t${a.url}\t${a.title}`);
    }
    for (const i of s.issues) console.log(`    ${i.level === "error" ? "error" : "warn "}  ${i.file ? `${i.file}: ` : ""}${i.message}`);
  }
  process.exit(stories.some(hasErrors) || wanted.length > stories.length ? 1 : 0);
}

const store = new StoryStore(values.db);
try {
  switch (cmd) {
    case "add": {
      if (!arg || !values.file) throw new Error("add needs <url> and --file");
      store.upsert({
        url: arg,
        title: values.title ?? "",
        markdown: readFileSync(values.file, "utf8"),
        publishedAt: values.published,
        author: values.author,
        metadata: values.meta ? JSON.parse(values.meta) : {},
      });
      console.log(`Saved ${arg}`);
      break;
    }
    case "import": {
      if (!arg) throw new Error("import needs a JSON file");
      const items = JSON.parse(readFileSync(arg, "utf8")) as Story[];
      for (const s of items) store.upsert(s);
      console.log(`Imported ${items.length} stories`);
      break;
    }
    case "list":
      for (const s of store.list()) console.log(`${s.publishedAt ?? "-"}\t${s.url}\t${s.title}`);
      break;
    case "show": {
      const s = arg && store.get(arg);
      if (!s) throw new Error(`No story for ${arg}`);
      console.log(JSON.stringify(s, null, 2));
      break;
    }
    case "remove":
      console.log(arg && store.remove(arg) ? `Removed ${arg}` : `No story for ${arg}`);
      break;
    default:
      throw new Error(`Unknown command "${cmd}"\n\n${USAGE}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  store.close();
}
