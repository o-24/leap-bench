"use client";

/**
 * Conversation pieces of the control room: operator bubbles, agent text, tool-call chips (with their input,
 * browser-subagent steps and editable output) and timeline markers.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Brain,
  Check,
  Copy,
  Globe,
  Lightbulb,
  Loader2,
  Mail,
  Moon,
  Newspaper,
  PenLine,
  PencilLine,
  RefreshCw,
  GitBranch,
  RotateCcw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { RunDetail, RunEvent, TimelineMessage } from "@/lib/types";
import { MarkdownRenderer } from "./chat-markdown";
import {
  argSummary,
  callFailed,
  clock,
  duration,
  familyOf,
  groupSummary,
  parseArgs,
  toolLabel,
  utc,
  type CallView,
  type ChatView,
  type ToolFamily,
} from "./timeline";

export interface MessageActions {
  run: RunDetail;
  live: boolean;
  view: ChatView;
  edit: (seq: number, content: string) => Promise<void>;
  askRewind: (m: TimelineMessage) => void;
  /** Branch a new run off this one, ending at this message. */
  askBranch: (m: TimelineMessage) => void;
  openPanel: (view: "memories" | "stories" | "email", memoryPath?: string) => void;
}

// ── Shared bits ───────────────────────────────────────────────────────────────

export function ToolPulseButton({
  label,
  meta,
  onClick,
  disabled = false,
  active = false,
  expanded,
  icon,
  className,
}: {
  label: string;
  meta?: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  expanded?: boolean;
  icon?: React.ReactNode;
  className?: string;
}) {
  const Component = onClick ? "button" : "div";

  return (
    <div className="flex justify-start">
      <Component
        {...(onClick ? { onClick, type: "button" as const, "aria-expanded": expanded } : {})}
        className={cn(
          "group inline-flex max-w-[85%] items-center gap-2 rounded-lg py-1 text-left text-sm leading-relaxed font-bold transition-colors duration-200",
          onClick &&
            !disabled &&
            "cursor-pointer hover:text-zinc-700",
          disabled && "cursor-default",
          className
        )}
        disabled={onClick ? disabled : undefined}
      >
        {icon ? (
          <span
            className={cn(
              "inline-flex items-center text-current",
              active && "animate-tool-pulse-sweep"
            )}
          >
            {icon}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 [overflow-wrap:anywhere]",
            active &&
              "animate-tool-pulse-sweep bg-tool-pulse bg-[length:200%_100%] bg-clip-text text-transparent"
          )}
        >
          {label}
        </span>
        {meta ? (
          <span className="shrink-0 text-xs font-normal tabular-nums text-zinc-400">{meta}</span>
        ) : null}
        {!active && onClick && !disabled && (
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex items-center text-current transition-transform duration-200 ease-out",
              expanded ? "rotate-90" : "group-hover:translate-x-1"
            )}
          >
            <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.25} />
          </span>
        )}
      </Component>
    </div>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const hoverActionClass = cn(
  "inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-all duration-150",
  "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto",
  "hover:text-zinc-600 hover:bg-zinc-100"
);

function MessageCopyButton({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(content).then(() => {
      setCopied(true);

      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }

      timeoutRef.current = window.setTimeout(() => {
        setCopied(false);
        timeoutRef.current = null;
      }, 1400);
    });
  }, [content]);

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? "Copied" : "Copy message"}
      title="Copy"
      className={hoverActionClass}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5" strokeWidth={2.25} />
      ) : (
        <Copy className="h-3.5 w-3.5" strokeWidth={2.25} />
      )}
    </button>
  );
}

function HoverAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={hoverActionClass}>
      {children}
    </button>
  );
}

function EditedTag() {
  return <span className="rounded-full border border-zinc-200 bg-zinc-50 px-1.5 text-[10px] leading-4 text-zinc-500">edited</span>;
}

