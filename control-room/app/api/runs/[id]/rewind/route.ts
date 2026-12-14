import { handle } from "@/lib/api";
import { rewindRun } from "@/lib/runs";

/** Body: {seq}. Makes message `seq` the last one and restores memories and blog to that point. */
export const POST = async (req: Request, ctx: RouteContext<"/api/runs/[id]/rewind">) => {
  const { id } = await ctx.params;
  return handle(async () => {
    const { seq } = await req.json();
    return rewindRun(id, Number(seq));
  });
};
