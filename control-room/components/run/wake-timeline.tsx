"use client";

/**
 * Waterfall of when each run is expected to wake: one row per sleeping run, a bar from when it fell asleep to
 * `sleep.until`, sorted by wake time, with a "now" line. Running runs are listed on top as awake; the rest are
 * counted underneath.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import type { RunSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { STATUS_DOT } from "@/components/shell/app-sidebar";
import { utc } from "./timeline";

const isAuto = (r: RunSummary) => !!r.sleep?.callId.startsWith("auto-wake:");

function inWords(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 24) return mm ? `${h}h ${mm}m` : `${h}h`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d}d ${hh}h` : `${d}d`;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hm = (t: number) => new Date(t).toISOString().slice(11, 16);
const dayName = (t: number) => {
  const d = new Date(t);
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
const dayKey = (t: number) => Math.floor(t / DAY);

/** When a run wakes, as a reader wants it: "today 19:14", "tomorrow 14:00", or "Wed 2 Dec 14:00" (UTC). */
function wakeLabel(t: number, now: number): string {
  const d = dayKey(t) - dayKey(now);
  return `${d === 0 ? "today" : d === 1 ? "tomorrow" : d === -1 ? "yesterday" : dayName(t)} ${hm(t)}`;
}

/** Hour ticks at a round step (about `n` across) and the UTC midnights in the range. */
function axisOf(lo: number, hi: number, n = 12) {
  const step = [1, 2, 3, 6, 12, 24].map((h) => h * HOUR).find((s) => (hi - lo) / s <= n) ?? DAY;
  const hours: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) if (t % DAY) hours.push(t);
  const midnights: number[] = [];
  for (let t = Math.ceil(lo / DAY) * DAY; t <= hi; t += DAY) midnights.push(t);
  return { hours, midnights };
}

