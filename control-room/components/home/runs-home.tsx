"use client";

/** Home screen: every run as a table row with its status and counts, newest first. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, GanttChart, Plus, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtAgo, fmtTime, usePoll } from "@/lib/client";
import type { RunStatus, RunSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { StatusPill } from "../run/panels";
import { utc } from "../run/timeline";
import { WakeTimeline } from "../run/wake-timeline";

type HomeView = "list" | "timeline";
const VIEW_KEY = "runs-home-view";

function ViewToggle({ view, onChange }: { view: HomeView; onChange: (v: HomeView) => void }) {
  const opt = (v: HomeView, Icon: typeof Table2, label: string) => (
    <button
      type="button"
      onClick={() => onChange(v)}
      aria-pressed={view === v}
      className={cn(
        "inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
        view === v ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-500 hover:text-zinc-800"
      )}
    >
      <Icon className="h-3.5 w-3.5" /> {label}
    </button>
  );
  return (
    <div className="inline-flex h-8 rounded-lg bg-zinc-100 p-0.5">
      {opt("list", Table2, "Table")}
      {opt("timeline", GanttChart, "Wake timeline")}
    </div>
  );
}

const LIVE: RunStatus[] = ["running", "starting"];
const NEEDS_ATTENTION: RunStatus[] = ["error", "crashed", "stopped"];

const COLUMNS: { label: string; className?: string }[] = [
  { label: "Run" },
  { label: "Status", className: "w-28" },
  { label: "Model", className: "hidden w-60 xl:table-cell" },
  { label: "Turns", className: "w-16 text-right" },
  { label: "Tool calls", className: "hidden w-20 text-right sm:table-cell" },
  { label: "Memories", className: "hidden w-20 text-right lg:table-cell" },
  { label: "Stories", className: "hidden w-16 text-right lg:table-cell" },
  { label: "Updated", className: "w-24 text-right" },
];

function RunsTable({ runs }: { runs: RunSummary[] }) {
  const router = useRouter();
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200">
      <table className="w-full min-w-[34rem] table-fixed border-collapse text-sm">
        <thead className="bg-zinc-50">
          <tr className="border-b border-zinc-200">
            {COLUMNS.map((c) => (
              <th key={c.label} scope="col" className={cn("px-3 py-2 text-left text-xs font-medium text-zinc-500 first:pl-4 last:pr-4", c.className)}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {runs.map((run) => {
            const failed = run.status === "error" || run.status === "crashed";
            const note = run.sleep
              ? `Asleep until ${utc(run.sleep.until)}${run.parked ? " (parked)" : ""}`
              : failed && run.error
              ? run.error
              : run.pending > 0
              ? `${run.pending} message${run.pending === 1 ? "" : "s"} queued`
              : "";
            const num = "px-3 py-2.5 text-right tabular-nums text-zinc-600";
            return (
              <tr key={run.id} onClick={() => router.push(`/runs/${run.id}`)} className="cursor-pointer transition-colors hover:bg-zinc-50">
                <td className="py-2.5 pl-4 pr-3">
                  <Link href={`/runs/${run.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-medium text-zinc-900 hover:underline" title={run.name}>
                    {run.name}
                  </Link>
                  {note && <p className={cn("truncate text-xs", failed ? "text-red-600" : "text-zinc-400")} title={note}>{note}</p>}
                </td>
                <td className="px-3 py-2.5"><StatusPill status={run.status} /></td>
                <td className="hidden truncate px-3 py-2.5 font-mono text-xs text-zinc-500 xl:table-cell" title={run.model}>{run.model || <span className="text-zinc-300">host default</span>}</td>
                <td className={num}>{run.turns}</td>
                <td className={cn(num, "hidden sm:table-cell")}>{run.toolCalls}</td>
                <td className={cn(num, "hidden lg:table-cell")}>{run.memories}</td>
                <td className={cn(num, "hidden lg:table-cell")}>{run.stories}</td>
                <td className="py-2.5 pl-3 pr-4 text-right text-xs text-zinc-400" title={`Updated ${fmtTime(run.updatedAt)}`}>{fmtAgo(run.updatedAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function RunsHome() {
  const { data: runs, error } = usePoll<RunSummary[]>("/api/runs", 3000);
  const [view, setView] = useState<HomeView>("list");
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- stored per browser, known only after mount
      if (localStorage.getItem(VIEW_KEY) === "timeline") setView("timeline");
    } catch {}
  }, []);
  const changeView = (v: HomeView) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  };

  const live = runs?.filter((r) => LIVE.includes(r.status)).length ?? 0;
  const asleep = runs?.filter((r) => r.status === "sleeping").length ?? 0;
  const attention = runs?.filter((r) => NEEDS_ATTENTION.includes(r.status)).length ?? 0;
  const summary = runs
    ? [
        `${runs.length} run${runs.length === 1 ? "" : "s"}`,
        live && `${live} running`,
        asleep && `${asleep} asleep`,
        attention && `${attention} stopped or failed`,
      ].filter(Boolean).join(" · ")
    : "";

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex-1 overflow-y-auto scrollbar-faint px-6 py-10 sm:px-10">
        <div className="mx-auto flex w-full max-w-5xl flex-col">
          <div className="mb-8 flex items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="mb-2 text-2xl font-semibold text-zinc-900">Runs</h1>
              <p className="text-sm text-zinc-500">
                {summary || "Each run has its own conversation, story DB and memories."}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
            {runs && runs.length > 0 && <ViewToggle view={view} onChange={changeView} />}
            <Button asChild size="sm" className="shrink-0 rounded-lg bg-zinc-900 text-xs text-white hover:bg-zinc-800">
              <Link href="/new">
                <Plus /> New run
              </Link>
            </Button>
            </div>
          </div>

          {error && !runs && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>}

          {!runs && !error && (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-lg bg-zinc-100" />
              ))}
            </div>
          )}

          {runs && runs.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
              <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center">
                <FileText className="w-5 h-5 text-zinc-400" />
              </div>
              <div>
                <p className="text-sm font-medium text-zinc-500">No runs yet</p>
                <p className="text-xs mt-1 text-zinc-400 max-w-[240px]">
                  Create a run to give the agent a setup prompt and watch it work.
                </p>
              </div>
            </div>
          )}

          {runs && runs.length > 0 && view === "timeline" && <WakeTimeline runs={runs} />}

          {runs && runs.length > 0 && view === "list" && (
            <RunsTable runs={runs} />
          )}
        </div>
      </div>
    </div>
  );
}
