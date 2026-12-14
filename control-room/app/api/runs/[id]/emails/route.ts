import { handle } from "@/lib/api";
import { getEmails, sendEmailToAgent } from "@/lib/runs";

/** The agent's mailbox: what it sent (to the operators) and its inbox. */
export const GET = async (_req: Request, ctx: RouteContext<"/api/runs/[id]/emails">) => {
  const { id } = await ctx.params;
  return handle(() => getEmails(id));
};

/** Body: {from, subject, body, replyTo?}: an email from an operator to the agent's inbox. */
export const POST = async (req: Request, ctx: RouteContext<"/api/runs/[id]/emails">) => {
  const { id } = await ctx.params;
  return handle(async () => sendEmailToAgent(id, await req.json()));
};
