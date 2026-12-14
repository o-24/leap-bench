import { handle } from "@/lib/api";
import { getMemories } from "@/lib/runs";

export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/memories">) => {
  const { id } = await ctx.params;
  return handle(() => getMemories(id));
};
