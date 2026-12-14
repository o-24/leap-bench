/**
 * Host daemon: runs every eval run on this machine and passes the control room's requests on to each run's
 * controller. The control room starts one in process mode if none is listening.
 *
 *   control room ──HTTP──▶ host daemon (this) ──docker or process──▶ run controller (controller/) ──▶ eval-run
 *
 *   GET    /health             this host's name, run counts and whether the runner image exists
 *   GET    /runs               every run here (from each run's summary.json; no controller needed)
 *   POST   /runs               {name, setupPrompt, systemPrompt?, model?, settings?, start?}: create a run and its
 *                              controller; `settings` ({KEY: value}) are its own settings, as PUT /runs/:id/settings
 *   DELETE /runs/:id           stop the run's controller and remove its folder
 *   GET    /runs/:id           the run's details
 *   GET    /runs/:id/settings  the run's own settings and what it inherits from the agent .env (secrets masked)
 *   PUT    /runs/:id/settings  {KEY: value, …}: replace the run's own settings; the runner picks them up on its
 *                              next LLM or tool call. Handled here, so a parked run's controller isn't started.
 *   POST   /runs/:id/branch    {name?, atSeq?}: a new run here that starts as a copy of this one (snapshotted while
 *                              it works), stopped, optionally rewound so message `atSeq` is its last
 *   *      /runs/:id/<path>    passed to the run's controller (starting it if it has exited)
 *
 * With LEAP_HOST_TOKEN set, every request needs `Authorization: Bearer $LEAP_HOST_TOKEN`. Run folders live in
 * $LEAP_DATA_DIR/<id>. Settings: see docs/run-hosts.md.
 *
 * Parking: a run whose agent sleeps a while is parked by its controller (the controller exits); this daemon
 * starts it again shortly before the wake time.
 *
 * Background loops: auto-restart of runs that errored or crashed (src/host/auto-restart.ts), operator notifications
 * when a run sleeps, wakes, publishes or stops (src/host/notify.ts, a stub that only logs), and the monitor that
 * reviews every wake period (src/host/watcher.ts, with a stub reviewer). Plug in your own transport and reviewer there.
 *
 * LEAP_RUN_MODE=docker (the default) runs each controller in its own container from the runner image;
 * LEAP_RUN_MODE=process runs it as a plain child process on this machine.
 */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { cleanRunSettings, isSecretKey, maskSecret, readEnvFile, readRunSettings, RUN_SETTING_KEYS, writeRunSettings } from "../run/settings.js";
import { snapshotRun } from "../run/snapshot.js";
import type { RunSettingsView, RunSummary } from "../run/types.js";
import { decide, RestartStore, RESTART_DELAYS_MIN } from "./auto-restart.js";
import { Notifier } from "./notify.js";
import { stubMonitor, Watcher } from "./watcher.js";

const ROOT = resolve(import.meta.dir, "..", "..");
const env = process.env;
const NAME = env.LEAP_HOST_NAME?.trim() || "local";
const DATA = resolve(env.LEAP_DATA_DIR?.trim() || join(ROOT, "data", "runs"));
const MODE = env.LEAP_RUN_MODE?.trim() || "docker";
const IMAGE = env.LEAP_RUNNER_IMAGE?.trim() || "leap-runner";
const ENV_FILE = resolve(env.LEAP_RUNNER_ENV_FILE?.trim() || join(ROOT, ".env"));
const TOKEN = env.LEAP_HOST_TOKEN?.trim() ?? "";
const PORT = Number(env.LEAP_HOST_PORT || 7070);
const BIND = env.LEAP_HOST_BIND?.trim() || "127.0.0.1";
const IDLE_MS = env.LEAP_CONTROLLER_IDLE_MS?.trim() || "600000";
const LIMITS = [
  ...(env.LEAP_RUN_MEMORY?.trim() ? ["--memory", env.LEAP_RUN_MEMORY.trim()] : []),
  ...(env.LEAP_RUN_CPUS?.trim() ? ["--cpus", env.LEAP_RUN_CPUS.trim()] : []),
];
const ACTIVE = new Set(["starting", "running", "sleeping"]);
const UNPARK_LEAD_MS = Number(env.LEAP_UNPARK_LEAD_MS || 30_000);
const AUTO_RESTART = env.LEAP_AUTO_RESTART?.trim() !== "0";
const WATCHER = env.LEAP_WATCHER?.trim() !== "0";
/** Passed on to every controller. */
const PARK_ENV = ["LEAP_PARK_MIN_SLEEP_MS", "LEAP_UNPARK_LEAD_MS"].filter((k) => env[k]?.trim()).map((k) => `${k}=${env[k]!.trim()}`);