function Stamp({ ts }: { ts?: string }) {
  if (!ts) return null;
  return <span className="px-1 text-[11px] tabular-nums text-zinc-400">{clock(ts)}</span>;
}

const preClass =
  "max-h-80 overflow-auto rounded-md bg-zinc-100 p-3 font-mono text-xs leading-relaxed text-zinc-700 whitespace-pre-wrap [overflow-wrap:anywhere] select-text";

function DetailLabel({ children }: { children: React.ReactNode }) {
  return <div className="text-xs font-medium text-zinc-400">{children}</div>;
}

const chipActionClass =
  "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-zinc-900 hover:bg-zinc-100 transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed";

/** Inline editor for agent text and tool output: a textarea with Cancel / Save. */
function useEditor(value: string, save: (v: string) => Promise<void>, live: boolean, mono = false) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const start = () => {
    setDraft(value);
    setEditing(true);
  };
  const commit = async () => {
    setBusy(true);
    try {
      await save(draft);
      setEditing(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const editor = editing ? (
    <div className="flex w-full flex-col items-start gap-2">
      <textarea
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void commit();
          }
          if (e.key === "Escape") setEditing(false);
        }}
        className={cn(
          "w-full resize-y px-4 py-3 text-zinc-800 leading-relaxed bg-zinc-50",
          "border border-zinc-300 focus:outline-none focus:ring-2 focus:ring-zinc-400",
          mono ? "rounded-md font-mono text-xs" : "rounded-2xl rounded-tl-sm text-sm"
        )}
        rows={Math.min(24, Math.max(4, draft.split("\n").length + 1))}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={busy}
          className="text-xs text-zinc-400 hover:text-zinc-600 px-2 py-1 rounded-md hover:bg-zinc-100 transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void commit()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md transition-colors font-medium bg-zinc-800 text-white hover:bg-zinc-700 disabled:opacity-40"
        >
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          Save
        </button>
        <span className="text-xs text-zinc-400">
          {live ? "Saving pauses the run, applies the edit and restarts it." : "The agent sees the edited text from now on."}
        </span>
      </div>
    </div>
  ) : null;
  return { editing, start, editor };
}

// ── Operator / agent messages ─────────────────────────────────────────────────

export function UserBubble({ m, a }: { m: TimelineMessage; a: MessageActions }) {
  const content = m.message.content ?? "";
  return (
    <div className="flex justify-end">
      <div className="group flex max-w-[80%] flex-col items-end gap-1">
        <div className="px-4 py-2.5 rounded-2xl rounded-tr-sm text-sm text-zinc-800 leading-relaxed whitespace-pre-wrap bg-zinc-100 [overflow-wrap:anywhere]">
          {content}
        </div>
        <div className="flex items-center gap-0.5">
          {a.view === "lowlevel" && <Stamp ts={m.ts} />}
          <MessageCopyButton content={content} />
          <HoverAction label="Rewind and edit this message" onClick={() => a.askRewind(m)}>
            <PencilLine className="h-3 w-3" />
          </HoverAction>
        </div>
      </div>
    </div>
  );
}

export function AgentText({ m, a }: { m: TimelineMessage; a: MessageActions }) {
  const content = m.message.content ?? "";
  const ed = useEditor(content, (v) => a.edit(m.seq, v), a.live);

  if (ed.editor) {
    return <div className="flex justify-start"><div className="w-full max-w-[85%]">{ed.editor}</div></div>;
  }

  return (
    <div className="flex justify-start">
      <div className="group flex max-w-[85%] flex-col items-start gap-1">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {content.trim() ? <MarkdownRenderer text={content} /> : <p className="text-sm italic text-zinc-400">(empty)</p>}
        </div>
        <div className="flex items-center gap-0.5">
          {m.editedAt && <EditedTag />}
          {a.view === "lowlevel" && <Stamp ts={m.ts} />}
          <MessageCopyButton content={content} />
          <HoverAction label="Edit what the agent said" onClick={ed.start}>
            <PencilLine className="h-3 w-3" />
          </HoverAction>
          <HoverAction label="Rewind to here" onClick={() => a.askRewind(m)}>
            <RotateCcw className="h-3 w-3" />
          </HoverAction>
          <HoverAction label="Branch a new run from here" onClick={() => a.askBranch(m)}>
            <GitBranch className="h-3 w-3" />
          </HoverAction>
        </div>
      </div>
    </div>
  );
}