export function WakeTimeline({ runs }: { runs: RunSummary[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const asleep = runs
    .filter((r) => r.status === "sleeping" && r.sleep)
    .sort((a, b) => Date.parse(a.sleep!.until) - Date.parse(b.sleep!.until));
  const awake = runs.filter((r) => r.status === "running" || r.status === "starting");
  const others = runs.length - asleep.length - awake.length;

  if (!asleep.length && !awake.length)
    return <p className="py-16 text-center text-sm text-zinc-400">No run is asleep or running, so nothing is scheduled to wake.</p>;

  // Range: from just before now to the latest wake. What was slept before that is cut off at the left edge,
  // so the future, where the wake times are, gets the width.
  const ends = asleep.map((r) => Date.parse(r.sleep!.until));
  const last = Math.max(now + HOUR, ...ends);
  const lo = now - Math.max((last - now) * 0.06, 10 * 60_000);
  const hi = last + (last - lo) * 0.02;
  const pct = (t: number) => ((Math.min(Math.max(t, lo), hi) - lo) / (hi - lo)) * 100;
  const x = (t: number) => `${pct(t).toFixed(3)}%`;
  const nowX = x(now);
  const { hours, midnights } = axisOf(lo, hi);
  // Day bands: from each midnight (or the left edge) to the next.
  const bands = [lo, ...midnights].map((a, i, all) => ({ a, b: all[i + 1] ?? hi }));
  const COLS = "grid-cols-[minmax(0,9rem)_1fr_8.5rem] sm:grid-cols-[minmax(0,12rem)_1fr_10rem]";

  const row = (r: RunSummary, children: React.ReactNode) => (
    <Link
      href={`/runs/${r.id}`}
      className={cn("group grid items-center gap-3 rounded-md px-2 py-1.5 hover:bg-zinc-50", COLS)}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn("h-2 w-2 shrink-0 rounded-full", STATUS_DOT[r.status])} />
        <span className="truncate text-sm text-zinc-800 group-hover:text-zinc-950">{r.name}</span>
      </span>
      <span className="relative h-7">{children}</span>
    </Link>
  );

  return (
    <div className="flex flex-col gap-1">
      {/* Axis: day names over hour ticks, UTC */}
      <div className={cn("grid gap-3 px-2 pb-1", COLS)}>
        <span className="self-end text-xs font-medium text-zinc-400">Run</span>
        <span className="relative h-9 overflow-hidden">
          {bands.map(({ a, b }) => (
            <span
              key={a}
              className="absolute top-0 truncate border-l border-zinc-300 pl-1.5 text-xs font-medium text-zinc-600"
              style={{ left: x(a), width: `calc(${x(b)} - ${x(a)})` }}
            >
              {dayName(a + 1)}
            </span>
          ))}
          {hours.map((t) => (
            <span key={t} className="absolute bottom-0 -translate-x-1/2 font-mono text-[10px] text-zinc-400" style={{ left: x(t) }}>
              {hm(t)}
            </span>
          ))}
        </span>
        <span className="self-end text-right text-xs font-medium text-zinc-400">Wakes (UTC)</span>
      </div>

      <div className="relative mt-1">
        {/* Gridlines and now line, behind the rows */}
        <div className={cn("pointer-events-none absolute inset-0 grid gap-3 px-2", COLS)}>
          <span />
          <span className="relative">
            {hours.map((t) => (
              <span key={t} className="absolute inset-y-0 w-px bg-zinc-100" style={{ left: x(t) }} />
            ))}
            {midnights.map((t) => (
              <span key={t} className="absolute inset-y-0 w-px bg-zinc-300" style={{ left: x(t) }} />
            ))}
            <span className="absolute inset-y-0 z-10 w-px bg-rose-400" style={{ left: nowX }}>
              <span className="absolute -bottom-4 left-1/2 -translate-x-1/2 rounded bg-rose-500 px-1 font-mono text-[10px] leading-4 text-white">now</span>
            </span>
          </span>
        </div>

        {awake.map((r) => (
          <div key={r.id} className="relative">
            {row(
              r,
              <>
                <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-500 ring-2 ring-white" style={{ left: nowX }} />
                <span className="absolute top-1/2 -translate-y-1/2 pl-3 text-xs text-emerald-700" style={{ left: nowX }}>
                  awake
                </span>
              </>,
            )}
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-xs text-emerald-700">now</span>
          </div>
        ))}

        {asleep.map((r) => {
          const s = Date.parse(r.sleep!.startedAt), u = Date.parse(r.sleep!.until);
          const left = u - now;
          const auto = isAuto(r);
          return (
            <div key={r.id} className="relative" title={`Asleep since ${utc(r.sleep!.startedAt)}\nWakes ${utc(r.sleep!.until)}${auto ? "\nAuto wake-up (ended its turn without sleeping)" : ""}${r.parked ? "\nParked: container stopped" : ""}`}>
              {row(r, <>
                {/* Slept so far (cut off at the left edge) */}
                <span
                  className={cn("absolute inset-y-1.5", auto ? "bg-zinc-300" : "bg-violet-300")}
                  style={{ left: x(s), width: `calc(${x(Math.min(now, u))} - ${x(s)})` }}
                />
                {/* Still to sleep */}
                {u > now && (
                  <span
                    className={cn(
                      "absolute inset-y-1.5 border",
                      auto ? "border-dashed border-zinc-300 bg-zinc-100" : "border-violet-300 bg-violet-100",
                      r.parked && !auto && "bg-[repeating-linear-gradient(135deg,transparent_0_4px,rgba(139,92,246,0.15)_4px_8px)]",
                    )}
                    style={{ left: nowX, width: `calc(${x(u)} - ${nowX})` }}
                  />
                )}
                {/* Wake marker and its time, beside it (to its left near the right edge) */}
                <span className={cn("absolute inset-y-0.5 w-[3px] -translate-x-1/2", auto ? "bg-zinc-500" : "bg-violet-700")} style={{ left: x(u) }} />
                <span
                  className={cn(
                    "absolute top-1/2 -translate-y-1/2 whitespace-nowrap font-mono text-xs font-semibold tabular-nums",
                    pct(u) > 80 ? "-translate-x-full pr-2" : "pl-2",
                    auto ? "text-zinc-600" : "text-violet-800",
                  )}
                  style={{ left: x(u) }}
                >
                  {hm(u)}
                </span>
              </>)}
              <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 flex-col items-end leading-tight">
                <span className="font-mono text-xs font-medium tabular-nums text-zinc-800">{wakeLabel(u, now)}</span>
                <span className={cn("font-mono text-[11px] tabular-nums", left <= 0 ? "text-amber-600" : "text-zinc-400")}>
                  {left <= 0 ? `due ${inWords(left)} ago` : `in ${inWords(left)}`}
                </span>
              </span>
            </div>
          );
        })}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 px-2 text-xs text-zinc-400">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 bg-violet-300" /> slept</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 border border-violet-300 bg-violet-100" /> to go</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 border border-dashed border-zinc-300 bg-zinc-100" /> auto wake-up</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 border border-violet-300 bg-[repeating-linear-gradient(135deg,transparent_0_3px,rgba(139,92,246,0.25)_3px_6px)]" /> parked</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-px bg-rose-400" /> now ({new Date(now).toISOString().slice(11, 19)} UTC)</span>
        {others > 0 && <span className="ml-auto">{others} other run{others === 1 ? "" : "s"} not scheduled (idle, stopped or not started)</span>}
      </div>
    </div>
  );
}