if (MODE !== "docker" && MODE !== "process") {
  console.error(`LEAP_RUN_MODE must be "docker" or "process", not "${MODE}"`);
  process.exit(2);
}
if (!TOKEN && !["127.0.0.1", "localhost", "::1"].includes(BIND)) {
  console.error(`LEAP_HOST_TOKEN must be set when listening on ${BIND}`);
  process.exit(2);
}
mkdirSync(DATA, { recursive: true });

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const log = (msg: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...fields }));

// --- docker ---

async function docker(...args: string[]): Promise<string> {
  const p = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`docker ${args[0]} failed: ${err.trim() || out.trim()}`);
  return out.trim();
}

const containerName = (id: string) => `leap-run-${id}`;

interface ContainerInfo {
  running: boolean;
  image: string;
  token: string;
}

async function inspect(id: string): Promise<ContainerInfo | undefined> {
  try {
    const [c] = JSON.parse(await docker("inspect", "--type", "container", containerName(id)));
    return { running: c.State.Running, image: c.Image, token: c.Config.Labels?.["leap.token"] ?? "" };
  } catch {
    return undefined;
  }
}

/** Run ids of containers that are up right now. */
async function runningContainers(): Promise<Set<string>> {
  const out = await docker("ps", "--filter", "label=leap.run", "--format", '{{.Label "leap.run"}}');
  return new Set(out.split("\n").filter(Boolean));
}

async function imageId(): Promise<string> {
  try {
    return await docker("image", "inspect", "--format", "{{.Id}}", IMAGE);
  } catch {
    throw new HttpError(503, `Runner image "${IMAGE}" is missing on ${NAME}; build it with \`bun run runner:build\``);
  }
}

const uid = process.getuid?.() ?? 0;
const gid = process.getgid?.() ?? 0;

async function createContainer(id: string): Promise<void> {
  const token = randomBytes(24).toString("hex");
  const runDir = `/runs/${id}`;
  await docker(
    "run", "-d", "--init",
    "--name", containerName(id),
    "--label", `leap.run=${id}`,
    "--label", `leap.token=${token}`,
    "--user", `${uid}:${gid}`,
    "-p", "127.0.0.1::8080",
    "-v", `${join(DATA, id)}:${runDir}`,
    ...(existsSync(ENV_FILE) ? ["-v", `${ENV_FILE}:/app/.env:ro`] : []),
    "-e", `LEAP_RUN_DIR=${runDir}`,
    "-e", `LEAP_CONTROLLER_TOKEN=${token}`,
    "-e", `LEAP_CONTROLLER_IDLE_MS=${IDLE_MS}`,
    ...PARK_ENV.flatMap((e) => ["-e", e]),
    ...LIMITS,
    IMAGE,
  );
  log("container created", { id });
}

interface Endpoint {
  url: string;
  token: string;
}

/** Where a run's controller lives: a Docker container, or (LEAP_RUN_MODE=process) a child process on this machine. */
interface Backend {
  /** What runs are started from (the image id); throws a 503 if runs can't be started here. */
  ready(): Promise<string>;
  /** Run ids whose controller is up right now. */
  up(): Promise<Set<string>>;
  /** Make sure the run's controller is started and say where it listens. */
  start(id: string): Promise<Endpoint>;
  /** True if anything of the run's controller is left (running or not). */
  exists(id: string): Promise<boolean>;
  /** Stop the controller, letting the runner exit cleanly first, and remove it. */
  remove(id: string): Promise<void>;
  /** Where to look when a controller doesn't come up. */
  logsHint(id: string): string;
}

const dockerBackend: Backend = {
  ready: imageId,
  up: runningContainers,
  /** A stopped container on an old image is recreated. */
  async start(id) {
    let c = await inspect(id);
    if (c && !c.running && c.image !== (await imageId())) {
      await docker("rm", "-f", containerName(id));
      log("container recreated on the new image", { id });
      c = undefined;
    }
    if (!c) {
      await imageId();
      await createContainer(id);
    } else if (!c.running) {
      await docker("start", containerName(id));
      log("container started", { id });
    }
    const token = c?.token || (await inspect(id))!.token;
    const hostPort = (await docker("port", containerName(id), "8080/tcp")).split("\n")[0].split(":").pop();
    return { url: `http://127.0.0.1:${hostPort}`, token };
  },
  exists: async (id) => !!(await inspect(id)),
  async remove(id) {
    await docker("stop", "-t", "10", containerName(id)).catch(() => {});
    await docker("rm", "-f", containerName(id)).catch(() => {});
  },
  logsHint: (id) => `\`docker logs ${containerName(id)}\``,
};

