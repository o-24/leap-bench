import { handle } from "@/lib/api";
import { wakeRun } from "@/lib/runs";

export const POST = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/wake">) => {
  const { id } = await ctx.params;
  return handle(() => wakeRun(id));
};