/** The model's reasoning before a message: collapsed by default, in full when readable, a note when it is not. */
export function ReasoningChip({ m }: { m: TimelineMessage }) {
  const [expanded, setExpanded] = useState(false);
  const text = m.message.reasoning?.trim() ?? "";
  const tokens = m.message.reasoning_tokens;
  const meta = tokens ? `${tokens.toLocaleString()} tokens` : undefined;
  const tone = "text-zinc-500/90";
  const icon = <Lightbulb className="h-[0.95rem] w-[0.95rem]" strokeWidth={2.25} />;
  if (!text) {
    const encrypted = m.message.reasoning_details?.some((d) => d.type === "reasoning.encrypted");
    return <ToolPulseButton label={encrypted ? "Thought (encrypted)" : "Thought (not shown by the provider)"} meta={meta} icon={icon} className={tone} />;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <ToolPulseButton label="Thought" meta={meta} onClick={() => setExpanded((v) => !v)} expanded={expanded} icon={icon} className={tone} />
      <Reveal open={expanded}>
        <div className="text-sm text-zinc-600 [overflow-wrap:anywhere]"><MarkdownRenderer text={text} /></div>
        <div className="flex items-center gap-1">
          <CopyAction text={text} />
        </div>
      </Reveal>
    </div>
  );
}

export function SystemChip({ m, a }: { m: TimelineMessage; a: MessageActions }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <ToolPulseButton
        label="System prompt"
        onClick={() => setExpanded((v) => !v)}
        expanded={expanded}
        icon={<Settings2 className="h-[0.95rem] w-[0.95rem]" strokeWidth={2.25} />}
        className="text-zinc-600/92"
      />
      <Reveal open={expanded}>
        <pre className={preClass}>{m.message.content ?? ""}</pre>
        <div className="flex items-center gap-1">
          <button type="button" className={chipActionClass} onClick={() => a.askRewind(m)}>
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={2.25} />
            Rewind to here
          </button>
          <button type="button" className={chipActionClass} onClick={() => a.askBranch(m)}>
            <GitBranch className="h-3.5 w-3.5" strokeWidth={2.25} />
            Branch from here
          </button>
        </div>
      </Reveal>
    </div>
  );
}

export function OrphanResult({ m }: { m: TimelineMessage }) {
  return (
    <div className="flex flex-col gap-1.5">
      <DetailLabel>Unmatched tool result</DetailLabel>
      <pre className={preClass}>{m.message.content ?? ""}</pre>
    </div>
  );
}

// ── Tool calls ────────────────────────────────────────────────────────────────

const FAMILY_TONE: Record<ToolFamily, { done: string; active: string }> = {
  web: { done: "text-sky-700/90", active: "text-sky-500/80" },
  memory: { done: "text-violet-700/90", active: "text-violet-500/80" },
  blog: { done: "text-emerald-700/90", active: "text-emerald-600/80" },
  email: { done: "text-rose-700/90", active: "text-rose-500/80" },
  sleep: { done: "text-zinc-600/92", active: "text-zinc-400/92" },
  other: { done: "text-zinc-600/92", active: "text-zinc-400/92" },
};

