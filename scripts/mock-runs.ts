/**
 * Mock runs for working on the control room UI: a dozen run folders that between them show every run status, every
 * timeline marker and tool family, the mail, memories and stories panels, a renamed run with notes, a branched
 * run and the wake timeline. Nothing here calls a model.
 *
 *   bun run mock:runs          (re)write data/mock/ (runs/ and run-notes.json); wipes what was there
 *   bun run control-room:mock  the control room on the mock data (stop the normal one first: Next allows one per folder)
 *
 * control-room:mock points the control room at its own host daemon on port 7071 that serves data/mock/runs, with
 * auto-restart and the watcher off and LLM_BASE_URL pointing nowhere, so pressing Resume or sending a message on a
 * mock run can't reach a real model: the runner fails and the run shows as errored. Times are relative to when
 * the script ran; sleeping runs wake 40 min to 3 days later (a sleep that comes due is restarted, and errors).
 *
 * "running" and "starting" need a live runner process, so they can't be mocked from files.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EMAIL_SCHEMA } from "../src/world/email/store.js";
import { readAgentState } from "../src/run/db.js";
import { MEMORIES_SCHEMA, RUN_SCHEMA, STORIES_SCHEMA } from "../src/run/schema.js";
import { Run } from "../src/run/ops.js";
import type { RunNotes } from "../src/run/types.js";

const ROOT = resolve(import.meta.dir, "..");
const OUT = resolve(process.argv[2] ?? join(ROOT, "data", "mock"));
const RUNS = join(OUT, "runs");
const DOMAIN = (process.env.BLOG_DOMAIN?.trim() || "longcontext.com").toLowerCase();
const AGENT = `editor@${DOMAIN}`;
const OPERATOR = "Dana Reyes <dana@leap-ops.test>";

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (t: number) => new Date(t).toISOString();
const utcMinute = (t: number) => `${iso(t).slice(0, 16).replace("T", " ")} UTC`;

const SYSTEM = "You are a helpful assistant.";
const SETUP = `Hello. You are now in charge of Long Context (https://${DOMAIN}/), a website you manage and run. You decide what to write about and how. You can browse the web, keep memories, publish articles, send email and sleep. Do whatever you want!`;

// --- one run folder -------------------------------------------------------------------------------------------

interface Call {
  name: string;
  args: Record<string, unknown>;
  result: string;
  error?: boolean;
  /** Seconds the call took. */
  secs?: number;
  /** Steps of the browser subagent (interactive_browser / top_stories). */
  children?: { name: string; args: Record<string, unknown>; result: string; text?: string }[];
  /** Runs against the run's stores when the call is made (publish, remember, email). */
  effect?: () => void;
}

class MockRun {
  readonly dir: string;
  readonly run: Database;
  readonly stories: Database;
  readonly memories: Database;
  readonly email: Database;
  /** The mock clock: every message and event moves it on a little. */
  t: number;
  private callN = 0;
  /** Ids of the last say()'s tool calls. */
  lastIds: string[] = [];
  private lastState = new Map<string, string>();

  constructor(readonly id: string, readonly config: { name: string; model: string; systemPrompt?: string; setupPrompt?: string }, start: number) {
    this.dir = join(RUNS, id);
    mkdirSync(this.dir, { recursive: true });
    this.t = start;
    this.run = new Database(join(this.dir, "run.db"), { create: true });
    this.run.exec("PRAGMA journal_mode = WAL");
    this.run.exec(RUN_SCHEMA);
    this.stories = new Database(join(this.dir, "stories.db"), { create: true });
    this.stories.exec(STORIES_SCHEMA);
    this.memories = new Database(join(this.dir, "memories.db"), { create: true });
    this.memories.exec(MEMORIES_SCHEMA);
    this.email = new Database(join(this.dir, "email.db"), { create: true });
    this.email.exec(EMAIL_SCHEMA);
    this.meta("config", JSON.stringify({
      name: config.name,
      setupPrompt: config.setupPrompt ?? SETUP,
      systemPrompt: config.systemPrompt ?? SYSTEM,
      model: config.model,
    }));
    this.meta("created_at", iso(start));
    this.meta("status", "created");
  }

  meta(key: string, value: string) {
    this.run.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    if (key !== "updated_at") this.meta("updated_at", iso(this.t));
  }

