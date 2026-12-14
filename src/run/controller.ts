/**
 * Run controller: runs inside one run's container and is the only thing that opens that run's DBs.
 *
 *   control room ──HTTP──▶ host daemon (host/) ──HTTP──▶ run controller (this) ──spawns──▶ src/run/runner.ts
 *
 * Serves the run's API over HTTP (bearer token), spawns and supervises the runner process, keeps summary.json
 * up to date for the host daemon, and exits after a while with nothing to do (no runner, no requests); the
 * host daemon starts the container again on the next request.
 *
 * Parking: when the agent goes to sleep for longer than LEAP_PARK_MIN_SLEEP_MS (default 2 min), the controller
 * stops the runner, marks the run "parked" and exits once nobody has used it for 30 s, so the container stops.
 * The host daemon starts the container again shortly before the wake time (or on any request); a controller
 * that starts on a parked run whose wake time is near restarts the runner, which sleeps out the rest.
 *
 * Requests with `x-leap-background: 1` (the host daemon's notifier and watcher polls) don't count as use.
 *
 * Env: LEAP_RUN_DIR (the run's folder, named after the run id), LEAP_CONTROLLER_TOKEN, PORT (default 8080),
 * LEAP_CONTROLLER_IDLE_MS (default 10 min; 0 = never exit), LEAP_CONTROLLER_BIND (default 0.0.0.0, for Docker's
 * port mapping; the host daemon's process mode sets 127.0.0.1), LEAP_PARK_MIN_SLEEP_MS,
 * LEAP_UNPARK_LEAD_MS. The runner's own settings come from the .env in the app folder.
 */
import { HttpError, Run, UNPARK_LEAD_MS } from "./ops.js";

const dir = process.env.LEAP_RUN_DIR;
if (!dir) {
  console.error("LEAP_RUN_DIR is not set");
  process.exit(2);
}
const token = process.env.LEAP_CONTROLLER_TOKEN ?? "";
const port = Number(process.env.PORT || 8080);
const idleMs = Number(process.env.LEAP_CONTROLLER_IDLE_MS ?? 600_000);
/** A parked run's controller exits after this long without use. */
const PARKED_IDLE_MS = 30_000;

const run = new Run(dir);
run.forgetStalePid();
let lastRequest = Date.now();

const log = (msg: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...fields }));

type Handler = (req: Request, url: URL, params: string[]) => unknown | Promise<unknown>;
const json = async (req: Request) => (await req.json().catch(() => ({}))) as Record<string, any>;

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/health$/, () => ({ ok: true, created: run.exists(), runnerAlive: run.runnerAlive() })],
  ["POST", /^\/init$/, async (req) => {
    const { start, ...config } = await json(req);
    return run.init(config as any, start !== false);
  }],
  ["GET", /^\/run$/, () => run.detail()],
  ["GET", /^\/summary$/, () => run.summary()],
  ["POST", /^\/start$/, () => run.start()],
  ["POST", /^\/stop$/, () => run.stop()],
  ["POST", /^\/wake$/, () => run.wake()],
  ["POST", /^\/messages$/, async (req) => run.send(String((await json(req)).text ?? ""))],
  ["PATCH", /^\/messages\/(\d+)$/, async (req, _u, [seq]) => run.edit(Number(seq), String((await json(req)).content ?? ""))],
  ["POST", /^\/rewind$/, async (req) => run.rewind(Number((await json(req)).seq))],
  ["GET", /^\/timeline$/, (_r, u) =>
    run.timeline(Number(u.searchParams.get("msgAfter")) || 0, Number(u.searchParams.get("evAfter")) || 0, u.searchParams.get("rev") ?? "")],
  ["GET", /^\/memories$/, () => run.memories()],
  ["GET", /^\/emails$/, () => run.emails()],
  ["POST", /^\/emails$/, async (req) => run.deliverEmail((await json(req)) as any)],
  ["GET", /^\/stories$/, () => run.stories()],
  ["POST", /^\/stories$/, async (req) => {
    const body = await req.json();
    return run.plant(Array.isArray(body) ? body : [body]);
  }],
  ["DELETE", /^\/stories$/, (_r, u) => run.removeStory(u.searchParams.get("url") ?? "")],
];

Bun.serve({
  port,
  hostname: process.env.LEAP_CONTROLLER_BIND?.trim() || "0.0.0.0",
  idleTimeout: 60,
  async fetch(req) {
    if (req.headers.get("x-leap-background") !== "1") lastRequest = Date.now();
    const url = new URL(req.url);
    if (token && req.headers.get("authorization") !== `Bearer ${token}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
    for (const [method, re, handler] of routes) {
      const m = url.pathname.match(re);
      if (!m || req.method !== method) continue;
      try {
        const out = await handler(req, url, m.slice(1));
        if (req.method !== "GET") snapshot();
        return Response.json(out ?? { ok: true });
      } catch (e) {
        if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
        log("request failed", { path: url.pathname, error: e instanceof Error ? e.stack : String(e) });
        return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
      }
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  },
});
log("controller listening", { port, dir, idleMs });

let lastSnapshot = "";
function snapshot() {
  try {
    const s = run.snapshot();
    if (s) lastSnapshot = s.updatedAt + s.status + s.toolCalls + s.pending;
  } catch (e) {
    log("snapshot failed", { error: String(e) });
  }
}

/** Restart the runner of a parked run whose wake time is near. */
function unparkIfDue() {
  const until = run.parkedUntil();
  if (until !== undefined && until - Date.now() <= UNPARK_LEAD_MS && run.unpark()) {
    log("unparked", { until: new Date(until).toISOString() });
    snapshot();
  }
}

// Keep summary.json fresh while the run changes, park a long sleep, and exit when there is nothing left to do.
unparkIfDue();
snapshot();
let ticking = false;
setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    unparkIfDue();
    if (await run.park()) log("parked", { until: new Date(run.parkedUntil()!).toISOString() });
    const s = run.exists() ? run.summary() : undefined;
    if (s && s.updatedAt + s.status + s.toolCalls + s.pending !== lastSnapshot) snapshot();
    const limit = run.isParked() ? Math.min(idleMs, PARKED_IDLE_MS) : idleMs;
    if (idleMs > 0 && Date.now() - lastRequest > limit && !run.runnerAlive()) {
      log(run.isParked() ? "parked, exiting" : "idle, exiting");
      snapshot();
      process.exit(0);
    }
  } catch (e) {
    log("tick failed", { error: String(e) });
  } finally {
    ticking = false;
  }
}, 2000);

// `docker stop`: let the runner save its state (a sleep in progress continues on the next start), then exit.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    log(`received ${sig}`);
    try {
      // Not the operator's Stop: the run should carry on when the container or host comes back.
      await run.pause({ interrupted: true });
    } catch {}
    snapshot();
    process.exit(0);
  });
}