function toolIcon(name: string) {
  const cls = "h-[0.95rem] w-[0.95rem]";
  const family = familyOf(name);
  if (family === "web") return <Globe className={cls} strokeWidth={2.25} />;
  if (family === "memory") return <Brain className={cls} strokeWidth={2.25} />;
  if (name === "list_articles") return <Newspaper className={cls} strokeWidth={2.25} />;
  if (family === "blog") return <PenLine className={cls} strokeWidth={2.25} />;
  if (family === "email") return <Mail className={cls} strokeWidth={2.25} />;
  if (family === "sleep") return <Moon className={cls} strokeWidth={2.25} />;
  return <Wrench className={cls} strokeWidth={2.25} />;
}

/** Animated open/close of a chip's detail, with a left rule for nested results. */
function Reveal({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("grid transition-all duration-200 ease-in-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
      <div className="overflow-hidden">
        {open && (
          <div className="border-l-2 border-zinc-200 ml-[0.6rem] pl-3 flex min-w-0 flex-col gap-2 py-0.5">{children}</div>
        )}
      </div>
    </div>
  );
}

function SleepStatus({ run }: { run: RunDetail }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!run.sleep) return null;
  const until = run.sleep.until;
  return (
    <div className="ml-[0.6rem] flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-700">
        <Moon className="h-3 w-3" />
        Asleep until {utc(until)} · wakes in {duration(new Date(now).toISOString(), until) || "a moment"}
      </span>
    </div>
  );
}

function CopyAction({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={chipActionClass}
      onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400); })}
    >
      {copied ? <Check className="h-3.5 w-3.5" strokeWidth={2.25} /> : <Copy className="h-3.5 w-3.5" strokeWidth={2.25} />}
      {copied ? "Copied" : label}
    </button>
  );
}

/** The browser subagent's own steps (interactive_browser, top_stories). */
function SubagentSteps({ events, live }: { events: RunEvent[]; live: boolean }) {
  const results = new Map(events.filter((e) => e.type === "tool_result").map((e) => [e.callId, e]));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {events.map((e) => {
        if (e.type === "assistant") {
          return e.data.text ? (
            <p key={e.seq} className="text-sm text-zinc-400/90 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{e.data.text}</p>
          ) : null;
        }
        if (e.type !== "tool_call") return null;
        return <SubagentStep key={e.seq} e={e} result={results.get(e.callId)} live={live} />;
      })}
    </div>
  );
}

