"use client";

/**
 * The run panel's "Settings" section: the run's own overrides of its host's agent .env (API keys, base URL,
 * models, Steel). They are hot: the runner re-reads them before every model and tool call, so they can be swapped
 * while the run works or is parked. Folded until opened, because loading them starts a parked host.
 */
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { GhostButton } from "@/components/ui/ghost-button";
import { api } from "@/lib/client";
import type { RunDetail, RunSettingsView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { BOOL_TRUE, RUN_SECTIONS } from "@/lib/env-settings";
import { EnvFieldInput } from "../home/env-field";

type Vars = Record<string, string>;

const same = (a: Vars, b: Vars) => {
  const clean = (v: Vars) => JSON.stringify(Object.entries(v).filter(([, x]) => x.trim()).sort(([x], [y]) => x.localeCompare(y)));
  return clean(a) === clean(b);
};

export function RunSettingsSection({ run }: { run: RunDetail }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<RunSettingsView>();
  const [draft, setDraft] = useState<Vars>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || view) return;
    let cancelled = false;
    api<RunSettingsView>(`/api/runs/${run.id}/settings`).then(
      (v) => {
        if (cancelled) return;
        setView(v);
        setDraft(v.overrides);
      },
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [open, view, run.id]);

  const dirty = !!view && !same(draft, view.overrides);
  const count = view ? Object.keys(view.overrides).length : 0;

  const save = async () => {
    setBusy(true);
    try {
      const v = await api<RunSettingsView>(`/api/runs/${run.id}/settings`, { method: "PUT", json: draft });
      setView(v);
      setDraft(v.overrides);
      const when = run.status === "running" ? "Used from the agent's next step."
        : run.status === "sleeping" ? "Used when it wakes."
        : run.status === "error" || run.status === "crashed" || run.status === "stopped" ? "Resume the run to use them."
        : "Used when it next runs.";
      toast.success(`Settings saved. ${when}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <button type="button" onClick={() => {
        setError(undefined);
        setOpen((o) => !o);
      }} className="group flex w-full items-start gap-2 text-left">
        <ChevronRight className={cn("mt-0.5 h-4 w-4 shrink-0 text-zinc-400 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="text-sm font-semibold text-zinc-900 group-hover:text-zinc-700">Settings</span>
          {count > 0 && <span className="ml-2 text-xs text-zinc-400">{count} overridden</span>}
          <span className="mt-0.5 block text-xs text-zinc-500">
            This run&apos;s own provider URL, API keys and models. Swappable any time: the agent picks them up on its next
            model or tool call. Blank = {run.host ?? "the host"}&apos;s .env.
          </span>
        </span>
      </button>

      {open && (
        <div className="space-y-6 pl-6">
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 [overflow-wrap:anywhere]">{error}</p>}
          {!view && !error && <p className="text-xs text-zinc-400">Loading…</p>}
          {view && (
            <>
              {RUN_SECTIONS.map((s) => (
                <div key={s.title} className="space-y-4">
                  <p className="text-xs font-semibold text-zinc-700">{s.title}</p>
                  {s.fields.map((f) => {
                    const inherited = view.inherited[f.key];
                    const value = draft[f.key] ?? "";
                    const onChange = (v: string) => setDraft((d) => ({ ...d, [f.key]: v }));
                    if (f.kind === "bool") {
                      return (
                        <BoolSetting key={f.key} label={f.label} envKey={f.key} value={value} inherited={inherited} onChange={onChange} />
                      );
                    }
                    const placeholder = inherited ? `${inherited} (host)` : f.placeholder;
                    return (
                      <EnvFieldInput key={f.key} field={{ ...f, placeholder, hint: undefined }} value={value} missing={false} onChange={onChange} />
                    );
                  })}
                </div>
              ))}
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => void save()} disabled={busy || !dirty} className="bg-zinc-900 text-white hover:bg-zinc-800">
                  Save
                </Button>
                {dirty && <GhostButton onClick={() => setDraft(view.overrides)}>Discard</GhostButton>}
                {!dirty && count > 0 && (
                  <GhostButton onClick={() => setDraft({})}>Clear all</GhostButton>
                )}
              </div>
              <p className="text-[11px] text-zinc-400">
                Kept in the run&apos;s folder on its host only. A call already in progress, like a
                running browser subagent, finishes with the old values.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** On / off / inherit, since a checkbox can't say "whatever the host has". */
function BoolSetting({ label, envKey, value, inherited, onChange }: {
  label: string;
  envKey: string;
  value: string;
  inherited?: string;
  onChange: (v: string) => void;
}) {
  const current = !value.trim() ? "" : BOOL_TRUE.test(value) ? "1" : "0";
  return (
    <div>
      <label className="mb-2 block text-sm font-medium text-zinc-500" htmlFor={`run-${envKey}`}>{label}</label>
      <select id={`run-${envKey}`} value={current} onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 focus:border-zinc-500 focus:outline-none">
        <option value="">Host&apos;s ({inherited && BOOL_TRUE.test(inherited) ? "on" : "off"})</option>
        <option value="1">On</option>
        <option value="0">Off</option>
      </select>
      <span className="mt-1 flex justify-end text-[11px]"><code className="font-mono text-zinc-300">{envKey}</code></span>
    </div>
  );
}
