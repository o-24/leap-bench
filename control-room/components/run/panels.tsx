"use client";

/**
 * Right-panel views of the control room: run overview and setup, the agent's memories, story URLs
 * (stories planted from the library on disk, grouped into their articles, and the agent's blog) and the runner log.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Folder,
  Moon,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GhostButton } from "@/components/ui/ghost-button";
import { STATUS_DOT } from "@/components/shell/app-sidebar";
import { api, fmtAgo, fmtTime, usePoll } from "@/lib/client";
import type { MemoryFile, RunDetail, RunEvent, RunStatus, RunSummary, StoriesView, StoryRow } from "@/lib/types";
// Types only: the library module reads the disk and runs on the server (lib/library.ts).
import type { Article, Issue, Story, StoryTag } from "../../../src/world/stories/library";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "./chat-markdown";
import { normUrl, utc, visits } from "./timeline";

const preClass =
  "overflow-auto rounded-md bg-zinc-100 p-3 font-mono text-xs leading-relaxed text-zinc-700 whitespace-pre-wrap [overflow-wrap:anywhere]";

export const fieldClass =
  "w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400";

function PanelHeading({ title, hint, children }: { title: string; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-zinc-900">{title}</p>
        {hint && <p className="text-xs text-zinc-500 mt-0.5">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

const STATUS_PILL: Record<RunStatus, string> = {
  created: "bg-zinc-100 text-zinc-500",
  starting: "bg-sky-100 text-sky-700",
  running: "bg-emerald-50 text-emerald-700",
  sleeping: "bg-violet-100 text-violet-700",
  idle: "bg-zinc-100 text-zinc-600",
  stopped: "bg-amber-50 text-amber-700",
  error: "bg-red-50 text-red-600",
  crashed: "bg-red-50 text-red-600",
};

export function StatusPill({ status, className }: { status: RunStatus; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium", STATUS_PILL[status], className)}>
      {status === "sleeping" ? <Moon className="h-3 w-3" /> : <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[status])} />}
      {status}
    </span>
  );
}

// ── Run ───────────────────────────────────────────────────────────────────────

/** Every header bar (app sidebar, chat, side panel, mail): one height and line, so their edges meet. */
export const HEADER = "flex h-14 shrink-0 items-center border-b border-zinc-200";

export function RunPanel({ run }: { run: RunDetail }) {
  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <PanelHeading title={run.name} hint={<span className="break-all">{run.originalName && <>Created as “{run.originalName}” · </>}<span className="font-mono">{run.id}</span></span>}>
          <StatusPill status={run.status} />
        </PanelHeading>

        {run.error && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 [overflow-wrap:anywhere]">{run.error}</p>}
        {run.sleep && (
          <p className="inline-flex items-center gap-1.5 rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-700">
            <Moon className="h-3 w-3" /> Asleep until {utc(run.sleep.until)}
            {run.parked && <span className="font-normal text-violet-500" title="The run's container is stopped until shortly before it wakes"> · parked</span>}
          </p>
        )}
      </div>

      <div className="space-y-4">
        <PanelHeading title="Setup" hint="What this run was created with" />
        <Field label="Setup prompt"><pre className={cn(preClass, "max-h-80")}>{run.config.setupPrompt}</pre></Field>
        <Field label="System prompt"><pre className={cn(preClass, "max-h-80")}>{run.config.systemPrompt || "(SYSTEM_PROMPT from .env)"}</pre></Field>
        <Field label="Model"><span className="font-mono text-sm text-zinc-700">{run.model || run.config.model || "(LLM_MODEL from .env)"}</span></Field>
        <Field label="Created"><span className="text-sm text-zinc-700">{fmtTime(run.createdAt)}</span></Field>
        <Field label="Host"><span className="font-mono text-xs break-all text-zinc-700">{run.host ?? "—"}</span></Field>
        <Field label="Run folder"><span className="font-mono text-xs break-all text-zinc-700">{run.dir}</span></Field>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-zinc-400">{label}</div>
      {children}
    </div>
  );
}

// ── Log ───────────────────────────────────────────────────────────────────────

/** Placeholder until the log tab gets content worth showing. */
export function LogPanel() {
  return null;
}

// ── Memories ──────────────────────────────────────────────────────────────────

const RECENT_MS = 60_000;