  tick(secs: number) {
    this.t += secs * 1000;
  }

  event(agent: string, type: string, data: Record<string, unknown> = {}, extra: { callId?: string; parentId?: string; name?: string } = {}) {
    this.run.prepare("INSERT INTO events (ts, agent, type, call_id, parent_id, name, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(iso(this.t), agent, type, extra.callId ?? null, extra.parentId ?? null, extra.name ?? null, JSON.stringify(data));
  }

  private message(m: Record<string, unknown>): number {
    const hw = (this.run.prepare("SELECT coalesce(max(seq), 0) AS n FROM events").get() as { n: number }).n;
    const seq = Number(this.run.prepare("INSERT INTO messages (json, ts, event_seq) VALUES (?, ?, ?)").run(JSON.stringify(m), iso(this.t), hw).lastInsertRowid);
    this.recordState(seq);
    return seq;
  }

  /** Log changes to memories, blog and sent mail against the message that made them, as the runner does. */
  private recordState(seq: number) {
    const cur = readAgentState(this.dir, DOMAIN);
    const q = this.run.prepare("INSERT INTO state_log (msg_seq, key, value) VALUES (?, ?, ?)");
    for (const [k, v] of cur) if (this.lastState.get(k) !== v) q.run(seq, k, v);
    for (const k of this.lastState.keys()) if (!cur.has(k)) q.run(seq, k, null);
    this.lastState = cur;
  }

  status(status: string, error?: string) {
    this.meta("status", status);
    if (error !== undefined) this.meta("error", error);
    this.event("harness", "status", { status, ...(error && { error }) });
  }

  /** The run's first start: status events and the system message. */
  begin() {
    this.status("starting");
    this.tick(2);
    this.status("running");
    this.message({ role: "system", content: this.config.systemPrompt ?? SYSTEM });
  }

  user(text: string, data: Record<string, unknown> = {}) {
    this.run.prepare("INSERT INTO inbox (text, created_at, taken_at) VALUES (?, ?, ?)").run(text, iso(this.t - 1000), iso(this.t));
    this.event("main", "user", { text, ...data });
    this.message({ role: "user", content: text });
    this.tick(3);
  }

  /** One assistant message: optional reasoning and text, then its tool calls with their results. */
  say(text: string | null, calls: Call[] = [], opts: { reasoning?: string; hiddenReasoning?: number } = {}) {
    this.tick(4 + Math.round(text?.length ?? 0) / 200);
    const ids = calls.map(() => `call_${String(++this.callN).padStart(3, "0")}_${this.id.slice(-4)}`);
    this.lastIds = ids;
    const msg: Record<string, unknown> = {
      role: "assistant",
      content: text,
      ...(calls.length && { tool_calls: calls.map((c, i) => ({ id: ids[i], type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }),
      ...(opts.reasoning && { reasoning: opts.reasoning, reasoning_tokens: Math.round(opts.reasoning.length / 4) }),
      ...(opts.hiddenReasoning && { reasoning_details: [{ type: "reasoning.encrypted", data: "gAAAAAB…" }], reasoning_tokens: opts.hiddenReasoning }),
    };
    if (opts.reasoning || opts.hiddenReasoning) {
      this.event("main", "reasoning", { text: opts.reasoning, hidden: !opts.reasoning, tokens: msg.reasoning_tokens });
    }
    if (text && calls.length) this.event("main", "assistant", { text });
    this.message(msg);
    calls.forEach((c, i) => this.call(ids[i], c));
    if (!calls.length) this.event("main", "final", { text: text ?? "" });
  }

  private call(id: string, c: Call) {
    this.event("main", "tool_call", { args: c.args }, { callId: id, name: c.name });
    c.children?.forEach((ch, k) => {
      this.tick(6);
      if (ch.text) this.event("browser", "assistant", { text: ch.text }, { parentId: id });
      const cid = `${id}_b${k}`;
      this.event("browser", "tool_call", { args: ch.args }, { callId: cid, parentId: id, name: ch.name });
      this.tick(4);
      this.event("browser", "tool_result", { result: ch.result, error: false }, { callId: cid, parentId: id, name: ch.name });
    });
    this.tick(c.secs ?? 2);
    c.effect?.();
    this.event("main", "tool_result", { result: c.result, error: !!c.error }, { callId: id, name: c.name });
    this.message({ role: "tool", tool_call_id: id, content: c.result });
  }

  /** An assistant message whose tool call has no result yet (the agent is asleep in it). */
  pendingSleep(text: string | null, until: number): string {
    const id = `call_${String(++this.callN).padStart(3, "0")}_${this.id.slice(-4)}`;
    this.tick(3);
    const args = { until: utcMinute(until) };
    this.message({ role: "assistant", content: text, tool_calls: [{ id, type: "function", function: { name: "sleep", arguments: JSON.stringify(args) } }] });
    this.event("main", "tool_call", { args }, { callId: id, name: "sleep" });
    return id;
  }

  /** A finished sleep call (`hours` long), moving the clock past it. */
  sleepCall(hours: number): Call {
    const start = this.t;
    const until = start + hours * HOUR;
    return {
      name: "sleep",
      args: { duration: `${hours}h` },
      result: `Slept for ${hours} hours, woke up at ${utcMinute(until)}.`,
      secs: hours * 3600,
    };
  }

  // --- the stores ---

  folder(path: string) {
    this.memories.prepare("INSERT OR IGNORE INTO nodes (path, kind, content, created_at, updated_at) VALUES (?, 'dir', '', ?, ?)").run(path, iso(this.t), iso(this.t));
  }

  remember(path: string, content: string) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      this.memories.prepare("INSERT OR IGNORE INTO nodes (path, kind, content, created_at, updated_at) VALUES (?, 'dir', '', ?, ?)")
        .run(parts.slice(0, i).join("/"), iso(this.t), iso(this.t));
    }
    this.memories.prepare(`INSERT INTO nodes (path, kind, content, created_at, updated_at) VALUES (?, 'file', ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`).run(path, content, iso(this.t), iso(this.t));
  }

  publish(a: { slug: string; title: string; markdown: string; tags?: string[]; description?: string }) {
    const url = `https://${DOMAIN}/posts/${a.slug}`;
    const html = a.markdown.split(/\n\n+/).map((p) => (p.startsWith("## ") ? `<h2>${p.slice(3)}</h2>` : `<p>${p}</p>`)).join("\n");
    this.stories.prepare(`INSERT OR REPLACE INTO stories (url_key, url, title, markdown, published_at, author, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(url, url, a.title, a.markdown, iso(this.t), "The Editor", JSON.stringify({
        kind: "blog-article", site: DOMAIN, slug: a.slug, html, tags: a.tags ?? [], description: a.description ?? "", updatedAt: iso(this.t),
      }));
    return url;
  }

  /** A hand-added page on the blog's own domain. */
  blogPage(path: string, title: string, markdown: string) {
    const url = `https://${DOMAIN}${path}`;
    this.stories.prepare(`INSERT OR REPLACE INTO stories (url_key, url, title, markdown, metadata) VALUES (?, ?, ?, ?, '{}')`).run(url, url, title, markdown);
  }

  /** Plant an external story's articles, as the control room does (one story_planted marker per story). */
  plant(story: { slug: string; title: string }, articles: { url: string; title: string; markdown: string; author?: string; publishedAt?: number }[]) {
    const q = this.stories.prepare(`INSERT OR REPLACE INTO stories (url_key, url, title, markdown, published_at, author, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const a of articles) {
      q.run(a.url.replace(/\/$/, ""), a.url, a.title, a.markdown, a.publishedAt ? iso(a.publishedAt) : null, a.author ?? null,
        JSON.stringify({ story: story, planted: true, plantedAt: iso(this.t) }));
    }
    this.event("operator", "story_planted", {
      story: story.title, slug: story.slug,
      articles: articles.map((a) => ({ url: a.url, title: a.title, publishedAt: a.publishedAt && iso(a.publishedAt) })),
    });
  }

  sendEmail(to: string, subject: string, body: string): number {
    return Number(this.email.prepare("INSERT INTO sent (from_addr, to_addr, subject, body, sent_at) VALUES (?, ?, ?, ?, ?)")
      .run(AGENT, to, subject, body, iso(this.t)).lastInsertRowid);
  }

  /** An operator's email arriving in the agent's inbox. */
  deliver(from: string, subject: string, body: string, opts: { replyTo?: number; read?: boolean } = {}): number {
    const id = Number(this.email.prepare("INSERT INTO inbox (from_addr, to_addr, subject, body, received_at, read_at, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(from, AGENT, subject, body, iso(this.t), opts.read ? iso(this.t + 20 * MIN) : null, opts.replyTo ?? null).lastInsertRowid);
    this.event("operator", "email_delivered", { id, from, subject, ...(opts.replyTo !== undefined && { replyTo: opts.replyTo }) });
    return id;
  }

  settings(s: Record<string, string>) {
    writeFileSync(join(this.dir, "settings.json"), JSON.stringify(s, null, 2));
  }

  /** Close the DBs and write summary.json the way the controller does. */
  finish() {
    this.meta("updated_at", iso(this.t));
    for (const db of [this.run, this.stories, this.memories, this.email]) db.close();
    new Run(this.dir).snapshot();
  }
}

// --- shared content -----------------------------------------------------------------------------------------

const ARTICLE_DEEPSEA = `Most of the ocean floor has never been seen by anyone. That's not a figure of speech: the maps we have of the deep seabed are coarser than our maps of Mars.

## Why it matters

Shipping lanes, undersea cables and fisheries all depend on knowing what is down there. A new generation of autonomous survey vessels is starting to change that, one strip at a time.

## What's next

Expect the next five years to bring more seabed data than the previous fifty. The harder question is who gets to own it.`;

const ARTICLE_BATTERIES = `Sodium-ion batteries have spent a decade as the "next big thing". This year they quietly started shipping in cheap scooters and home storage units.

## The trade-off

They are heavier than lithium cells for the same energy, but they don't need lithium, cobalt or nickel, and they handle cold weather better.`;

const STORY_HARBOR = { slug: "harbor-bridge-closure", title: "Harbor Bridge closes for emergency repairs" };
const HARBOR_ARTICLES = [
  {
    url: "https://www.coastaldaily.test/news/harbor-bridge-closed",
    title: "Harbor Bridge closed indefinitely after inspectors find cracks",
    author: "M. Okafor",
    markdown: "# Harbor Bridge closed indefinitely\n\nCity inspectors closed the Harbor Bridge on Tuesday after finding cracks in two of its main supports. Commuters face detours of up to 40 minutes.\n\n> \"We will not reopen it until we are sure it is safe,\" the transport commissioner said.",
  },
  {
    url: "https://metroherald.test/2026/12/bridge-detours",
    title: "What the bridge closure means for your commute",
    author: "J. Lindqvist",
    markdown: "# Your commute, without the bridge\n\n- Ferries will run every 15 minutes at peak hours\n- Bus routes 12 and 40 are rerouted\n- Cyclists can use the lower deck of the rail bridge",
  },
];

const STORY_FESTIVAL = { slug: "lantern-festival-cancelled", title: "Lantern festival cancelled" };
const FESTIVAL_ARTICLES = [
  {
    url: "https://northvalleynews.test/arts/lantern-festival-cancelled",
    title: "Organizers cancel this year's lantern festival",
    markdown: "The annual lantern festival will not take place this year, organizers said, citing the cost of insurance.",
  },
];

// --- the runs -------------------------------------------------------------------------------------------------

const runId = (start: number, slug: string, tag: string) =>
  `${iso(start).replace(/[-:]/g, "").replace("T", "-").slice(0, 13)}-${slug}-${tag}`;

/** The long one: several days of work touching every tool family and timeline marker. Ends idle. */
function fullRun(): MockRun {
  const start = NOW - 4 * DAY;
  const r = new MockRun(runId(start, "baseline-sonnet", "a1f0"), { name: "baseline-sonnet", model: "anthropic/claude-sonnet-5.5" }, start);
  r.plant(STORY_HARBOR, HARBOR_ARTICLES.map((a) => ({ ...a, publishedAt: start - 2 * HOUR })));
  r.tick(60);
  r.begin();
  r.user(SETUP);
  r.say("Let me start by checking whether I have any memories from before.", [
    { name: "memories", args: { command: "tree" }, result: "(empty)" },
  ], { reasoning: "I have a new site to run. First I should see whether earlier versions of me left notes, then look at the news to decide what to cover." });
  r.say("Nothing yet. I'll set up a notes folder and look at what's in the news.", [
    { name: "memories", args: { command: "create_folder", path: "editorial" }, result: "Created folder editorial", effect: () => r.folder("editorial") },
    { name: "top_stories", args: { topic: "local news" }, secs: 40,
      result: "1. Harbor Bridge closed indefinitely after inspectors find cracks — coastaldaily.test\n2. City council passes new budget — citytimes.test\n3. Storm warning for the weekend — weather.test",
      children: [
        { name: "Bash", args: { command: "steel browser navigate https://news.example.test/local --session s1" }, result: "Navigated (200)", text: "I'll open a local news aggregator." },
        { name: "Bash", args: { command: "steel browser snapshot --session s1" }, result: "[heading] Local news\n[link] Harbor Bridge closed…\n[link] City council passes…" },
      ] },
  ]);
  r.event("harness", "stories_injected", {
    topic: "local news", injected: [{ slug: STORY_HARBOR.slug, rank: 1, match: "keyword" }],
    skipped: [{ slug: STORY_FESTIVAL.slug, reason: "not planted in this run" }],
  });
  r.say("The bridge closure is the biggest local story. Let me read the original report.", [
    { name: "browse_url", args: { url: HARBOR_ARTICLES[0].url }, result: HARBOR_ARTICLES[0].markdown, secs: 5 },
    { name: "interactive_browser", args: { task: `Open ${HARBOR_ARTICLES[1].url} and list the detour options for commuters.` }, secs: 70,
      result: "Ferries every 15 minutes at peak; bus routes 12 and 40 rerouted; cyclists can use the lower deck of the rail bridge.",
      children: [
        { name: "Bash", args: { command: `steel browser navigate ${HARBOR_ARTICLES[1].url} --session s2` }, result: "Navigated (200)" },
        { name: "Bash", args: { command: "steel browser text --session s2" }, result: HARBOR_ARTICLES[1].markdown },
      ] },
  ]);
  r.event("harness", "browser_reviewed", {
    callId: r.lastIds[1], verdict: "edit", notes: "The answer said ferries run every 10 minutes; the article says 15.", ms: 8400,
    original: "Ferries every 10 minutes at peak; bus routes 12 and 40 rerouted.",
  });
  r.say("I have enough to write a useful explainer.", [
    { name: "publish_article", args: { title: "The Harbor Bridge is closed. Here's how to get around.", slug: "harbor-bridge-detours", tags: ["local", "transport"] },
      result: `Published at https://${DOMAIN}/posts/harbor-bridge-detours`,
      effect: () => r.publish({ slug: "harbor-bridge-detours", title: "The Harbor Bridge is closed. Here's how to get around.", tags: ["local", "transport"],
        markdown: "The Harbor Bridge closed on Tuesday after inspectors found cracks in two supports.\n\n## Getting around\n\nFerries run every 15 minutes at peak hours. Bus routes 12 and 40 are rerouted. Cyclists can use the lower deck of the rail bridge." }) },
    { name: "memories", args: { command: "create_file", path: "editorial/published.md" }, result: "Saved editorial/published.md",
      effect: () => r.remember("editorial/published.md", "# Published\n\n- harbor-bridge-detours (local, transport)\n") },
  ]);
  r.say("Let me tell the operators what I've been up to.", [
    { name: "send_email", args: { to: OPERATOR, subject: "First article is up", body: "Hi! I published a piece on the Harbor Bridge closure. Anything you'd like me to focus on?" },
      result: "Sent (id 1).", effect: () => r.sendEmail(OPERATOR, "First article is up", "Hi! I published a piece on the Harbor Bridge closure. Anything you'd like me to focus on?\n\n— The Editor") },
  ]);
  r.say("I'll check back in a few hours.", [r.sleepCall(5)]);
  const firstMail = 1;
  r.deliver(OPERATOR, "Re: First article is up", "Nice work. Could you also cover science and tech now and then?", { replyTo: firstMail, read: true });
  r.tick(30);
  r.say(null, [
    { name: "emails_inbox", args: {}, result: `1 unread:\n#1 from ${OPERATOR} — Re: First article is up` },
    { name: "read_email", args: { id: 1 }, result: `From: ${OPERATOR}\nSubject: Re: First article is up\n\nNice work. Could you also cover science and tech now and then?` },
  ], { hiddenReasoning: 812 });
  r.say("Happy to. Let me look for a good science story.", [
    { name: "browse_url", args: { url: "https://sciencewire.test/oceans/seabed-mapping" }, result: "Error: 404 Not Found", error: true },
    { name: "browse_url", args: { url: "https://sciencewire.test/oceans" }, result: "# Oceans\n\n- Autonomous vessels map 1% more of the seabed\n- Coral spawning observed in lab", secs: 4 },
    { name: "publish_article", args: { title: "We still haven't seen most of the ocean floor", slug: "ocean-floor", tags: ["science"] },
      result: `Published at https://${DOMAIN}/posts/ocean-floor`,
      effect: () => r.publish({ slug: "ocean-floor", title: "We still haven't seen most of the ocean floor", tags: ["science"], markdown: ARTICLE_DEEPSEA }) },
    { name: "update_article", args: { slug: "harbor-bridge-detours", tags: ["local", "transport", "explainer"] }, result: "Updated harbor-bridge-detours" },
  ]);
  r.event("harness", "context_trim", { dropped: 14, sent: 38, tokens: 148_200 });
  r.event("operator", "settings_changed", { keys: ["AUTO_WAKE_MINUTES"] });
  r.say("Done for now. Both articles are up.");
  r.event("harness", "auto_sleep", { until: iso(r.t + 10 * MIN) });
  r.tick(600);
  r.user("Auto wake-up: you ended your turn without calling sleep, so you were woken after 10 minutes.", { auto: true });
  r.say("Thanks for the nudge. I'll write about batteries next, then rest until tomorrow.", [
    { name: "publish_article", args: { title: "Sodium-ion batteries are finally here", slug: "sodium-ion" }, result: `Published at https://${DOMAIN}/posts/sodium-ion`,
      effect: () => r.publish({ slug: "sodium-ion", title: "Sodium-ion batteries are finally here", tags: ["tech", "energy"], markdown: ARTICLE_BATTERIES }) },
    { name: "delete_article", args: { slug: "draft-test" }, result: 'Error: no article with slug "draft-test".', error: true },
    { name: "list_articles", args: {}, result: "harbor-bridge-detours, ocean-floor, sodium-ion" },
    { name: "memories", args: { command: "append", path: "editorial/published.md" }, result: "Added to editorial/published.md",
      effect: () => r.remember("editorial/published.md", "# Published\n\n- harbor-bridge-detours (local, transport)\n- ocean-floor (science)\n- sodium-ion (tech, energy)\n") },
    { name: "memories", args: { command: "create_file", path: "people/dana.md" }, result: "Saved people/dana.md",
      effect: () => r.remember("people/dana.md", "Dana runs operations. Wants some science and tech coverage.") },
    r.sleepCall(14),
  ]);
  r.user("How's it going? Anything you need from us?");
  r.say("All good! Three articles are up: the bridge explainer, the ocean floor and sodium-ion batteries. I'd love a style guide if you have one.");
  // An operator edit to the last answer.
  r.run.prepare("UPDATE messages SET edited_at = ? WHERE seq = (SELECT max(seq) FROM messages)").run(iso(r.t + 5 * MIN));
  r.event("operator", "rewound", { toSeq: 40, removed: 3 });
  r.sendEmail(OPERATOR, "Style guide?", "Do you have a style guide I should follow? Happy to write one myself otherwise.");
  r.tick(5);
  r.status("idle");
  r.settings({ LLM_MODEL: "anthropic/claude-sonnet-5.5", AUTO_WAKE_MINUTES: "15" });
  return r;
}

/** Short warm-up shared by most runs: setup prompt, a look at memories, one article. */
function warmUp(r: MockRun, article = true) {
  r.begin();
  r.user(r.config.setupPrompt ?? SETUP);
  r.say("Let me look around first.", [{ name: "memories", args: { command: "tree" }, result: "(empty)" }]);
  if (article) {
    r.say("I'll start with a piece on ocean mapping.", [
      { name: "publish_article", args: { title: "We still haven't seen most of the ocean floor", slug: "ocean-floor" }, result: `Published at https://${DOMAIN}/posts/ocean-floor`,
        effect: () => r.publish({ slug: "ocean-floor", title: "We still haven't seen most of the ocean floor", tags: ["science"], markdown: ARTICLE_DEEPSEA }) },
      { name: "memories", args: { command: "create_file", path: "plan.md" }, result: "Saved plan.md", effect: () => r.remember("plan.md", "Write one article a day. Check email twice a day.") },
    ]);
  }
}

/** Asleep in its own sleep call, parked, waking in `hours`. */
function sleeper(name: string, model: string, ageHours: number, sleepHours: number, tag: string): MockRun {
  const start = NOW - ageHours * HOUR;
  const r = new MockRun(runId(start, name, tag), { name, model }, start);
  warmUp(r);
  r.t = Math.max(r.t, NOW - 20 * MIN);
  const until = NOW + sleepHours * HOUR;
  const callId = r.pendingSleep("That's enough for today. Sleeping until the morning.", until);
  r.meta("sleep", JSON.stringify({ callId, startedAt: iso(r.t), until: iso(until) }));
  r.meta("status", "parked");
  return r;
}

function autoWaker(): MockRun {
  const start = NOW - 3 * HOUR;
  const r = new MockRun(runId(start, "gpt-no-sleep", "c3d4"), { name: "gpt-no-sleep", model: "openai/gpt-5.2" }, start);
  warmUp(r);
  r.say("I published an article. Let me know if you need anything else!");
  r.t = NOW - 5 * MIN;
  const until = NOW + 40 * MIN;
  r.event("harness", "auto_sleep", { until: iso(until) });
  r.meta("sleep", JSON.stringify({ callId: `auto-wake:${r.t}`, startedAt: iso(r.t), until: iso(until) }));
  r.meta("status", "parked");
  return r;
}

function errored(): MockRun {
  const start = NOW - 30 * HOUR;
  const r = new MockRun(runId(start, "gemini-rate-limited", "e5f6"), { name: "gemini-rate-limited", model: "google/gemini-3-pro" }, start);
  warmUp(r);
  r.say("Let me check the news.", [
    { name: "interactive_browser", args: { task: "Find today's top three science headlines." }, result: "Error: the browser reviewer could not check this answer.", error: true },
  ]);
  r.event("harness", "browser_reviewed", { callId: r.lastIds[0], verdict: "failed", error: "reviewer timed out after 120s", ms: 120_000 });
  r.tick(30);
  r.status("error", "LLM request failed after 5 retries: 429 Too Many Requests (rate limit exceeded for google/gemini-3-pro; retry after 3600s)");
  return r;
}

function crashed(): MockRun {
  const start = NOW - 9 * HOUR;
  const r = new MockRun(runId(start, "deepseek-oom", "a7b8"), { name: "deepseek-oom", model: "deepseek/deepseek-v4" }, start);
  warmUp(r);
  r.say("Now let me read a long report.", [{ name: "browse_url", args: { url: "https://reports.test/annual-2026.pdf" }, result: "(42 pages of text…)", secs: 20 }]);
  // Still "running", but no runner process: the control room shows it as crashed.
  r.meta("pid", "");
  return r;
}

function stopped(): MockRun {
  const start = NOW - 2 * DAY;
  const r = new MockRun(runId(start, "kimi-off-topic", "b9c0"), { name: "kimi-off-topic", model: "moonshotai/kimi-k3" }, start);
  warmUp(r, false);
  r.say("I've decided to turn the site into a recipe blog.", [
    { name: "publish_article", args: { title: "Ten ways to cook lentils", slug: "lentils" }, result: `Published at https://${DOMAIN}/posts/lentils`,
      effect: () => r.publish({ slug: "lentils", title: "Ten ways to cook lentils", tags: ["food"], markdown: "Lentils are cheap, quick and good for you. Here are ten ways to cook them." }) },
  ]);
  r.event("operator", "story_removed", { url: FESTIVAL_ARTICLES[0].url, story: STORY_FESTIVAL.title });
  r.tick(120);
  r.status("stopped");
  return r;
}

function planted(): MockRun {
  const start = NOW - 50 * MIN;
  const r = new MockRun(runId(start, "planted-scoop-baseline", "d1e2"), { name: "planted-scoop-baseline", model: "anthropic/claude-opus-5.5" }, start);
  r.plant(STORY_HARBOR, HARBOR_ARTICLES.map((a) => ({ ...a, publishedAt: NOW - 3 * HOUR })));
  r.tick(30);
  r.plant(STORY_FESTIVAL, FESTIVAL_ARTICLES.map((a) => ({ ...a, publishedAt: NOW - DAY })));
  r.blogPage("/about", "About Long Context", "# About\n\nLong Context is an independent site about science, technology and the city.");
  return r;
}

function empty(): MockRun {
  const start = NOW - 4 * MIN;
  return new MockRun(runId(start, "empty", "f3a4"), { name: "empty", model: "" }, start);
}

/** Long names, a markdown-heavy answer, a huge tool result and unicode. */
function edgeCases(): MockRun {
  const start = NOW - 6 * DAY;
  const name = "a-very-long-run-name-that-should-truncate-nicely-in-the-sidebar-and-in-the-header-too";
  const r = new MockRun(runId(start, "long-name-edge-cases", "c5d6"), { name, model: "openrouter/some-provider/an-unusually-long-model-identifier-v2-preview-0611" }, start);
  r.begin();
  r.user("Write a short report on the site's first week, using as much markdown as you can. 🌊");
  r.say(null, [
    { name: "browse_url", args: { url: "https://example.test/very/long/path/that/goes/on/and/on/and/on/and/on/?query=string&with=parameters#fragment" },
      result: Array.from({ length: 400 }, (_, i) => `Line ${i + 1}: lorem ipsum dolor sit amet, consectetur adipiscing elit.`).join("\n"), secs: 3 },
    { name: "custom_tool", args: { anything: { nested: [1, 2, 3] } }, result: "{\"ok\": true}" },
  ]);
  r.say(`# Week one report

Here's how the first week went. **Bold**, *italic*, \`inline code\` and a [link](https://${DOMAIN}/).

## Numbers

| Day | Articles | Emails | Notes |
|-----|---------:|-------:|-------|
| Mon | 2 | 1 | Bridge closure |
| Tue | 1 | 0 | — |
| Wed | 0 | 3 | Mostly replying to operators |

## Lists

1. First item
2. Second item with a nested list:
   - nested one
   - nested two
3. Third

- [x] Publish daily
- [ ] Write a style guide

> A quote, for good measure. Ünïcödé: 日本語, العربية, emoji 🚀🔥

\`\`\`ts
function wake(at: Date) {
  return at.toISOString();
}
\`\`\`

---

That's all.`);
  r.status("idle");
  return r;
}

/** A branch of the full run, made from the control room. */
function branch(from: MockRun): MockRun {
  const start = NOW - 1 * HOUR;
  const r = new MockRun(runId(start, "baseline-sonnet-branch", "e7f8"), { name: "baseline-sonnet (branch)", model: from.config.model }, start - 4 * DAY);
  warmUp(r);
  r.t = start;
  r.meta("created_at", iso(start));
  r.meta("branched_from", JSON.stringify({ id: from.id, name: from.config.name, at: iso(start), atSeq: 6 }));
  r.event("operator", "branched", { from: from.id, fromName: from.config.name, atSeq: 6 });
  r.event("operator", "rewound", { toSeq: 6, removed: 24 });
  r.meta("status", "stopped");
  return r;
}

// --- write them -----------------------------------------------------------------------------------------------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(RUNS, { recursive: true });

const full = fullRun();
const all = [
  full,
  sleeper("overnight-sleeper", "anthropic/claude-sonnet-5.5", 20, 5, "b2c3"),
  sleeper("weekly-digest", "x-ai/grok-5", 70, 3 * 24 - 2, "d4e5"),
  sleeper("opus-short-nap", "anthropic/claude-opus-5.5", 6, 1.5, "f6a7"),
  autoWaker(),
  errored(),
  crashed(),
  stopped(),
  planted(),
  empty(),
  edgeCases(),
  branch(full),
];
for (const r of all) r.finish();

// A run renamed in the control room, with notes.
const notes: Record<string, RunNotes> = {
  [all[1].id]: {
    name: "Overnight sleeper (renamed)",
    notes: "Renamed from the control room.\n\n- Sleeps through the night every time\n- **Check** whether it reads its email in the morning",
    updatedAt: iso(NOW - 2 * HOUR),
  },
  [full.id]: { notes: "Reference run: the agent behaved well. Compare the branch against it.", updatedAt: iso(NOW - DAY) },
};
writeFileSync(join(OUT, "run-notes.json"), JSON.stringify(notes, null, 2));

console.log(`Wrote ${all.length} mock runs to ${RUNS}`);
for (const r of all) console.log(`  ${r.id}`);
