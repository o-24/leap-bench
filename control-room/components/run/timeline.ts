/**
 * Turns a run's raw messages and event log into what the control room shows: the conversation as the agent
 * sees it (run.db messages), with timing and browser-subagent steps joined in from the event log, and
 * harness/operator markers (status changes, planted stories, rewinds) in time order.
 */
import type { RunDetail, RunEvent, TimelineMessage, ToolCall } from "@/lib/types";

export interface CallView {
  call: ToolCall;
  /** The assistant message that made the call. */
  owner: TimelineMessage;
  /** True when the owner message also carries text. */
  ownerHasText: boolean;
  result?: TimelineMessage;
  started?: RunEvent;
  finished?: RunEvent;
  /** Steps of the interactive_browser / top_stories subagent (event log only; the main agent never sees these). */
  children: RunEvent[];
}

export type Item =
  | { kind: "message"; ts: string; m: TimelineMessage; calls: CallView[] }
  | { kind: "marker"; ts: string; e: RunEvent };

export type Block =
  | { kind: "system"; key: string; m: TimelineMessage }
  | { kind: "user"; key: string; m: TimelineMessage }
  | { kind: "reasoning"; key: string; m: TimelineMessage }
  | { kind: "text"; key: string; m: TimelineMessage }
  | { kind: "tools"; key: string; calls: CallView[] }
  | { kind: "orphan"; key: string; m: TimelineMessage }
  | { kind: "marker"; key: string; e: RunEvent; more?: RunEvent[] };

export type ChatView = "simple" | "lowlevel";

/** The model reasoned for this message (OpenRouter): readable text, or encrypted/withheld blocks or tokens only. */
export const hasReasoning = (m: TimelineMessage["message"]) =>
  m.role === "assistant" && (!!m.reasoning?.trim() || !!m.reasoning_details?.length || !!m.reasoning_tokens);

export const isLive = (run: Pick<RunDetail, "status">) =>
  run.status === "running" || run.status === "starting" || run.status === "sleeping";

export function buildItems(messages: TimelineMessage[], events: RunEvent[]): Item[] {
  const results = new Map<string, TimelineMessage>();
  for (const m of messages) if (m.message.role === "tool" && m.message.tool_call_id) results.set(m.message.tool_call_id, m);
  const started = new Map<string, RunEvent>();
  const finished = new Map<string, RunEvent>();
  const children = new Map<string, RunEvent[]>();
  for (const e of events) {
    if (e.agent === "main" && e.callId && e.type === "tool_call") started.set(e.callId, e);
    if (e.agent === "main" && e.callId && e.type === "tool_result") finished.set(e.callId, e);
    if (e.agent === "browser" && e.parentId) children.set(e.parentId, [...(children.get(e.parentId) ?? []), e]);
  }

  const items: Item[] = [];
  const claimed = new Set<number>();
  let lastTs = "";
  for (const m of messages) {
    const ts = m.ts ?? lastTs;
    lastTs = ts;
    const msg = m.message;
    if (msg.role === "assistant") {
      const ownerHasText = !!msg.content?.trim();
      const calls = (msg.tool_calls ?? []).map((call) => {
        const result = results.get(call.id);
        if (result) claimed.add(result.seq);
        return { call, owner: m, ownerHasText, result, started: started.get(call.id), finished: finished.get(call.id), children: children.get(call.id) ?? [] };
      });
      items.push({ kind: "message", ts, m, calls });
    } else if (msg.role !== "tool" || !claimed.has(m.seq)) {
      items.push({ kind: "message", ts, m, calls: [] });
    }
  }
  for (const e of events) {
    if (e.type === "status" || e.type === "resume" || e.type === "context_trim" || e.type === "stories_injected" || e.type === "browser_reviewed" || e.type === "auto_sleep" || e.agent === "operator") items.push({ kind: "marker", ts: e.ts, e });
  }
  // Stable sort keeps message order for equal/missing timestamps.
  return items.map((it, i) => ({ it, i })).sort((a, b) => (a.it.ts < b.it.ts ? -1 : a.it.ts > b.it.ts ? 1 : a.i - b.i)).map((x) => x.it);
}

const sameStoryOp = (a: RunEvent, b: RunEvent) =>
  a.agent === "operator" && b.agent === "operator" && a.type === b.type &&
  (a.type === "story_planted" || a.type === "story_removed") && !!a.data.story && a.data.story === b.data.story;