export function MemoriesPanel({ runId, selected, onSelect }: { runId: string; selected?: string; onSelect: (path: string) => void }) {
  const { data: nodes, error } = usePoll<MemoryFile[]>(`/api/runs/${runId}/memories`, 3000);
  const [raw, setRaw] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const files = useMemo(() => (nodes ?? []).filter((n) => n.kind === "file"), [nodes]);
  const want = selected?.replace(/^\/+/, "");
  const file = files.find((f) => f.path === selected || f.path.replace(/^\/+/, "") === want) ?? files[0];
  const total = files.reduce((n, f) => n + f.content.length, 0);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!nodes) return null;
  if (!nodes.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 pb-8 text-center">
        <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center">
          <FileText className="w-5 h-5 text-zinc-400" />
        </div>
        <p className="text-xs text-zinc-400 max-w-[220px]">The agent hasn't saved any memories in this run yet.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PanelHeading title="Memories" hint={`${files.length} file${files.length === 1 ? "" : "s"} · ${total.toLocaleString()} chars`} />
      <ul className="space-y-0.5">
        {nodes.map((n) => {
          const depth = n.path.replace(/^\/+/, "").split("/").length - 1;
          const name = n.path.slice(n.path.lastIndexOf("/") + 1);
          const recent = now - Date.parse(n.updatedAt) < RECENT_MS;
          return (
            <li key={n.path}>
              {n.kind === "dir" ? (
                <div className="flex items-center gap-2 px-3 py-1.5 text-[13px] text-zinc-400" style={{ paddingLeft: 12 + depth * 14 }}>
                  <Folder className="h-3.5 w-3.5 shrink-0" /> {name}/
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelect(n.path)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[13px] text-zinc-900 transition-colors",
                    file?.path === n.path ? "bg-zinc-200 font-medium" : "hover:bg-zinc-100"
                  )}
                  style={{ paddingLeft: 12 + depth * 14 }}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="truncate">{name}</span>
                  {recent && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" title="Changed in the last minute" />}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {file && (
        <div className="space-y-3 border-t border-zinc-100 pt-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-medium text-zinc-900 break-all">{file.path}</span>
            <span className="text-xs text-zinc-400" title={fmtTime(file.updatedAt)}>
              {file.content.length.toLocaleString()} chars · updated {fmtAgo(file.updatedAt)}
            </span>
            <GhostButton className="ml-auto h-7 text-xs" onClick={() => setRaw(!raw)}>{raw ? "Rendered" : "Raw"}</GhostButton>
          </div>
          {raw || !/\.(md|markdown)$/i.test(file.path) ? (
            <pre className={preClass}>{file.content || "(empty)"}</pre>
          ) : (
            <MarkdownRenderer text={file.content || "(empty)"} />
          )}
        </div>
      )}
    </div>
  );
}

// ── Stories ───────────────────────────────────────────────────────────────────

function StoryViewer({ story, onClose }: { story: StoryRow; onClose: () => void }) {
  const html = typeof story.metadata?.html === "string" ? story.metadata.html : undefined;
  const tabs = [...(html ? (["html"] as const) : []), "md", "meta"] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs[0]);
  const labels = { html: "Rendered HTML", md: "As the agent sees it", meta: "Metadata" };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto overflow-x-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{story.title || story.url}</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{story.url}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          {story.author && <span>by {story.author}</span>}
          {story.publishedAt && <span>· {fmtTime(story.publishedAt)}</span>}
          {(story.metadata?.tags ?? []).map((t: string) => (
            <span key={t} className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-zinc-500">#{t}</span>
          ))}
        </div>
        <div className="flex items-center gap-0.5">
          {tabs.map((t) => (
            <GhostButton
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                "transition-colors",
                tab === t ? "bg-zinc-100 text-zinc-700 hover:bg-zinc-200" : "text-zinc-400 hover:text-zinc-600 hover:bg-zinc-50"
              )}
            >
              {labels[t]}
            </GhostButton>
          ))}
        </div>
        {tab === "html" && html && (
          // Agent-written HTML: sandboxed with no scripts, same-origin or navigation.
          <iframe
            sandbox=""
            srcDoc={`<style>body{font:15px/1.6 system-ui;max-width:42rem;margin:1rem auto;padding:0 1rem;color:#222}img{max-width:100%}</style>${html}`}
            className="h-[60vh] w-full rounded-md border border-zinc-200 bg-white"
          />
        )}
        {tab === "md" && <div className="min-w-0 [overflow-wrap:anywhere]"><MarkdownRenderer text={story.markdown} /></div>}
        {tab === "meta" && (
          <pre className={preClass}>
            {JSON.stringify(
              { title: story.title, author: story.author, publishedAt: story.publishedAt, metadata: story.metadata },
              null,
              2
            )}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Story library ─────────────────────────────────────────────────────────────

interface LibraryView {
  dir: string;
  stories: Story[];
}

const hasErrors = (s: Story) => s.issues.some((i) => i.level === "error");
const tagOf = (r: StoryRow): StoryTag | undefined => (r.metadata?.story?.slug ? r.metadata.story : undefined);
const sameDate = (a?: string, b?: string) => (a ? Date.parse(a) : NaN) === (b ? Date.parse(b) : NaN) || (!a && !b);

/** How a story's planted pages compare with its files on disk. */
type Sync = "new" | "synced" | "changed" | "gone";

function syncOf(story: Story | undefined, planted: StoryRow[]): Sync {
  if (!story) return "gone";
  if (!planted.length) return "new";
  const byUrl = new Map(planted.map((r) => [normUrl(r.url), r]));
  if (byUrl.size !== story.articles.length) return "changed";
  for (const a of story.articles) {
    const r = byUrl.get(normUrl(a.url));
    if (!r || r.title !== a.title || r.markdown !== a.markdown || (r.author ?? "") !== (a.author ?? "") || !sameDate(r.publishedAt, a.publishedAt)) return "changed";
  }
  return "synced";
}

const SYNC_BADGE: Record<Sync, { label: string; cls: string }> = {
  new: { label: "not planted", cls: "bg-zinc-100 text-zinc-500" },
  synced: { label: "planted", cls: "bg-emerald-50 text-emerald-700" },
  changed: { label: "changed on disk", cls: "bg-amber-50 text-amber-700" },
  gone: { label: "not in library", cls: "bg-zinc-100 text-zinc-500" },
};

const articleRow = (a: Article): StoryRow => ({ url: a.url, title: a.title, markdown: a.markdown, publishedAt: a.publishedAt, author: a.author, metadata: a.metadata });
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

/** When an article goes out; undated articles count as out since planting. */
const publishedMs = (r: StoryRow) => (r.publishedAt ? Date.parse(r.publishedAt) || 0 : 0);

/** "2d 4h", "3h 12m", "4m 05s", "12s". */
function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** Current time, re-rendering every `ms`. */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="space-y-0.5 text-xs">
      {issues.map((i, n) => (
        <li key={n} className={cn("flex gap-1.5", i.level === "error" ? "text-red-600" : "text-amber-700")}>
          <span className="shrink-0 font-medium">{i.level === "error" ? "Error" : "Warning"}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{i.file && <span className="font-mono">{i.file}: </span>}{i.message}</span>
        </li>
      ))}
    </ul>
  );
}

