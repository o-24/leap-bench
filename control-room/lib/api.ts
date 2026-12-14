import "server-only";
import { connection } from "next/server";
import { HttpError } from "./runs";

/** Wrap a route handler body: runs at request time, maps HttpError to its status and anything else to 500. */
export async function handle(fn: () => unknown | Promise<unknown>): Promise<Response> {
  await connection();
  try {
    const out = await fn();
    return Response.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
    console.error(e);
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