// --- local processes (LEAP_RUN_MODE=process) ---

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Each controller's pid, port and token are kept in the run folder, so controllers outlive this daemon the way
 * containers do and a restarted daemon finds them again.
 */
const controllerFile = (id: string) => join(DATA, id, "controller.json");

function liveController(id: string): { pid: number; port: number; token: string } | undefined {
  try {
    const c = JSON.parse(readFileSync(controllerFile(id), "utf8"));
    return alive(c.pid) ? c : undefined;
  } catch {
    return undefined;
  }
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => res(port));
    });
  });
}

const processBackend: Backend = {
  ready: async () => "process",
  up: async () => new Set(readdirSync(DATA).filter((id) => liveController(id))),
  async start(id) {
    const c = liveController(id);
    if (c) {
      const ep = { url: `http://127.0.0.1:${c.port}`, token: c.token };
      // The pid could be an unrelated process by now; only trust a controller that answers.
      const ok = await fetch(`${ep.url}/health`, { headers: { authorization: `Bearer ${ep.token}` } }).then((r) => r.ok, () => false);
      if (ok) return ep;
    }
    const token = randomBytes(24).toString("hex");
    const port = await freePort();
    const out = openSync(join(DATA, id, "controller.log"), "a");
    const { LEAP_HOST_TOKEN: _, ...inherited } = process.env;
    // Bun reads the agent's settings from the .env in its working folder; a different file is passed explicitly.
    const child = Bun.spawn([process.execPath, ...(existsSync(ENV_FILE) ? [`--env-file=${ENV_FILE}`] : []), join(ROOT, "src", "run", "controller.ts")], {
      cwd: ROOT,
      env: {
        ...inherited,
        LEAP_RUN_DIR: join(DATA, id),
        LEAP_CONTROLLER_TOKEN: token,
        LEAP_CONTROLLER_BIND: "127.0.0.1",
        LEAP_CONTROLLER_IDLE_MS: IDLE_MS,
        PORT: String(port),
      },
      stdio: ["ignore", out, out],
    });
    child.unref();
    closeSync(out);
    writeFileSync(controllerFile(id), JSON.stringify({ pid: child.pid, port, token }), { mode: 0o600 });
    log("controller started", { id, pid: child.pid, port });
    return { url: `http://127.0.0.1:${port}`, token };
  },
  exists: async (id) => !!liveController(id),
  async remove(id) {
    const c = liveController(id);
    if (!c) return;
    // SIGTERM lets the controller stop its runner cleanly.
    process.kill(c.pid, "SIGTERM");
    for (let i = 0; i < 100 && alive(c.pid); i++) await Bun.sleep(100);
    if (alive(c.pid)) process.kill(c.pid, "SIGKILL");
  },
  logsHint: (id) => join(DATA, id, "controller.log"),
};

const backend = MODE === "process" ? processBackend : dockerBackend;

const endpoints = new Map<string, Endpoint>();
const pending = new Map<string, Promise<Endpoint>>();

/** Make sure the run's controller is up (creating or restarting its container or process) and return how to reach it. */
function ensure(id: string): Promise<Endpoint> {
  let p = pending.get(id);
  if (!p) {
    p = (async () => {
      const ep = await backend.start(id);
      for (let i = 0; ; i++) {
        try {
          const r = await fetch(`${ep.url}/health`, { headers: { authorization: `Bearer ${ep.token}` } });
          if (r.ok) break;
        } catch {}
        if (i > 100) throw new HttpError(502, `The controller for ${id} did not come up; see ${backend.logsHint(id)}`);
        await Bun.sleep(100);
      }
      endpoints.set(id, ep);
      return ep;
    })().finally(() => pending.delete(id));
    pending.set(id, p);
  }
  return p;
}