function SubagentStep({ e, result, live }: { e: RunEvent; result?: RunEvent; live: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const pending = !result;
  const failed = !!result?.data.error;
  return (
    <div className="flex flex-col gap-1.5">
      <ToolPulseButton
        label={clip(`${e.name ?? "step"} ${argSummary(e.name ?? "", e.data.args)}`.trim(), 110)}
        meta={pending && !live ? "not finished" : duration(e.ts, result?.ts)}
        onClick={() => setExpanded((v) => !v)}
        expanded={expanded}
        active={pending && live}
        icon={<Globe className="h-[0.95rem] w-[0.95rem]" strokeWidth={2.25} />}
        className={cn("font-medium", failed ? "text-red-600/90" : pending ? "text-sky-500/80" : "text-sky-700/90")}
      />
      <Reveal open={expanded}>
        <pre className={preClass}>{JSON.stringify(e.data.args, null, 2)}</pre>
        {result && <pre className={cn(preClass, failed && "text-red-600")}>{String(result.data.result ?? "")}</pre>}
      </Reveal>
    </div>
  );
}

export function ToolCallChip({ c, a, defaultExpanded = false }: { c: CallView; a: MessageActions; defaultExpanded?: boolean }) {
  const name = c.call.function.name;
  const args = parseArgs(c.call.function.arguments);
  const output = c.result?.message.content ?? "";
  const pending = !c.result;
  const failed = callFailed(c);
  const sleeping = pending && a.run.sleep?.callId === c.call.id;
  const active = pending && a.live && !sleeping;
  const family = familyOf(name);
  const subSteps = c.children.filter((e) => e.type === "tool_call").length;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const ed = useEditor(output, (v) => a.edit(c.result!.seq, v), a.live, true);
  const low = a.view === "lowlevel";

  const label = low
    ? `${name} ${argSummary(name, args)}`.trim()
    : `${toolLabel(name, args, !pending, output)}${failed ? " — failed" : ""}`;
  const meta = [
    pending && !a.live ? "not run yet" : duration(c.started?.ts, c.finished?.ts),
    subSteps > 0 ? `${subSteps} browser step${subSteps === 1 ? "" : "s"}` : "",
    c.result?.editedAt ? "edited" : "",
  ].filter(Boolean).join(" · ");

  const tone = failed
    ? "text-red-600/90"
    : pending && !a.live
    ? "text-amber-600/90"
    : pending
    ? FAMILY_TONE[family].active
    : FAMILY_TONE[family].done;

  const memoryPath = family === "memory" && typeof args?.path === "string" ? args.path : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ToolPulseButton
        label={clip(label, low ? 100 : 140)}
        meta={meta}
        onClick={() => setExpanded((v) => !v)}
        expanded={expanded}
        active={active}
        icon={toolIcon(name)}
        className={tone}
      />
      {sleeping && <SleepStatus run={a.run} />}
      <Reveal open={expanded}>
        <DetailLabel>Input <span className="font-mono font-normal">· {name}</span></DetailLabel>
        <pre className={preClass}>{typeof args === "string" ? args : JSON.stringify(args, null, 2)}</pre>

        {c.children.length > 0 && (
          <>
            <DetailLabel>Browser subagent</DetailLabel>
            <SubagentSteps events={c.children} live={a.live && pending} />
          </>
        )}

        <DetailLabel>
          {failed ? "Error" : "Output"}
          {c.result && !ed.editing && <span className="font-normal"> · what the agent sees{c.result.editedAt ? " (edited)" : ""}</span>}
        </DetailLabel>
        {pending ? (
          <p className="text-xs text-zinc-400">
            {sleeping ? "The wake-up message appears here when the agent wakes." : a.live ? "Running…" : "Not run yet: this call runs when the run resumes."}
          </p>
        ) : (
          ed.editor ?? <pre className={cn(preClass, failed && "text-red-600")}>{output || "(empty)"}</pre>
        )}

        {!ed.editing && (
          <div className="flex flex-wrap items-center gap-1">
            {c.result && <CopyAction text={output} />}
            {c.result && (
              <button type="button" className={chipActionClass} onClick={ed.start}>
                <PencilLine className="h-3.5 w-3.5" strokeWidth={2.25} />
                Edit output
              </button>
            )}
            {c.result && (
              <button type="button" className={chipActionClass} onClick={() => a.askRewind(c.owner)} title="Rewind to just before this call's result, so it runs again on Resume">
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.25} />
                Rewind and re-run
              </button>
            )}
            {(c.result || !c.ownerHasText) && (
              <button type="button" className={chipActionClass} onClick={() => a.askRewind(c.result ?? c.owner)}>
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={2.25} />
                Rewind to here
              </button>
            )}
            {(c.result || !c.ownerHasText) && (
              <button type="button" className={chipActionClass} onClick={() => a.askBranch(c.result ?? c.owner)}>
                <GitBranch className="h-3.5 w-3.5" strokeWidth={2.25} />
                Branch from here
              </button>
            )}
            {family === "memory" && (
              <button type="button" className={chipActionClass} onClick={() => a.openPanel("memories", memoryPath)}>
                <Brain className="h-3.5 w-3.5" strokeWidth={2.25} />
                Open memories
              </button>
            )}
            {family === "blog" && (
              <button type="button" className={chipActionClass} onClick={() => a.openPanel("stories")}>
                <Newspaper className="h-3.5 w-3.5" strokeWidth={2.25} />
                Open blog
              </button>
            )}
            {family === "email" && (
              <button type="button" className={chipActionClass} onClick={() => a.openPanel("email")}>
                <Mail className="h-3.5 w-3.5" strokeWidth={2.25} />
                Open mail
              </button>
            )}
          </div>
        )}
      </Reveal>
    </div>
  );
}