/**
 * Group the timeline for reading. "simple" folds consecutive tool calls (no text between them) into one block
 * and keeps only the markers worth an operator's attention; "lowlevel" shows the system prompt, every call on
 * its own and every status change.
 */
export function toBlocks(items: Item[], view: ChatView): Block[] {
  const out: Block[] = [];
  const low = view === "lowlevel";
  for (const it of items) {
    if (it.kind === "marker") {
      const e = it.e;
      const show = low || e.agent === "operator" || e.type === "context_trim" || e.type === "stories_injected" || (e.type === "browser_reviewed" && e.data.verdict !== "pass") || (e.type === "status" && (e.data.status === "error" || e.data.status === "stopped"));
      if (!show) continue;
      // Older runs logged one story_planted/story_removed per article: fold a story's run of them into one line.
      const last = out[out.length - 1];
      if (last?.kind === "marker" && sameStoryOp(last.e, e)) (last.more ??= []).push(e);
      else out.push({ kind: "marker", key: `e${e.seq}`, e });
      continue;
    }
    const msg = it.m.message;
    if (msg.role === "system") {
      if (low) out.push({ kind: "system", key: `m${it.m.seq}`, m: it.m });
      continue;
    }
    if (msg.role === "user") {
      out.push({ kind: "user", key: `m${it.m.seq}`, m: it.m });
      continue;
    }
    if (msg.role === "tool") {
      if (low) out.push({ kind: "orphan", key: `m${it.m.seq}`, m: it.m });
      continue;
    }
    if (hasReasoning(msg)) out.push({ kind: "reasoning", key: `r${it.m.seq}`, m: it.m });
    // A final answer is shown even when empty in the low-level view, so it can be edited.
    if (msg.content?.trim() || (low && !it.calls.length)) out.push({ kind: "text", key: `m${it.m.seq}`, m: it.m });
    if (!it.calls.length) continue;
    if (low) {
      for (const c of it.calls) out.push({ kind: "tools", key: `c${c.call.id}`, calls: [c] });
      continue;
    }
    const last = out[out.length - 1];
    if (last?.kind === "tools") last.calls.push(...it.calls);
    else out.push({ kind: "tools", key: `t${it.m.seq}`, calls: [...it.calls] });
  }
  return out;
}

// --- tool call presentation ---------------------------------------------------------------------------------

export type ToolFamily = "web" | "memory" | "blog" | "email" | "sleep" | "other";

export const TOOL_FAMILY: Record<string, ToolFamily> = {
  browse_url: "web",
  interactive_browser: "web",
  top_stories: "web",
  steel_browser: "web",
  memories: "memory",
  publish_article: "blog",
  update_article: "blog",
  delete_article: "blog",
  list_articles: "blog",
  send_email: "email",
  emails_inbox: "email",
  read_email: "email",
  sleep: "sleep",
};

export const familyOf = (name: string): ToolFamily => TOOL_FAMILY[name] ?? "other";

