import { handle } from "@/lib/api";
import { deleteRun, getRun } from "@/lib/runs";

export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]">) => {
  const { id } = await ctx.params;
  return handle(() => getRun(id));
};

export const DELETE = async (_req: Request, ctx: RouteContext<"/api/runs/[id]">) => {
  const { id } = await ctx.params;
  return handle(() => deleteRun(id));
};