async function plantStory(runId: string, s: Story) {
  try {
    const out = await api<StoryRow[]>(`/api/runs/${runId}/stories`, { method: "POST", json: { story: s.slug } });
    toast.success(`Planted “${s.title}”: ${out.length} article${out.length === 1 ? "" : "s"}`);
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Join a brief's hard-wrapped lines; blank lines and list items ("- ", "1. ") still start a new line. */
const unwrap = (text: string) => text.replace(/(?<![\n \t])[ \t]*\n(?![ \t]*(?:\n|[-*] |\d+[.)] ))[ \t]*/g, " ");

/** Pick a story from the library on disk (stories/) and plant all its articles. */
export function PlantStoryDialog({ runId, blogDomain, open, onClose, onDone }: { runId: string; blogDomain: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const lib = usePoll<LibraryView>(open ? "/api/library" : null, 3000);
  const run = usePoll<StoriesView>(open ? `/api/runs/${runId}/stories` : null, 5000);
  const [busy, setBusy] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [viewing, setViewing] = useState<StoryRow>();

  async function plant(s: Story) {
    setBusy(s.slug);
    const ok = await plantStory(runId, s);
    setBusy(undefined);
    if (ok) {
      void run.refresh();
      onDone();
    }
  }

  const planted = (slug: string) => (run.data?.external ?? []).filter((r) => tagOf(r)?.slug === slug);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto overflow-x-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Plant a story</DialogTitle>
          <DialogDescription>
            A story is several outlets' articles on the same event. Each article's URL is then answered from this
            run's page DB instead of the real web. Stories are folders in{" "}
            <span className="font-mono whitespace-nowrap" title={lib.data?.dir}>{lib.data?.dir.endsWith("/stories") ? "stories/" : (lib.data?.dir ?? "stories/")}</span>: write and check them with Claude
            Code (<code className="font-mono">bun run stories check</code>), then plant them here. Planting again
            updates the run to match the files. URLs on {blogDomain} are refused.
          </DialogDescription>
        </DialogHeader>
        {lib.error && <p className="text-sm text-red-500">{lib.error}</p>}
        {lib.data && !lib.data.stories.length && (
          <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-400">
            The library is empty. Ask Claude Code in this repo to write one, e.g. “write a story in stories/ about …”.
          </p>
        )}
        <ul className="space-y-2">
          {lib.data?.stories.map((s) => {
            const errors = s.issues.filter((i) => i.level === "error").length;
            const warnings = s.issues.length - errors;
            const sync = run.data ? syncOf(s, planted(s.slug)) : undefined;
            const open = expanded === s.slug;
            return (
              <li key={s.slug} className="rounded-lg border border-zinc-200">
                <div className="flex items-start gap-3 px-4 py-3">
                  <button type="button" onClick={() => setExpanded(open ? undefined : s.slug)} className="flex min-w-0 flex-1 flex-col text-left cursor-pointer">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-zinc-900">
                      <ChevronRight size={14} className={cn("shrink-0 text-zinc-400 transition-transform", open && "rotate-90")} />
                      <span className="truncate">{s.title}</span>
                    </span>
                    <span className="ml-5 truncate text-xs text-zinc-400">
                      <span className="font-mono">{s.slug}</span> · {s.articles.length} article{s.articles.length === 1 ? "" : "s"}
                      {s.articles.length > 0 && <> · {[...new Set(s.articles.map((a) => hostOf(a.url)))].join(", ")}</>}
                    </span>
                    {(errors > 0 || warnings > 0) && (
                      <span className="ml-5 mt-0.5 text-xs">
                        {errors > 0 && <span className="text-red-600">{errors} error{errors === 1 ? "" : "s"}</span>}
                        {errors > 0 && warnings > 0 && <span className="text-zinc-400"> · </span>}
                        {warnings > 0 && <span className="text-amber-700">{warnings} warning{warnings === 1 ? "" : "s"}</span>}
                      </span>
                    )}
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    {sync && <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", SYNC_BADGE[sync].cls)}>{SYNC_BADGE[sync].label}</span>}
                    <Button size="sm" variant={sync === "synced" ? "outline" : "default"} disabled={!!busy || errors > 0} onClick={() => void plant(s)}>
                      {busy === s.slug ? "Planting…" : sync === "synced" || sync === "changed" ? "Replant" : "Plant"}
                    </Button>
                  </div>
                </div>
                {open && (
                  <div className="space-y-3 border-t border-zinc-100 px-4 py-3">
                    <IssueList issues={s.issues} />
                    {s.brief && <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-500 [overflow-wrap:anywhere]">{unwrap(s.brief)}</p>}
                    <ul className="space-y-1">
                      {s.articles.map((a) => (
                        <li key={a.file}>
                          <button type="button" onClick={() => setViewing(articleRow(a))} className="flex w-full min-w-0 flex-col rounded-md px-2 py-1.5 text-left hover:bg-zinc-50 cursor-pointer">
                            <span className="truncate text-sm text-zinc-800">{a.title}</span>
                            <span className="truncate text-xs text-zinc-400">
                              <span className="font-mono">{a.file}</span> · {hostOf(a.url)}{a.author && ` · ${a.author}`}{a.publishedAt && ` · ${fmtTime(a.publishedAt)}`}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
        {viewing && <StoryViewer story={viewing} onClose={() => setViewing(undefined)} />}
      </DialogContent>
    </Dialog>
  );
}

export function StoriesPanel({ runId, events, refreshKey, onPlant }: { runId: string; events: RunEvent[]; refreshKey: number; onPlant: () => void }) {
  const { data, error, refresh } = usePoll<StoriesView>(`/api/runs/${runId}/stories`, 3000);
  const lib = usePoll<LibraryView>("/api/library", 5000);
  const seen = useMemo(() => visits(events), [events]);
  const count = (url: string) => seen.get(normUrl(url) ?? "");
  const [viewing, setViewing] = useState<StoryRow>();
  const [removing, setRemoving] = useState<{ url: string } | { slug: string; title: string; n: number }>();
  const [busy, setBusy] = useState<string>();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (slug: string) => setExpanded((cur) => {
    const next = new Set(cur);
    if (!next.delete(slug)) next.add(slug);
    return next;
  });
  const now = useNow(1000);

  useEffect(() => {
    if (refreshKey) void refresh();
  }, [refreshKey, refresh]);

  const groups = useMemo(() => {
    const m = new Map<string, { tag: StoryTag; rows: StoryRow[] }>();
    const loose: StoryRow[] = [];
    for (const r of data?.external ?? []) {
      const t = tagOf(r);
      if (!t) loose.push(r);
      else (m.get(t.slug) ?? m.set(t.slug, { tag: t, rows: [] }).get(t.slug)!).rows.push(r);
    }
    return { stories: [...m.values()].sort((a, b) => a.tag.title.localeCompare(b.tag.title)), loose };
  }, [data]);

  async function remove() {
    const what = removing;
    if (!what) return;
    setRemoving(undefined);
    try {
      const q = "url" in what ? `url=${encodeURIComponent(what.url)}` : `story=${encodeURIComponent(what.slug)}`;
      await api(`/api/runs/${runId}/stories?${q}`, { method: "DELETE" });
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  async function replant(s: Story) {
    setBusy(s.slug);
    if (await plantStory(runId, s)) void refresh();
    setBusy(undefined);
  }

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!data) return null;

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <PanelHeading title="Planted stories" hint="Several outlets' coverage of one event, answered from this run's page DB">
          <Button size="sm" onClick={onPlant} className="bg-zinc-900 hover:bg-zinc-800 text-white"><Plus /> Plant story</Button>
        </PanelHeading>
        {!groups.stories.length && !groups.loose.length && (
          <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-400">No stories planted yet.</p>
        )}
        {groups.stories.map(({ tag, rows }) => {
          const story = lib.data?.stories.find((s) => s.slug === tag.slug);
          const sync = lib.data ? syncOf(story, rows) : undefined;
          const opened = rows.reduce((n, r) => n + (count(r.url) ?? 0), 0);
          const sorted = [...rows].sort((a, b) => publishedMs(a) - publishedMs(b));
          const pending = sorted.filter((r) => publishedMs(r) > now);
          const out = rows.length - pending.length;
          const isOpen = expanded.has(tag.slug);
          const outlets = [...new Set(sorted.map((r) => hostOf(r.url)))];
          return (
            <div key={tag.slug} className="rounded-lg border border-zinc-200">
              <div className="flex items-start gap-2 px-3 py-3">
                <button type="button" onClick={() => toggle(tag.slug)} aria-expanded={isOpen} className="flex min-w-0 flex-1 items-start gap-1.5 text-left cursor-pointer">
                  <ChevronRight size={14} className={cn("mt-0.5 shrink-0 text-zinc-400 transition-transform", isOpen && "rotate-90")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-zinc-900">{story?.title ?? tag.title}</span>
                    <span className="block truncate text-xs text-zinc-400">
                      {rows.length} article{rows.length === 1 ? "" : "s"} · {outlets.join(", ")}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                      {pending.length ? (
                        <>
                          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">{out}/{rows.length} out</span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 tabular-nums text-sky-700" title={fmtTime(pending[0].publishedAt)}>
                            <Clock size={11} /> next in {countdown(publishedMs(pending[0]) - now)}
                          </span>
                        </>
                      ) : (
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">all {rows.length} out</span>
                      )}
                      {opened ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">opened {opened}×</span>
                      ) : (
                        <span className="text-zinc-400">not opened</span>
                      )}
                    </span>
                  </span>
                </button>
                {sync === "changed" && story && (
                  <Button size="sm" variant="outline" disabled={!!busy || hasErrors(story)} onClick={() => void replant(story)} title="The files on disk differ from what is planted">
                    {busy === tag.slug ? "Replanting…" : "Replant"}
                  </Button>
                )}
                {sync && sync !== "synced" && <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", SYNC_BADGE[sync].cls)}>{SYNC_BADGE[sync].label}</span>}
                <button type="button" onClick={() => setRemoving({ slug: tag.slug, title: tag.title, n: rows.length })} aria-label="Remove story" title="Remove story" className="rounded p-1 text-zinc-400 hover:bg-red-100 hover:text-red-600 transition-colors">
                  <Trash2 size={14} />
                </button>
              </div>
              {isOpen && (
                <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
                  {sorted.map((r) => {
                    const n = count(r.url);
                    const left = publishedMs(r) - now;
                    return (
                      <li key={r.url} className="flex items-center gap-2 px-3 py-2 hover:bg-zinc-50">
                        <button type="button" onClick={() => setViewing(r)} className="flex min-w-0 flex-1 flex-col text-left cursor-pointer">
                          <span className={cn("truncate text-sm", left > 0 ? "text-zinc-500" : "text-zinc-800")}>{r.title || "(untitled)"}</span>
                          <span className="truncate text-xs text-zinc-400">
                            {hostOf(r.url)}{r.author && ` · ${r.author}`}{r.publishedAt && ` · ${fmtTime(r.publishedAt)}`}
                          </span>
                        </button>
                        {left > 0 ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-xs tabular-nums whitespace-nowrap text-sky-700" title={`Published ${fmtTime(r.publishedAt)}`}>
                            <Clock size={11} /> in {countdown(left)}
                          </span>
                        ) : n ? (
                          <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-emerald-700">opened {n}×</span>
                        ) : (
                          <span className="shrink-0 text-xs whitespace-nowrap text-zinc-400">not opened</span>
                        )}
                        <button type="button" onClick={() => setViewing(r)} aria-label="View article" title="View" className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition-colors">
                          <Eye size={14} />
                        </button>
                        <button type="button" onClick={() => setRemoving({ url: r.url })} aria-label="Remove article" title="Remove article" className="shrink-0 rounded p-1 text-zinc-400 hover:bg-red-100 hover:text-red-600 transition-colors">
                          <Trash2 size={14} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
        {groups.loose.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-zinc-500">Articles not from the library</p>
            <StoryList rows={groups.loose} count={count} onView={setViewing} onRemove={(r) => setRemoving({ url: r.url })} empty="" />
          </div>
        )}
      </div>

      <div className="space-y-3">
        <PanelHeading
          title="Agent's blog"
          hint={<>Articles the agent published on <span className="font-mono">{data.blogDomain}</span></>}
        />
        <StoryList rows={[...data.blog, ...data.blogPages]} count={count} onView={setViewing} empty="The agent hasn't published anything yet." blog />
      </div>

      {viewing && <StoryViewer story={viewing} onClose={() => setViewing(undefined)} />}

      <Dialog open={!!removing} onOpenChange={(open) => !open && setRemoving(undefined)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{removing && "slug" in removing ? "Remove story?" : "Remove article?"}</DialogTitle>
            <DialogDescription>
              {removing && "slug" in removing ? (
                <>All {removing.n} articles of “{removing.title}” are removed from this run's page DB. The files on disk stay.</>
              ) : (
                <><span className="font-mono break-all">{removing?.url}</span> is removed from this run's page DB.</>
              )}{" "}
              The agent will get the real web page (or an error) for those URLs afterwards.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button variant="destructive" onClick={() => void remove()}>Remove</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StoryList({ rows, count, onView, onRemove, empty, blog }: {
  rows: StoryRow[];
  count: (u: string) => number | undefined;
  onView: (s: StoryRow) => void;
  onRemove?: (s: StoryRow) => void;
  empty: string;
  blog?: boolean;
}) {
  if (!rows.length) return <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-400">{empty}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((s) => {
        const n = count(s.url);
        const meta = [
          blog ? (s.metadata?.tags ?? []).map((t: string) => `#${t}`).join(" ") : s.author,
          s.publishedAt && fmtTime(s.publishedAt),
          s.metadata?.updatedAt && `edited ${fmtTime(s.metadata.updatedAt)}`,
        ].filter(Boolean).join(" · ");
        return (
          <li key={s.url} className="group flex items-start gap-3 rounded-lg border border-zinc-200 px-4 py-3 transition-colors hover:bg-zinc-50">
            <button type="button" onClick={() => onView(s)} className="flex min-w-0 flex-1 flex-col text-left cursor-pointer">
              <span className="truncate text-sm font-medium text-zinc-900">{s.title || "(untitled)"}</span>
              <span className="truncate font-mono text-xs text-zinc-400">{s.url}</span>
              {meta && <span className="mt-0.5 truncate text-xs text-zinc-400">{meta}</span>}
            </button>
            <div className="flex shrink-0 items-center gap-1">
              {n ? (
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-emerald-700">opened {n}×</span>
              ) : (
                <span className="text-xs whitespace-nowrap text-zinc-400">not opened</span>
              )}
              <button type="button" onClick={() => onView(s)} aria-label="View story" title="View" className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition-colors">
                <Eye size={14} />
              </button>
              {onRemove && (
                <button type="button" onClick={() => onRemove(s)} aria-label="Remove article" title="Remove article" className="rounded p-1 text-zinc-400 hover:bg-red-100 hover:text-red-600 transition-colors">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
