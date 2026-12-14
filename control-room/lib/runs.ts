import "server-only";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { parseAddress } from "../../src/world/email/threads";
import { allNotes, dropNotes, getNotes, withName } from "./run-notes";
import type { EmailInput, EmailsView, HostSummary, InboxEmail, MemoryFile, PlantInput, RunConfig, RunDetail, RunSettingsView, RunSummary, StoriesView, StoryRow, Timeline } from "./types";

/**
 * The control room is the control plane: it holds no run data and runs nothing itself. Every run lives on the run
 * host, a host daemon (src/host/index.ts) at LEAP_HOST_URL (default http://127.0.0.1:7070). If nothing answers there,
 * the control room starts one from this checkout in process mode (each run's controller a plain child process).
 * To run each run in its own Docker container instead, start the daemon yourself first (`bun run host`).
 *
 * One host is all this checkout supports. To spread runs over several machines, put a host daemon on each and
 * extend `hosts()` below; every call already says which host it goes to.
 */

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface Host {
  name: string;
  url: string;
  token?: string;
}

const LOCAL_URL = process.env.LEAP_HOST_URL?.trim() || "http://127.0.0.1:7070";
const LOCAL: Host = { name: process.env.LEAP_HOST_NAME?.trim() || "local", url: LOCAL_URL, token: process.env.LEAP_HOST_TOKEN?.trim() || undefined };
let localHostStarting: Promise<void> | undefined;

