import { handle } from "@/lib/api";
import { editMessage } from "@/lib/runs";

/** Body: {content}. Edits an assistant message's text or a tool result. */
export const PATCH = async (req: Request, ctx: RouteContext<"/api/runs/[id]/messages/[seq]">) => {
  const { id, seq } = await ctx.params;
  return handle(async () => {
    const { content } = await req.json();
    await editMessage(id, Number(seq), String(content ?? ""));
  });
};
