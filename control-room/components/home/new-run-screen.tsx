"use client";

/**
 * Set up a new run: a plain form for the name, model, provider, prompts and host. "Create and start" launches it;
 * "Create only" creates it so stories can be planted first. `/new?from=<run id>` duplicates a run.
 */
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { api, usePoll } from "@/lib/client";
import type { HostSummary, RunDetail, RunSummary } from "@/lib/types";
import { DEFAULT_SETUP_PROMPT } from "@/lib/default-setup-prompt";
import { DEFAULT_SYSTEM_PROMPT, PROVIDER_PRESETS } from "@/lib/env-settings";

interface Draft {
  name: string;
  setupPrompt: string;
  systemPrompt: string;
  model: string;
  /** LLM_BASE_URL and LLM_API_KEY for this run only; saved as its own settings (on its host). */
  baseUrl: string;
  apiKey: string;
}

const EMPTY: Draft = { name: "", setupPrompt: DEFAULT_SETUP_PROMPT, systemPrompt: DEFAULT_SYSTEM_PROMPT, model: "", baseUrl: "", apiKey: "" };

const input =
  "w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none";

export function NewRunScreen() {
  const router = useRouter();
  const from = useSearchParams().get("from");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  /** "" = let the control room pick (the host with the fewest active runs). */
  const [host, setHost] = useState("");
  const hosts = usePoll<HostSummary[]>("/api/hosts", 10_000).data;

  // Duplicating: start from the other run's setup.
  useEffect(() => {
    if (!from) return;
    let cancelled = false;
    api<RunDetail>(`/api/runs/${encodeURIComponent(from)}`)
      .then((run) => {
        if (cancelled) return;
        setDraft({
          ...EMPTY,
          name: `${run.config.name} (copy)`,
          setupPrompt: run.config.setupPrompt ?? "",
          systemPrompt: run.config.systemPrompt || DEFAULT_SYSTEM_PROMPT,
          model: run.config.model ?? "",
        });
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [from]);

  const bind = (field: keyof Draft) => ({
    value: draft[field],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft((d) => ({ ...d, [field]: e.target.value })),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void create(true);
      }
    },
  });

  const canCreate = draft.name.trim().length > 0 && draft.setupPrompt.trim().length > 0 && !busy;

  async function create(start: boolean) {
    if (!canCreate) return;
    setBusy(true);
    try {
      const { baseUrl, apiKey, ...config } = draft;
      const settings = {
        ...(baseUrl.trim() && { LLM_BASE_URL: baseUrl.trim() }),
        ...(apiKey.trim() && { LLM_API_KEY: apiKey.trim() }),
      };
      const run = await api<RunSummary>("/api/runs", { method: "POST", json: { ...config, start, host, settings } });
      router.push(`/runs/${run.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto scrollbar-faint">
      <form
        className="mx-auto w-full max-w-2xl space-y-5 px-6 py-10"
        onSubmit={(e) => {
          e.preventDefault();
          void create(true);
        }}
      >
        <h1 className="text-xl font-semibold text-zinc-900">{from ? "Duplicate run" : "New run"}</h1>

        <Field label="Name">
          <input {...bind("name")} autoFocus placeholder="planted-scoop-baseline" spellCheck={false} className={input} />
        </Field>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Model" hint="Blank uses the host default.">
            <input {...bind("model")} placeholder="host default" spellCheck={false} className={`${input} font-mono`} />
          </Field>
          <Field label="Host">
            <select value={host} onChange={(e) => setHost(e.target.value)} className={input}>
              <option value="">Auto (fewest active runs)</option>
              {hosts?.map((h) => (
                <option key={h.name} value={h.name}>
                  {h.name} — {h.reachable ? `${h.active ?? 0} active` : "unreachable"}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Provider URL" hint="Blank uses the host default.">
            <input {...bind("baseUrl")} list="provider-presets" placeholder="host default" spellCheck={false} className={`${input} font-mono`} />
            <datalist id="provider-presets">
              {PROVIDER_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </datalist>
          </Field>
          <Field label="API key" hint="Kept on the run's host only.">
            <input {...bind("apiKey")} type="password" autoComplete="off" placeholder="host default" className={`${input} font-mono`} />
          </Field>
        </div>

        <Field label="Setup prompt" hint="The first message the agent receives. {{model}} is replaced with the model's name.">
          <textarea {...bind("setupPrompt")} rows={14} className={`${input} resize-y leading-relaxed`} />
        </Field>

        <Field label="System prompt">
          <textarea {...bind("systemPrompt")} rows={2} placeholder="You are…" className={`${input} resize-y`} />
        </Field>

        <div className="flex items-center gap-2 pt-2">
          <button type="submit" disabled={!canCreate}
            className="h-9 rounded-md bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40 cursor-pointer disabled:cursor-default">
            {busy ? "Creating…" : "Create and start"}
          </button>
          <button type="button" onClick={() => void create(false)} disabled={!canCreate}
            className="h-9 rounded-md border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 cursor-pointer disabled:cursor-default">
            Create only
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-zinc-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-zinc-400">{hint}</span>}
    </label>
  );
}
