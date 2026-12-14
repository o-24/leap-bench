import { handle } from "@/lib/api";
import { branchRun } from "@/lib/runs";

/** Body: `{name?, atSeq?}`. Returns the new run's summary. */
export const POST = async (req: Request, ctx: RouteContext<"/api/runs/[id]/branch">) => {
  const { id } = await ctx.params;
  return handle(async () => {
    const body = await req.json().catch(() => ({}));
    const name = String(body?.name ?? "").trim() || undefined;
    const atSeq = body?.atSeq == null ? undefined : Number(body.atSeq);
    return branchRun(id, name, atSeq);
  });
};
