import { handle } from "@/lib/api";
import { getTimeline } from "@/lib/runs";

export const GET = async (req: Request, ctx: RouteContext<"/api/runs/[id]/timeline">) => {
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  return handle(() => getTimeline(id, Number(q.get("msgAfter")) || 0, Number(q.get("evAfter")) || 0, q.get("rev") ?? ""));
};