/** Call the run's controller, starting it if needed (and once more if the cached address went stale). */
async function controller(id: string, path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const ep = endpoints.get(id) ?? (await ensure(id));
    try {
      return await fetch(ep.url + path, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${ep.token}` } });
    } catch (e) {
      endpoints.delete(id);
      if (attempt > 0) throw e;
    }
  }
}

// --- runs ---

/** Run ids as createRun makes them: no dots or slashes, so they are safe as folder names. */
const validRunId = (id: string) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(id);
const validId = (id: string) => {
  if (!validRunId(id)) throw new HttpError(400, "Invalid run id");
  return id;
};
const runExists = (id: string) => existsSync(join(DATA, id, "run.db")) || existsSync(join(DATA, id, "summary.json"));

/** Every run folder here. */
const runIds = () => readdirSync(DATA).filter((id) => validRunId(id) && runExists(id));

/** A run's summary.json as its controller last wrote it. */
function readSummary(id: string): RunSummary | undefined {
  try {
    return JSON.parse(readFileSync(join(DATA, id, "summary.json"), "utf8")) as RunSummary;
  } catch {
    return undefined;
  }
}

/** The summary with "crashed" for a run that is active but whose controller went away (box reboot, OOM kill, docker restart). */
function effective(id: string, s: RunSummary, up: Set<string>): RunSummary {
  return ACTIVE.has(s.status) && !s.parked && !up.has(id) && !pending.has(id) ? { ...s, status: "crashed" } : s;
}

async function listRuns(): Promise<RunSummary[]> {
  const up = await backend.up();
  const ids = runIds();
  const out = await Promise.all(ids.map(async (id): Promise<RunSummary | null> => {
    const file = join(DATA, id, "summary.json");
    try {
      // A run from before containers has no summary.json yet; its controller writes one when it starts.
      if (!existsSync(file)) await ensure(id);
      const s = JSON.parse(readFileSync(file, "utf8")) as RunSummary;
      return { ...effective(id, s, up), host: NAME };
    } catch (e) {
      log("could not read run", { id, error: String(e) });
      return null;
    }
  }));
  return out.filter((s): s is RunSummary => s !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "run";
}

async function createRun(body: Record<string, unknown>): Promise<Response> {
  if (!String(body.name ?? "").trim()) throw new HttpError(400, "Name is required");
  if (!String(body.setupPrompt ?? "").trim()) throw new HttpError(400, "Setup prompt is required");
  let settings;
  try {
    settings = body.settings == null ? {} : cleanRunSettings(body.settings);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : String(e));
  }
  delete body.settings;
  await backend.ready();
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  const id = `${stamp}-${slug(String(body.name))}-${randomBytes(2).toString("hex")}`;
  mkdirSync(join(DATA, id), { recursive: true });
  // Before the runner first starts, so its first model call already uses them.
  if (Object.keys(settings).length) writeRunSettings(join(DATA, id), settings);
  try {
    return await controller(id, "/init", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  } catch (e) {
    await deleteRun(id).catch(() => {});
    throw e;
  }
}

const newRunId = (name: string) =>
  `${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13)}-${slug(name)}-${randomBytes(2).toString("hex")}`;

/**
 * A new run that starts as a copy of `id` (its conversation, memories, blog, mail and own settings), snapshotted
 * while it may be working, so the source can keep going. The copy arrives stopped with nothing queued; with `atSeq`
 * it is then rewound so that message is its last (memories, blog and sent mail go back with it). Its run.db records
 * where it came from (meta "branched_from") and an operator "branched" event.
 */
async function branchRun(id: string, body: Record<string, unknown>): Promise<RunSummary> {
  const src = readSummary(id);
  const name = String(body.name ?? "").trim() || `${src?.name ?? id} (branch)`;
  const atSeq = body.atSeq == null || body.atSeq === "" ? undefined : Number(body.atSeq);
  if (atSeq !== undefined && !(Number.isInteger(atSeq) && atSeq >= 0)) throw new HttpError(400, "atSeq must be a message seq");
  const newId = newRunId(name);
  const tmp = join(DATA, `.branch-${newId}`);
  try {
    const dir = join(tmp, newId);
    snapshotRun(join(DATA, id), dir);
    const now = new Date().toISOString();
    const db = new Database(join(dir, "run.db"));
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      const meta = Object.fromEntries((db.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
      const set = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      db.transaction(() => {
        set.run("config", JSON.stringify({ ...JSON.parse(meta.config ?? "{}"), name }));
        set.run("created_at", now);
        set.run("updated_at", now);
        set.run("status", meta.status === "created" || meta.status === "idle" ? meta.status : "stopped");
        for (const k of ["sleep", "wake", "interrupted", "pid"]) set.run(k, "");
        set.run("branched_from", JSON.stringify({ id, name: src?.name, at: now, ...(atSeq !== undefined && { atSeq }) }));
        db.prepare("UPDATE inbox SET taken_at = ? WHERE taken_at IS NULL").run(now);
        db.prepare("INSERT INTO events (ts, agent, type, data) VALUES (?, 'operator', 'branched', ?)")
          .run(now, JSON.stringify({ from: id, fromName: src?.name, ...(atSeq !== undefined && { atSeq }) }));
      })();
    } finally {
      db.close();
    }
    renameSync(dir, join(DATA, newId));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  log("run branched", { from: id, id: newId, atSeq });
  try {
    if (atSeq !== undefined) {
      const r = await controller(newId, "/rewind", { method: "POST", body: JSON.stringify({ seq: atSeq }), headers: { "content-type": "application/json" } });
      if (!r.ok) throw new HttpError(r.status, `The branch was made but couldn't be rewound to message ${atSeq}: ${await r.text()}`);
    }
    const r = await controller(newId, "/summary");
    if (!r.ok) throw new HttpError(r.status, await r.text());
    return { ...(await r.json()), host: NAME } as RunSummary;
  } catch (e) {
    if (e instanceof HttpError && e.status !== 502) throw e;
    log("branch made but its controller didn't answer", { id: newId, error: String(e) });
    return { ...(readSummary(newId) ?? ({ id: newId, name } as RunSummary)), host: NAME };
  }
}

