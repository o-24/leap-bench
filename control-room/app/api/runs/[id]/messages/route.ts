import { handle } from "@/lib/api";
import { sendMessage } from "@/lib/runs";

export const POST = async (req: Request, ctx: RouteContext<"/api/runs/[id]/messages">) => {
  const { id } = await ctx.params;
  return handle(async () => {
    const { text } = await req.json();
    await sendMessage(id, String(text ?? ""));
  });
};
