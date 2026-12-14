import "server-only";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { RunNotes, RunSummary } from "./types";

/**
 * Operators' names and notes for runs. They belong to the control room, not to the run: the run's host never sees
 * them (its controller owns the run's own name), so they work the same whether the host is up, parked or gone.
 * Kept in data/run-notes.json of this checkout. For several operators on several control rooms, keep them
 * somewhere shared instead: only the four functions below touch storage.
 */

const FILE = resolve(process.env.LEAP_RUN_NOTES_FILE?.trim() || join(process.cwd(), "..", "data", "run-notes.json"));

function readFile(): Record<string, RunNotes> {
  try {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  } catch {
    return {};
  }
}

function writeFile(all: Record<string, RunNotes>) {
  mkdirSync(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2));
  renameSync(tmp, FILE);
}

export async function allNotes(): Promise<Map<string, RunNotes>> {
  return new Map(Object.entries(readFile()));
}

export async function getNotes(id: string): Promise<RunNotes> {
  return readFile()[id] ?? {};
}

/** Change the name and/or notes; a blank name goes back to the run's own, and nothing left removes the record. */
export async function saveNotes(id: string, patch: { name?: unknown; notes?: unknown }): Promise<RunNotes> {
  const cur = await getNotes(id);
  const next: RunNotes = { ...cur };
  if (patch.name !== undefined) {
    const name = String(patch.name ?? "").trim().slice(0, 200);
    if (name) next.name = name;
    else delete next.name;
  }
  if (patch.notes !== undefined) {
    const notes = String(patch.notes ?? "");
    if (notes.trim()) next.notes = notes;
    else delete next.notes;
  }
  const empty = !next.name && !next.notes;
  if (!empty) next.updatedAt = new Date().toISOString();
  const all = readFile();
  if (empty) delete all[id];
  else all[id] = next;
  writeFile(all);
  return empty ? {} : next;
}

export async function dropNotes(id: string): Promise<void> {
  await saveNotes(id, { name: "", notes: "" }).catch((e) => console.error(`Could not remove the notes of ${id}: ${e instanceof Error ? e.message : e}`));
}

/** The run as operators named it. */
export function withName<T extends RunSummary>(run: T, n: RunNotes | undefined): T {
  if (!n?.name || n.name === run.name) return run;
  return { ...run, name: n.name, originalName: run.name };
}