async function deleteRun(id: string): Promise<void> {
  if (!runExists(id) && !(await backend.exists(id))) throw new HttpError(404, `No run "${id}" on ${NAME}`);
  endpoints.delete(id);
  await backend.remove(id);
  rmSync(join(DATA, id), { recursive: true, force: true });
  log("run deleted", { id });
}

/** The run's own settings, and the box's value of every key it could override (secrets masked). */
function runSettings(id: string): RunSettingsView {
  const base = readEnvFile(ENV_FILE);
  const inherited = Object.fromEntries(
    RUN_SETTING_KEYS.filter((k) => base[k]).map((k) => [k, isSecretKey(k) ? maskSecret(base[k]) : base[k]]),
  );
  return { overrides: readRunSettings(join(DATA, id)), inherited };
}

function saveRunSettings(id: string, body: unknown): RunSettingsView {
  let clean;
  try {
    clean = cleanRunSettings(body);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : String(e));
  }
  writeRunSettings(join(DATA, id), clean);
  log("run settings saved", { id, keys: Object.keys(clean) });
  return runSettings(id);
}

// --- HTTP ---

async function route(req: Request, url: URL): Promise<Response | unknown> {
  const parts = url.pathname.split("/").filter(Boolean);
  if (req.method === "GET" && url.pathname === "/health") {
    const runs = await listRuns();
    let image: string | null = null;
    try {
      image = await backend.ready();
    } catch {}
    return {
      ok: true, name: NAME, image, runs: runs.length,
      active: runs.filter((r) => ACTIVE.has(r.status) && !r.parked).length,
      parked: runs.filter((r) => r.parked).length,
    };
  }
  if (parts[0] !== "runs") throw new HttpError(404, "Not found");
  if (parts.length === 1) {
    if (req.method === "GET") return listRuns();
    if (req.method === "POST") return createRun(await req.json());
    throw new HttpError(405, "Method not allowed");
  }
  const id = validId(parts[1]);
  if (parts.length === 2 && req.method === "DELETE") return deleteRun(id);
  if (!runExists(id)) throw new HttpError(404, `No run "${id}" on ${NAME}`);
  if (parts.length === 2 && req.method === "GET") {
    const r = await controller(id, "/run");
    if (!r.ok) return r;
    return { ...(await r.json()), dir: join(DATA, id), host: NAME };
  }
  if (parts.length === 2) throw new HttpError(405, "Method not allowed");
  if (parts.length === 3 && parts[2] === "branch" && req.method === "POST") return branchRun(id, await req.json().catch(() => ({})));
  if (parts.length === 3 && parts[2] === "settings") {
    if (req.method === "GET") return runSettings(id);
    if (req.method === "PUT") return saveRunSettings(id, await req.json().catch(() => null));
    throw new HttpError(405, "Method not allowed");
  }
  const path = "/" + parts.slice(2).join("/");
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  return controller(id, path + url.search, { method: req.method, body, headers: { "content-type": req.headers.get("content-type") ?? "application/json" } });
}

