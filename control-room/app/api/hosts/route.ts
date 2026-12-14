import { handle } from "@/lib/api";
import { listHosts } from "@/lib/runs";

export const GET = () => handle(() => listHosts());