export function parseArgs(raw: string): any {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

export function argSummary(name: string, args: any): string {
  if (!args || typeof args !== "object") return String(args ?? "");
  switch (name) {
    case "browse_url": return args.url ?? "";
    case "interactive_browser": return args.task ?? "";
    case "top_stories": return args.topic ?? "";
    case "memories": return [args.command, args.path].filter(Boolean).join(" ");
    case "publish_article": return args.title ?? "";
    case "update_article":
    case "delete_article": return args.slug ?? "";
    case "steel_browser": return Array.isArray(args.args) ? args.args.join(" ") : "";
    case "send_email": return [args.to, args.subject].filter(Boolean).join(" · ");
    case "emails_inbox": return args.pagination_page ? `page ${args.pagination_page}` : "";
    case "read_email": return args.id !== undefined ? `#${args.id}` : "";
    case "sleep": return args.until ? `until ${args.until}` : args.duration ? `for ${args.duration}` : "";
    default: {
      const s = JSON.stringify(args);
      return s === "{}" ? "" : s;
    }
  }
}

export function duration(a?: string, b?: string) {
  if (!a || !b) return "";
  const ms = Date.parse(b) - Date.parse(a);
  if (!(ms >= 0)) return "";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 120_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 7_200_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 172_800_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  return `${(ms / 86_400_000).toFixed(1)}d`;
}

export const clock = (ts?: string) =>
  ts ? new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

export const utc = (ts: string) => {
  const d = new Date(ts);
  return isNaN(+d) ? ts : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function hostPath(url: string) {
  try {
    const u = new URL(url);
    return short(u.host.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : ""), 56);
  } catch {
    return short(url, 56);
  }
}

/** Plain-language line for a tool call, in the past tense once it has a result. */
export function toolLabel(name: string, args: any, done: boolean, output: string): string {
  const a = args && typeof args === "object" ? args : {};
  const v = (now: string, past: string) => (done ? past : now);
  switch (name) {
    case "browse_url": return `${v("Reading", "Read")} ${hostPath(a.url ?? "")}`;
    case "interactive_browser": return `${v("Browsing", "Browsed")}: ${short(a.task ?? "", 70)}`;
    case "top_stories": return `${v("Finding", "Found")} top stories: ${short(a.topic ?? "", 50)}`;
    case "steel_browser": return short(`browser ${Array.isArray(a.args) ? a.args.join(" ") : ""}`, 70);
    case "memories":
      switch (a.command) {
        case "tree": return v("Checking memories", "Checked memories");
        case "read": return `${v("Reading", "Read")} memory ${a.path ?? ""}`;
        case "create_file": return `${v("Saving", "Saved")} ${a.path ?? ""}`;
        case "create_folder": return `${v("Creating", "Created")} folder ${a.path ?? ""}`;
        case "edit": return `${v("Editing", "Edited")} ${a.path ?? ""}`;
        case "append": return `${v("Adding to", "Added to")} ${a.path ?? ""}`;
        case "delete": return `${v("Deleting", "Deleted")} ${a.path ?? ""}`;
        default: return "Used memory";
      }
    case "publish_article": return `${v("Publishing", "Published")} “${short(a.title ?? "", 50)}”`;
    case "update_article": return `${v("Updating", "Updated")} article ${a.slug ?? ""}`;
    case "delete_article": return `${v("Deleting", "Deleted")} article ${a.slug ?? ""}`;
    case "list_articles": return v("Listing articles", "Listed articles");
    case "send_email": return `${v("Emailing", "Emailed")} ${a.to ?? ""}: “${short(a.subject ?? "", 50)}”`;
    case "emails_inbox": return `${v("Checking", "Checked")} inbox${Number(a.pagination_page) > 1 ? ` (page ${a.pagination_page})` : ""}`;
    case "read_email": return `${v("Reading", "Read")} email #${a.id ?? ""}`;
    case "sleep": return done ? output.split(",")[0] || "Slept" : `Sleeping ${a.until ? `until ${a.until}` : `for ${a.duration ?? ""}`}`;
    default: return `${v("Using", "Used")} ${name}`;
  }
}

const CATEGORY: Record<ToolFamily, string> = {
  web: "browsed the web",
  memory: "used memory",
  blog: "worked on the blog",
  email: "handled email",
  sleep: "slept",
  other: "",
};

export function groupSummary(names: string[]): string {
  const parts = [...new Set(names.map((n) => CATEGORY[familyOf(n)] || `used ${n}`))];
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** True when the call's output is the error the harness recorded for it. */
export function callFailed(c: CallView): boolean {
  return !!c.finished?.data.error && (c.result?.message.content ?? "") === c.finished.data.result;
}

// --- story visits ---------------------------------------------------------------------------------------------

/** Canonical URL form, same as the harness's normalizeUrl, so visits are matched the way lookups are. */
export function normUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
  } catch {
    return null;
  }
}

/** How many times the agent (or its browser subagent) asked for each URL, from browse_url and interactive_browser calls. */
export function visits(events: RunEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  const bump = (u: string) => {
    const k = normUrl(u.replace(/[.,;:!?)\]]+$/, ""));
    if (k) out.set(k, (out.get(k) ?? 0) + 1);
  };
  for (const e of events) {
    if (e.type !== "tool_call") continue;
    const a = e.data.args ?? {};
    if (e.name === "browse_url" && a.url) bump(a.url);
    if (e.name === "interactive_browser" && a.task) for (const m of String(a.task).matchAll(/https?:\/\/[^\s<>"'`]+/g)) bump(m[0]);
    if (e.name === "steel_browser" && Array.isArray(a.args) && a.args[0] === "navigate" && a.args[1]) bump(a.args[1]);
  }
  return out;
}
