"use client";

/** A labelled input for one .env setting (lib/env-settings.ts), used by the run settings panel. */
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { BOOL_TRUE, type EnvField } from "@/lib/env-settings";

const label = "mb-2 block text-sm font-medium text-zinc-500";
const input =
  "w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 placeholder:text-zinc-300 focus:border-zinc-500 focus:outline-none disabled:bg-zinc-50 disabled:text-zinc-400";


export function EnvFieldInput({ field, value, missing, onChange }: { field: EnvField; value: string; missing: boolean; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  const id = `env-${field.key}`;
  const caption = (
    <span className="mt-1 flex justify-between gap-2 text-[11px] text-zinc-400">
      <span>{field.hint}</span>
      <code className="font-mono text-zinc-300">{field.key}</code>
    </span>
  );
  if (field.kind === "bool") {
    return (
      <div>
        <label className="flex items-center gap-3 pt-7 text-sm text-zinc-700" htmlFor={id}>
          <input id={id} type="checkbox" className="h-4 w-4 accent-zinc-800" checked={BOOL_TRUE.test(value)}
            onChange={(e) => onChange(e.target.checked ? "1" : "")} />
          {field.label}
        </label>
        {caption}
      </div>
    );
  }
  const secret = field.kind === "secret";
  return (
    <div>
      <label className={cn(label, "flex items-center gap-2")} htmlFor={id}>
        {field.label}
        {missing && <span className="rounded bg-amber-100 px-1.5 text-[10px] font-medium text-amber-700">needed</span>}
      </label>
      <div className="relative">
        <input id={id} spellCheck={false} autoComplete="off" value={value} placeholder={field.placeholder}
          type={secret && !shown ? "password" : "text"} inputMode={field.kind === "number" ? "decimal" : undefined}
          className={cn(input, (secret || field.kind === "number") && "font-mono", secret && "pr-9", missing && "border-amber-300")}
          onChange={(e) => onChange(e.target.value)} />
        {secret && value && (
          <button type="button" aria-label={shown ? "Hide" : "Show"} onClick={() => setShown((s) => !s)}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-zinc-400 hover:text-zinc-600">
            {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        )}
      </div>
      {field.presets && <PresetChips presets={field.presets} value={value} onPick={onChange} />}
      {caption}
    </div>
  );
}

/** One-click values for a field (e.g. provider URLs); the one matching the current value is highlighted. */
export function PresetChips({ presets, value, onPick }: { presets: { label: string; value: string }[]; value: string; onPick: (v: string) => void }) {
  const current = value.trim().replace(/\/$/, "");
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {presets.map((p) => (
        <button key={p.value} type="button" title={p.value} onClick={() => onPick(p.value)}
          className={cn("rounded-full border px-2.5 py-0.5 text-xs transition-colors cursor-pointer",
            current === p.value ? "border-zinc-800 bg-zinc-800 text-white" : "border-zinc-200 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900")}>
          {p.label}
        </button>
      ))}
    </div>
  );
}
