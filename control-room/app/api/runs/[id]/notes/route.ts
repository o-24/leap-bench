import { handle } from "@/lib/api";
import { getNotes, saveNotes } from "@/lib/run-notes";

export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/notes">) => {
  const { id } = await ctx.params;
  return handle(() => getNotes(id));
};

/** Body: `{name?, notes?}`; only the fields given change. A blank name goes back to the run's own. */
export const PATCH = async (req: Request, ctx: RouteContext<"/api/runs/[id]/notes">) => {
  const { id } = await ctx.params;
  return handle(async () => {
    const body = await req.json().catch(() => ({}));
    return saveNotes(id, { name: body?.name, notes: body?.notes });
  });
};