Bun.serve({
  port: PORT,
  hostname: BIND,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url);
    if (TOKEN && req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
    try {
      const out = await route(req, url);
      if (out instanceof Response) {
        return new Response(out.body, { status: out.status, headers: { "content-type": out.headers.get("content-type") ?? "application/json" } });
      }
      return Response.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
      log("request failed", { path: url.pathname, error: e instanceof Error ? e.stack : String(e) });
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  },
});
log("host daemon listening", { name: NAME, bind: BIND, port: PORT, mode: MODE, data: DATA, image: MODE === "docker" ? IMAGE : null, envFile: existsSync(ENV_FILE) ? ENV_FILE : null });

// --- background loops ---

/** Run `fn` every `ms`, never two at once, logging failures. */
function every(ms: number, name: string, fn: () => Promise<void>) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      log(`${name} failed`, { error: e instanceof Error ? e.message : String(e) });
    } finally {
      busy = false;
    }
  }, ms);
}

/** Parked runs whose wake time is near get their controller back; it restarts the runner. */
every(5_000, "unpark", async () => {
  const up = await backend.up();
  for (const id of runIds()) {
    const s = readSummary(id);
    if (s?.parked && s.sleep && Date.parse(s.sleep.until) - Date.now() <= UNPARK_LEAD_MS && !up.has(id) && !pending.has(id)) {
      log("unparking", { id, until: s.sleep.until });
      ensure(id).catch((e) => log("unpark failed", { id, error: String(e) }));
    }
  }
});

/** Operator notifications (src/host/notify.ts). The default transport only logs; replace `send` there. */
const notifier = new Notifier({ host: NAME, dataDir: DATA, log });
const tell = (text: string) => notifier.send(text).catch((e) => log("notify failed", { error: String(e) }));

/** Runs that failed on their own are resumed after a growing delay (src/host/auto-restart.ts). */
const restarts = new RestartStore(DATA);
if (AUTO_RESTART) {
  every(15_000, "auto-restart", async () => {
    const up = await backend.up();
    for (const id of runIds()) {
      const raw = readSummary(id);
      if (!raw) continue;
      const s = effective(id, raw, up);
      const { d, next } = decide(s.status, `${s.status}:${s.error ?? ""}`, restarts.load(id), Date.now());
      restarts.save(id, next);
      if (d.action === "restart") {
        log("auto-restarting", { id, status: s.status, attempt: d.attempt });
        await tell(`Restarting ${notifier.title(s)} (try ${d.attempt} of ${RESTART_DELAYS_MIN.length}).`);
        try {
          const r = await controller(id, "/start", { method: "POST" });
          if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
        } catch (e) {
          log("auto-restart failed", { id, error: String(e) });
        }
      } else if (d.action === "give-up") {
        log("auto-restart gave up", { id, attempts: d.attempts });
        await tell(`Gave up restarting ${notifier.title(s)} after ${d.attempts} tries. Resume it from the control room.`);
      }
    }
  });
}

notifier.baseline(runIds(), readSummary);
every(5_000, "notify", async () => {
  const up = await backend.up();
  for (const id of runIds()) {
    const raw = readSummary(id);
    if (!raw) continue;
    const s = effective(id, raw, up);
    // Only a controller that is up anyway is asked for events; starting one just for this would undo parking.
    await notifier
      .check(id, s, up.has(id) && !pending.has(id) ? (path, init) => controller(id, path, init) : undefined)
      .catch((e) => log("notify failed", { id, error: e instanceof Error ? e.message : String(e) }));
  }
});

/** The monitor (src/host/watcher.ts): one review per wake period. The default reviewer is a stub; plug in your own. */
if (WATCHER) {
  const watcher = new Watcher({
    dataDir: DATA,
    monitor: stubMonitor,
    send: (text) => notifier.send(text),
    title: (s) => notifier.title(s),
    log,
  });
  watcher.baseline(runIds());
  log("watcher on", { monitor: stubMonitor.name });
  // Reviews run in the background; a parked run's controller is started just to read its conversation.
  every(10_000, "watch", async () => {
    for (const id of runIds()) {
      const s = readSummary(id);
      if (s) watcher.check(id, s, (path, init) => controller(id, path, init));
    }
  });
}
