import { handle } from "@/lib/api";
import { allEmails } from "@/lib/runs";

/** Every run's mailbox (runs with no mail left out), for the mail inspector. */
export const GET = async () => handle(() => allEmails());
