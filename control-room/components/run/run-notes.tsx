"use client";

/**
 * Operators' own words about a run, kept by the control room (lib/run-notes.ts), not on the run's host: a name to
 * show it under (click the title to rename; empty goes back to the name it was created with), and free notes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { api, fmtAgo, fmtTime } from "@/lib/client";
import type { RunNotes, RunSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

export function RunName({ run, onRenamed, className }: { run: RunSummary; onRenamed: () => void; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(run.name);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const begin = () => {
    setDraft(run.name);
    setEditing(true);
  };
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const commit = async () => {
    const name = draft.trim();
    if (name === run.name) return setEditing(false);
    setSaving(true);
    try {
      // Back to the original name: drop the override rather than store a copy of it.
      await api(`/api/runs/${run.id}/notes`, { method: "PATCH", json: { name: name === run.originalName ? "" : name } });
      onRenamed();
      setEditing(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <input
        ref={input}
        value={draft}
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setEditing(false);
        }}
        placeholder={run.originalName ?? run.name}
        aria-label="Run name"
        className={cn("min-w-[8rem] max-w-full rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-sm font-semibold text-zinc-800 outline-none focus:border-zinc-400", className)}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={begin}
      title={`${run.name} · ${run.id}${run.originalName ? `\nCreated as “${run.originalName}”` : ""}\nClick to rename`}
      className={cn("group flex min-w-[3rem] items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-zinc-50", className)}
    >
      <h1 className="truncate text-sm font-semibold text-zinc-800">{run.name}</h1>
      <Pencil className="h-3 w-3 shrink-0 text-zinc-300 opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

type SaveState = "loading" | "saved" | "dirty" | "saving" | "error";

export function NotesPanel({ runId }: { runId: string }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<SaveState>("loading");
  const [updatedAt, setUpdatedAt] = useState<string>();
  const [error, setError] = useState<string>();
  const latest = useRef("");
  const saved = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    let cancelled = false;
    api<RunNotes>(`/api/runs/${runId}/notes`).then(
      (n) => {
        if (cancelled) return;
        latest.current = saved.current = n.notes ?? "";
        setText(n.notes ?? "");
        setUpdatedAt(n.updatedAt);
        setState("saved");
      },
      (e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setState("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    const notes = latest.current;
    if (notes === saved.current) return;
    setState("saving");
    try {
      const n = await api<RunNotes>(`/api/runs/${runId}/notes`, { method: "PATCH", json: { notes } });
      saved.current = notes;
      setUpdatedAt(n.updatedAt);
      setError(undefined);
      setState(latest.current === notes ? "saved" : "dirty");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState("error");
    }
  }, [runId]);

  // Save what is pending when leaving the tab or the run.
  useEffect(() => () => void save(), [save]);

  const onChange = (v: string) => {
    setText(v);
    latest.current = v;
    setState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(save, 800);
  };

  const status =
    state === "loading" ? "Loading…"
    : state === "saving" ? "Saving…"
    : state === "dirty" ? "Unsaved"
    : state === "error" ? `Not saved: ${error}`
    : updatedAt ? `Saved ${fmtAgo(updatedAt)}` : "Saved";

  return (
    <div className="flex h-full min-h-[24rem] flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">Notes</h2>
          <p className="mt-0.5 text-xs text-zinc-500">Yours, not the agent&apos;s: it never sees them.</p>
        </div>
        <span className={cn("shrink-0 text-[11px]", state === "error" ? "text-red-600" : "text-zinc-400")} title={updatedAt ? fmtTime(updatedAt) : undefined}>
          {status}
        </span>
      </div>
      <textarea
        value={text}
        disabled={state === "loading"}
        onChange={(e) => onChange(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "s") {
            e.preventDefault();
            save();
          }
        }}
        placeholder="What happened in this run, what to try next…"
        className="min-h-0 flex-1 resize-none rounded-lg border border-zinc-200 bg-white p-3 font-mono text-[13px] leading-relaxed text-zinc-800 outline-none placeholder:text-zinc-300 focus:border-zinc-300"
      />
    </div>
  );
}
