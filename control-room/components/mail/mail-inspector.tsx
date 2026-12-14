"use client";

/**
 * Every email conversation of every run in one place: a list on the left (filter by run, by what needs a reply,
 * or by text) and the conversation on the right. Read-only; to answer, open the conversation in its run's Mail tab.
 */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ExternalLink, Mail, Search } from "lucide-react";
import { GhostButton } from "@/components/ui/ghost-button";
import { fmtAgo, fmtTime, usePoll } from "@/lib/client";
import type { RunMailbox } from "@/lib/runs";
import { cn } from "@/lib/utils";
import { threadsOf, type Thread } from "../../../src/world/email/threads";
import { MessageCard, nameOf, snippet, Status } from "./email-panel";
import { fieldClass, HEADER } from "../run/panels";

interface Row {
  key: string;
  run: RunMailbox["run"];
  address: string;
  t: Thread;
}

type Filter = "all" | "reply" | "unread";

export function MailInspector() {
  const router = useRouter();
  const { data, error } = usePoll<{ runs: RunMailbox[] }>("/api/emails", 10_000);
  const [runFilter, setRunFilter] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [openKey, setOpenKey] = useState<string>();

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const m of data?.runs ?? []) {
      if (!m.view) continue;
      for (const t of threadsOf(m.view)) out.push({ key: `${m.run.id}:${t.key}`, run: m.run, address: m.view.address, t });
    }
    return out.sort((a, b) => b.t.last.at.localeCompare(a.t.last.at));
  }, [data]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) =>
      (!runFilter || r.run.id === runFilter)
      && (filter === "all" || (filter === "reply" ? r.t.needsReply : r.t.unreadByAgent > 0))
      && (!q || [r.t.subject, r.t.correspondent, r.run.name, ...r.t.messages.flatMap((m) => [m.from, m.to, m.body])].some((s) => s?.toLowerCase().includes(q))),
    );
  }, [rows, runFilter, filter, query]);

  const open = rows.find((r) => r.key === openKey);
  const failed = (data?.runs ?? []).filter((m) => m.error);
  const runsWithMail = (data?.runs ?? []).filter((m) => m.view);
  const counts = { all: rows.length, reply: rows.filter((r) => r.t.needsReply).length, unread: rows.filter((r) => r.t.unreadByAgent > 0).length };

  const openInRun = (runId: string) => {
    try {
      localStorage.setItem("leap.runPanel", "email");
    } catch {}
    router.push(`/runs/${runId}`);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className={cn(HEADER, "gap-3 px-5")}>
        <h1 className="text-sm font-semibold text-zinc-800">Mail</h1>
        <span className="text-xs text-zinc-400">
          {data ? `${rows.length} conversation${rows.length === 1 ? "" : "s"} across ${runsWithMail.length} run${runsWithMail.length === 1 ? "" : "s"}` : "Loading…"}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-md bg-zinc-50 p-0.5">
            {(["all", "reply", "unread"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={cn("rounded px-2 py-1 text-xs transition-colors", filter === f ? "bg-white text-zinc-800 shadow-sm" : "text-zinc-500 hover:text-zinc-700")}
              >
                {f === "all" ? "All" : f === "reply" ? "Needs reply" : "Unread by agent"}
                <span className="ml-1 tabular-nums opacity-60">{counts[f]}</span>
              </button>
            ))}
          </div>
          <select className={cn(fieldClass, "h-8 w-56 py-0 text-xs")} value={runFilter} onChange={(e) => setRunFilter(e.target.value)} aria-label="Run">
            <option value="">All runs</option>
            {runsWithMail.map((m) => <option key={m.run.id} value={m.run.id}>{m.run.name}</option>)}
          </select>
          <label className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input className={cn(fieldClass, "h-8 w-56 py-0 pl-8 text-xs")} placeholder="Search mail" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      </div>

      {error && <p className="px-5 py-2 text-xs text-red-500">{error}</p>}
      {failed.length > 0 && (
        <p className="px-5 py-2 text-xs text-amber-700" title={failed.map((m) => `${m.run.name}: ${m.error}`).join("\n")}>
          Couldn&apos;t read the mail of {failed.length} run{failed.length === 1 ? "" : "s"}: {failed.map((m) => m.run.name).join(", ")}
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <ul className={cn(open && "hidden md:block", "w-full min-w-0 overflow-y-auto scrollbar-faint border-r border-zinc-100 md:w-[42%] md:max-w-[34rem] divide-y divide-zinc-100")}>
          {data && !shown.length && (
            <li className="flex flex-col items-center gap-3 py-16 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-100"><Mail className="h-5 w-5 text-zinc-400" /></div>
              <p className="max-w-[260px] text-xs text-zinc-400">{rows.length ? "No conversation matches." : "No run has any mail yet."}</p>
            </li>
          )}
          {shown.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                onClick={() => setOpenKey(r.key)}
                className={cn("block w-full space-y-1 px-4 py-3 text-left transition-colors", openKey === r.key ? "bg-zinc-100" : "hover:bg-zinc-50")}
              >
                <div className="flex items-center gap-2">
                  <span className={cn("min-w-0 flex-1 truncate text-[13px]", r.t.needsReply ? "font-semibold text-zinc-900" : "text-zinc-800")}>
                    {nameOf(r.t.correspondent)}
                    {r.t.messages.length > 1 && <span className="ml-1.5 font-normal text-zinc-400">{r.t.messages.length}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-zinc-400" title={fmtTime(r.t.last.at)}>{fmtAgo(r.t.last.at)}</span>
                </div>
                <p className={cn("truncate text-[13px]", r.t.needsReply ? "font-medium text-zinc-900" : "text-zinc-700")}>{r.t.subject}</p>
                <p className="truncate text-xs text-zinc-500">
                  <span className="text-zinc-400">{r.t.last.kind === "sent" ? "Agent: " : `${nameOf(r.t.last.from)}: `}</span>
                  {snippet(r.t.last.body)}
                </p>
                <div className="flex items-center gap-2 pt-0.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-400">{r.run.name}</span>
                  <Status t={r.t} />
                </div>
              </button>
            </li>
          ))}
        </ul>

        <div className={cn(open ? "block" : "hidden md:block", "min-w-0 flex-1 overflow-y-auto scrollbar-faint px-4 py-6 select-text md:px-6")}>
          {!open ? (
            <p className="pt-16 text-center text-xs text-zinc-400">Pick a conversation</p>
          ) : (
            <div className="mx-auto max-w-3xl space-y-4">
              <GhostButton className="-ml-2 h-7 text-xs text-zinc-500 md:hidden" onClick={() => setOpenKey(undefined)}>
                <ArrowLeft className="h-3.5 w-3.5" /> All mail
              </GhostButton>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-base font-semibold text-zinc-900 [overflow-wrap:anywhere]">{open.t.subject}</p>
                  <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">
                    {open.run.name} · agent ({open.address}) and {open.t.correspondent} · {open.t.messages.length} email{open.t.messages.length === 1 ? "" : "s"}
                  </p>
                </div>
                <GhostButton className="h-7 shrink-0 text-xs" onClick={() => openInRun(open.run.id)}>
                  <ExternalLink className="h-3.5 w-3.5" /> Open in run
                </GhostButton>
              </div>
              <div className="space-y-3">
                {open.t.messages.map((m, i) => <MessageCard key={`${m.kind}:${m.id ?? i}`} m={m} address={open.address} />)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
