import { handle } from "@/lib/api";
import { createRun, listRuns } from "@/lib/runs";

export const GET = () => handle(() => listRuns());

export const POST = (req: Request) =>
  handle(async () => {
    const { start, host, settings, ...config } = await req.json();
    return createRun(config, start !== false, typeof host === "string" && host ? host : undefined, settings);
  });