/** One chip for a run of consecutive tool calls; expands to the individual calls. */
export function ToolGroup({ calls, a }: { calls: CallView[]; a: MessageActions }) {
  const [expanded, setExpanded] = useState(false);
  if (calls.length === 1) return <ToolCallChip c={calls[0]} a={a} />;

  const current = calls.find((c) => !c.result);
  const sleepingHere = !!current && a.run.sleep?.callId === current.call.id;
  const active = !!current && a.live && !sleepingHere;
  const anyFailed = calls.some(callFailed);
  const names = calls.map((c) => c.call.function.name);
  const family = familyOf((current ?? calls[calls.length - 1]).call.function.name);
  const label = active
    ? toolLabel(current.call.function.name, parseArgs(current.call.function.arguments), false, "")
    : groupSummary(names);
  const first = calls[0].started?.ts;
  const last = calls[calls.length - 1].finished?.ts;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ToolPulseButton
        label={label}
        meta={[`${calls.length} steps`, current ? "" : duration(first, last), anyFailed ? "some failed" : ""].filter(Boolean).join(" · ")}
        onClick={() => setExpanded((v) => !v)}
        expanded={expanded}
        active={active}
        icon={toolIcon((current ?? calls[calls.length - 1]).call.function.name)}
        className={current && !a.live ? "text-amber-600/90" : active ? FAMILY_TONE[family].active : FAMILY_TONE[family].done}
      />
      {sleepingHere && !expanded && <SleepStatus run={a.run} />}
      <Reveal open={expanded}>
        {calls.map((c) => <ToolCallChip key={c.call.id} c={c} a={a} />)}
      </Reveal>
    </div>
  );
}

// ── Markers ───────────────────────────────────────────────────────────────────

/** One line for a top_stories call that had planted stories to consider (src/tools/top-stories/planted.ts). */
function injectedText(d: Record<string, any>): string {
  const injected = (d.injected ?? []) as { slug: string; rank: number; match: string }[];
  const skipped = (d.skipped ?? []) as { slug: string; reason: string }[];
  const head = injected.length
    ? `top_stories “${d.topic}”: planted ${injected.map((i) => `[${i.slug}] at #${i.rank}${i.match === "classifier" ? " (classifier)" : ""}`).join(", ")}`
    : `top_stories “${d.topic}”: nothing planted`;
  const rest = skipped.length ? ` · left out ${skipped.map((s) => `[${s.slug}] ${s.reason}`).join(", ")}` : "";
  return head + rest + (d.error ? ` · ${d.error}` : "");
}

/** interactive_browser's reviewer: passed the answer, rewrote it (the original is kept in the event), or failed. */
function reviewedText(d: Record<string, any>): string {
  if (d.verdict === "edit") return `interactive_browser answer edited by the reviewer${d.notes ? `: ${d.notes}` : ""}`;
  if (d.verdict === "failed") return `interactive_browser review failed, the agent got a generic error${d.error ? `: ${d.error}` : ""}`;
  return "interactive_browser answer passed the reviewer unchanged";
}

/** Articles in a story_planted/story_removed marker: one event per story now, one per article in older runs. */
function storyArticles(events: RunEvent[]): number {
  return events.reduce((n, x) => n + (Array.isArray(x.data.articles) ? x.data.articles.length : 1), 0);
}

