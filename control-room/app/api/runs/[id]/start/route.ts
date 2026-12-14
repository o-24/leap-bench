import { handle } from "@/lib/api";
import { startRun } from "@/lib/runs";

export const POST = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/start">) => {
  const { id } = await ctx.params;
  return handle(() => startRun(id));
};
