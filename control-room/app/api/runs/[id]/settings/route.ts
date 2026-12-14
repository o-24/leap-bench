import { handle } from "@/lib/api";
import { getRunSettings, saveRunSettings } from "@/lib/runs";

export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/settings">) => {
  const { id } = await ctx.params;
  return handle(() => getRunSettings(id));
};

/** Body: `{KEY: value, …}`, the run's complete set of overrides; blank values are dropped. */
export const PUT = async (req: Request, ctx: RouteContext<"/api/runs/[id]/settings">) => {
  const { id } = await ctx.params;
  return handle(async () => saveRunSettings(id, await req.json()));
};