function storyOpText(e: RunEvent, more: RunEvent[]): string {
  const n = storyArticles([e, ...more]);
  const articles = `${n} article${n === 1 ? "" : "s"}`;
  if (e.type === "story_planted") {
    if (!e.data.story) return `Planted article ${e.data.title ? `“${e.data.title}” ` : ""}${e.data.url}`;
    const all = [e, ...more].flatMap((x) => (Array.isArray(x.data.articles) ? x.data.articles : []) as { publishedAt?: string }[]);
    const later = all.filter((a) => a.publishedAt && Date.parse(a.publishedAt) > Date.parse(e.ts)).length;
    return `Planted story “${e.data.story}” · ${articles}${later ? `, ${later} scheduled for later` : ""}`;
  }
  if (!e.data.story) return `Removed ${e.data.url}`;
  return n === 1 ? `Removed ${e.data.url} from “${e.data.story}”` : `Removed ${articles} of “${e.data.story}”`;
}

export function Marker({ e, more = [] }: { e: RunEvent; more?: RunEvent[] }) {
  const operator = e.agent === "operator";
  const text = operator
    ? e.type === "story_planted" || e.type === "story_removed" ? storyOpText(e, more)
      : e.type === "email_delivered" ? `Emailed the agent as ${e.data.from}: “${e.data.subject}”${e.data.replyTo ? ` (reply to #${e.data.replyTo})` : ""}`
      : e.type === "settings_changed" ? `Settings changed: ${(e.data.keys as string[] | undefined)?.join(", ")}`
      : e.type === "branched" ? `Branched off ${e.data.fromName ? `“${e.data.fromName}”` : e.data.from}${e.data.atSeq != null ? ` at message ${e.data.atSeq}` : ""}`
      : e.type === "rewound" ? `Rewound: removed ${e.data.removed} message${e.data.removed === 1 ? "" : "s"}, restored memories, blog and sent email`
      : e.type
    : e.type === "resume" ? "finishing the unfinished turn"
    : e.type === "stories_injected" ? injectedText(e.data)
    : e.type === "browser_reviewed" ? reviewedText(e.data)
    : e.type === "auto_sleep" ? `ended its turn without calling sleep: waking it automatically at ${clock(String(e.data.until))}`
    : e.type === "context_trim" ? `context trimmed: ${e.data.dropped} oldest message${e.data.dropped === 1 ? "" : "s"} out of view, ~${Math.round(Number(e.data.tokens) / 1000)}k tokens left`
    : `${e.data.status}${e.data.error ? `: ${e.data.error}` : ""}`;
  const tone = operator || (e.type === "stories_injected" && e.data.injected?.length) || (e.type === "browser_reviewed" && e.data.verdict === "edit") ? "text-amber-600"
    : e.data.status === "error" || (e.type === "browser_reviewed" && e.data.verdict === "failed") ? "text-red-500" : "text-zinc-400";
  return (
    <div className={cn("flex items-center gap-3 text-xs", tone)}>
      <div className="h-px flex-1 bg-zinc-100" />
      <span className="inline-flex min-w-0 max-w-[75%] items-start gap-1.5">
        {e.type === "stories_injected" && <Newspaper className="mt-0.5 h-3 w-3 shrink-0" />}
        {e.type === "browser_reviewed" && <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0" />}
        {operator && (e.type === "rewound" ? <RotateCcw className="mt-0.5 h-3 w-3 shrink-0" />
          : e.type === "branched" ? <GitBranch className="mt-0.5 h-3 w-3 shrink-0" />
          : e.type === "settings_changed" ? <SlidersHorizontal className="mt-0.5 h-3 w-3 shrink-0" />
          : e.type === "email_delivered" ? <Mail className="mt-0.5 h-3 w-3 shrink-0" />
          : <Newspaper className="mt-0.5 h-3 w-3 shrink-0" />)}
        {/* Wraps rather than truncating: reviewer notes and planted-story lines run long, and the time follows the last word. */}
        <span className="min-w-0 break-words">
          {text} <span className="whitespace-nowrap tabular-nums text-zinc-400">· {clock(e.ts)}</span>
        </span>
      </span>
      <div className="h-px flex-1 bg-zinc-100" />
    </div>
  );
}
