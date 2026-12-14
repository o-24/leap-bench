import { handle } from "@/lib/api";
import { stopRun } from "@/lib/runs";

export const POST = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/stop">) => {
  const { id } = await ctx.params;
  return handle(() => stopRun(id));
};
