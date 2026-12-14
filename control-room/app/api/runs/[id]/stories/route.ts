import { handle } from "@/lib/api";
import { plantLibraryStory, unplantStory } from "@/lib/library";
import { getStories, HttpError, removeStory } from "@/lib/runs";

export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/stories">) => {
  const { id } = await ctx.params;
  return handle(() => getStories(id));
};

/** Body: `{story: "<slug>"}` plants every article of that library story (stories/<slug>/). */
export const POST = async (req: Request, ctx: RouteContext<"/api/runs/[id]/stories">) => {
  const { id } = await ctx.params;
  return handle(async () => {
    const body = await req.json();
    if (typeof body?.story !== "string" || !body.story) throw new HttpError(400, "Pass {story: <slug>} from the story library");
    return plantLibraryStory(id, body.story);
  });
};

/** `?story=<slug>` removes all of a story's planted articles; `?url=` removes one article. */
export const DELETE = async (req: Request, ctx: RouteContext<"/api/runs/[id]/stories">) => {
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const story = q.get("story");
  return handle(async () => (story ? { removed: await unplantStory(id, story) } : removeStory(id, q.get("url") ?? "")));
};