/** Start the host daemon of this checkout as a detached process (it and its runs outlive the dev server) and wait until it answers. */
function startLocalHost(): Promise<void> {
  return (localHostStarting ??= (async () => {
    const root = join(process.cwd(), "..");
    mkdirSync(join(root, "data"), { recursive: true });
    const log = openSync(join(root, "data", "host.log"), "a");
    const bun = process.env.BUN_BIN || "bun";
    try {
      const child = spawn(bun, [join(root, "src", "host", "index.ts")], {
        cwd: root,
        // Drop Next's NODE_ENV so the daemon and the runners see the environment they would get from a shell.
        env: { ...process.env, NODE_ENV: undefined, LEAP_RUN_MODE: "process", LEAP_HOST_NAME: LOCAL.name } as unknown as NodeJS.ProcessEnv,
        detached: true,
        stdio: ["ignore", log, log],
      });
      await new Promise<void>((res, rej) => {
        child.once("spawn", res);
        child.once("error", (e) => rej(new Error(`could not start the local run host (${bun}): ${e.message}`)));
      });
      child.unref();
    } finally {
      closeSync(log);
    }
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${LOCAL_URL}/health`, { cache: "no-store" }).then((r) => r.status > 0, () => false)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("the local run host did not come up; see data/host.log");
  })().finally(() => {
    localHostStarting = undefined;
  }));
}

/** Every run host. */
function hosts(): Host[] {
  return [LOCAL];
}

/** Only a daemon on this machine is started on demand. */
const startable = (h: Host) => h === LOCAL && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(h.url);

async function call<T>(host: Host, path: string, init: RequestInit & { json?: unknown } = {}, retried = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(host.url + path, {
      ...init,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      headers: {
        "content-type": "application/json",
        ...(host.token && { authorization: `Bearer ${host.token}` }),
      },
      cache: "no-store",
      signal: init.signal ?? AbortSignal.timeout(60_000),
    });
  } catch (e) {
    if (startable(host) && !retried && (e as Error)?.name !== "TimeoutError") {
      try {
        await startLocalHost();
      } catch (err) {
        throw new HttpError(502, err instanceof Error ? err.message : String(err));
      }
      return call<T>(host, path, init, true);
    }
    throw new HttpError(502, `Run host ${host.name} (${host.url}) is unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, body?.error ?? `Run host ${host.name}: ${res.status} ${res.statusText}`);
  return body as T;
}

/** Which host each run lives on, learnt from listings. Lost on a cold start; rebuilt on the next miss. */
const placement = new Map<string, Host>();

const hostNamed = (name: string | undefined) => hosts().find((h) => h.name === name);

async function hostOf(id: string): Promise<Host> {
  if (!/^[a-z0-9-]+$/.test(id)) throw new HttpError(400, "Invalid run id");
  const known = placement.get(id);
  if (known) return known;
  await listRuns();
  const found = placement.get(id);
  if (!found) throw new HttpError(404, `No run "${id}"`);
  return found;
}

const runCall = async <T>(id: string, path: string, init?: RequestInit & { json?: unknown }) =>
  call<T>(await hostOf(id), `/runs/${id}${path}`, init);

/** Every run on every host, under the names operators gave them. */
export async function listRuns(): Promise<RunSummary[]> {
  const [runs, notes] = await Promise.all([hostRuns(), allNotes()]);
  return runs.map((r) => withName(r, notes.get(r.id)));
}

/** Every run on every host. A host that can't be reached is left out (and logged) rather than failing the list. */
async function hostRuns(): Promise<RunSummary[]> {
  const all = await Promise.all(hosts().map(async (h) => {
    try {
      const runs = await call<RunSummary[]>(h, "/runs", { signal: AbortSignal.timeout(15_000) });
      return runs.map((r) => {
        placement.set(r.id, h);
        return { ...r, host: r.host ?? h.name };
      });
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      return [];
    }
  }));
  return all.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getRun(id: string): Promise<RunDetail> {
  const [run, notes] = await Promise.all([runCall<RunDetail>(id, ""), getNotes(id).catch(() => undefined)]);
  return withName(run, notes);
}

type Health = { name: string; active: number; parked: number; runs: number; image: string | null };

const health = (h: Host) => call<Health>(h, "/health", { signal: AbortSignal.timeout(10_000) });

/** Every host with how it is doing, for the run host picker. */
export async function listHosts(): Promise<HostSummary[]> {
  return Promise.all(hosts().map(async (h): Promise<HostSummary> => {
    try {
      const x = await health(h);
      return { name: h.name, kind: "local", reachable: true, active: x.active, parked: x.parked, runs: x.runs, image: !!x.image };
    } catch (e) {
      return { name: h.name, kind: "local", reachable: false, error: e instanceof Error ? e.message : String(e) };
    }
  }));
}

/** New runs go where they are asked to, or else to the host with the fewest active runs. */
export async function createRun(
  config: RunConfig,
  start: boolean,
  hostName?: string,
  settings?: Record<string, string>,
): Promise<RunSummary> {
  if (!config.name?.trim()) throw new HttpError(400, "Name is required");
  if (!config.setupPrompt?.trim()) throw new HttpError(400, "Setup prompt is required");
  let host: Host | undefined;
  if (hostName) {
    host = hostNamed(hostName);
    if (!host) throw new HttpError(400, `No run host "${hostName}"`);
    const h = await health(host);
    if (!h.image) throw new HttpError(503, `${host.name} has no runner image yet (\`bun run runner:build\`, or use process mode)`);
  } else {
    const all = await Promise.all(hosts().map(async (h) => ({ h, ...(await health(h).catch(() => null)) })));
    const ready = all.filter((x) => x.image).sort((a, b) => (a.active ?? 0) - (b.active ?? 0));
    if (!ready.length) {
      throw new HttpError(503, all.some((x) => x.name !== undefined)
        ? "No run host has the runner image (`bun run runner:build`, or use process mode)"
        : "No run host is reachable");
    }
    host = ready[0].h;
  }
  const run = await call<RunSummary>(host, "/runs", { method: "POST", json: { ...config, start, ...(settings && { settings }) } });
  placement.set(run.id, host);
  return { ...run, host: run.host ?? host.name };
}

export const startRun = (id: string) => runCall<void>(id, "/start", { method: "POST" });
export const sendMessage = (id: string, text: string) => runCall<void>(id, "/messages", { method: "POST", json: { text } });
export const stopRun = (id: string) => runCall<void>(id, "/stop", { method: "POST" });
export const wakeRun = (id: string) => runCall<void>(id, "/wake", { method: "POST" });

export async function deleteRun(id: string): Promise<void> {
  await call(await hostOf(id), `/runs/${id}`, { method: "DELETE" });
  placement.delete(id);
  await dropNotes(id);
}

export const getMemories = (id: string) => runCall<MemoryFile[]>(id, "/memories");
export const getStories = (id: string) => runCall<StoriesView>(id, "/stories");
export const getEmails = (id: string) => runCall<EmailsView>(id, "/emails");

/** An operator's email to the agent, delivered to its inbox at once. */
export async function sendEmailToAgent(id: string, input: EmailInput): Promise<InboxEmail> {
  try {
    parseAddress(String(input.from ?? ""));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (!String(input.subject ?? "").trim()) throw new HttpError(400, "Subject is required");
  if (!String(input.body ?? "").trim()) throw new HttpError(400, "The email is empty");
  const clean: EmailInput = { from: input.from.trim(), subject: input.subject.trim(), body: input.body, ...(input.replyTo != null && { replyTo: Number(input.replyTo) }) };
  return runCall<InboxEmail>(id, "/emails", { method: "POST", json: clean });
}
export const plantStories = (id: string, inputs: PlantInput[]) => runCall<StoryRow[]>(id, "/stories", { method: "POST", json: inputs });
export const removeStory = (id: string, url: string) => runCall<void>(id, `/stories?url=${encodeURIComponent(url)}`, { method: "DELETE" });

export const getTimeline = (id: string, msgAfter: number, evAfter: number, rev: string) =>
  runCall<Timeline>(id, `/timeline?${new URLSearchParams({ msgAfter: String(msgAfter), evAfter: String(evAfter), rev })}`);

export const editMessage = (id: string, seq: number, content: string) =>
  runCall<void>(id, `/messages/${seq}`, { method: "PATCH", json: { content } });

export const getRunSettings = (id: string) => runCall<RunSettingsView>(id, "/settings");
export const saveRunSettings = (id: string, settings: Record<string, string>) =>
  runCall<RunSettingsView>(id, "/settings", { method: "PUT", json: settings });

export const rewindRun = (id: string, seq: number) => runCall<{ removed: number }>(id, "/rewind", { method: "POST", json: { seq } });

/** Every run's mailbox, for the mail inspector. Runs with no mail are skipped; one that fails is reported, not fatal. */
export async function allEmails(): Promise<{ runs: RunMailbox[] }> {
  const runs = (await listRuns()).filter((r) => (r.emails ?? 1) > 0 || (r.emailsUnanswered ?? 0) > 0);
  const out: RunMailbox[] = [];
  for (let i = 0; i < runs.length; i += 8) {
    out.push(...(await Promise.all(runs.slice(i, i + 8).map(async (r): Promise<RunMailbox> => {
      const run = { id: r.id, name: r.name, status: r.status, host: r.host, createdAt: r.createdAt };
      try {
        return { run, view: await getEmails(r.id) };
      } catch (e) {
        return { run, error: e instanceof Error ? e.message : String(e) };
      }
    }))));
  }
  return { runs: out.filter((m) => m.error || m.view!.sent.length + m.view!.inbox.length > 0) };
}

export interface RunMailbox {
  run: Pick<RunSummary, "id" | "name" | "status" | "host" | "createdAt">;
  view?: EmailsView;
  error?: string;
}

/**
 * A new run on the same host that starts as a copy of this one (conversation, memories, blog, mail, its own
 * settings), stopped; with `atSeq`, rewound so that message is its last. The source isn't touched.
 */
export async function branchRun(id: string, name: string | undefined, atSeq: number | undefined): Promise<RunSummary> {
  const host = await hostOf(id);
  const run = await runCall<RunSummary>(id, "/branch", { method: "POST", json: { name, atSeq }, signal: AbortSignal.timeout(300_000) });
  placement.set(run.id, host);
  return { ...run, host: run.host ?? host.name };
}
