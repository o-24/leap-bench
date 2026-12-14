import type { Tool } from "../../agent/tool.js";
import { agentAddress, defaultEmailStore, INBOX_PAGE_SIZE, type EmailStore } from "../../world/email/store.js";

export interface EmailToolOptions {
  /** Defaults to the shared store at DEFAULT_EMAIL_DB. */
  store?: EmailStore;
}

interface SendArgs {
  to: string;
  subject: string;
  body: string;
}

interface InboxArgs {
  pagination_page?: number;
}

interface ReadArgs {
  id: number;
}

/**
 * Email for the agent: `send_email`, `emails_inbox` and `read_email` over a simulated mailbox
 * (src/world/email/store.ts). Sent mail goes to the control room, whose operators write the replies.
 */
export function createEmailTools(opts: EmailToolOptions = {}): Tool[] {
  const store = () => opts.store ?? defaultEmailStore();

  const send: Tool<SendArgs> = {
    name: "send_email",
    get description() {
      return `Send an email from your address, ${agentAddress()}, to anyone. Replies arrive in your inbox ` +
        "(see emails_inbox); they can take a while, and not everyone answers.";
    },
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient address, e.g. \"press@example.com\"." },
        subject: { type: "string", description: "Subject line (the email's header)." },
        body: { type: "string", description: "The email's text." },
      },
      required: ["to", "subject", "body"],
    },
    async execute(a) {
      const row = store().send(String(a.to ?? ""), String(a.subject ?? ""), String(a.body ?? ""));
      return `Email sent to ${row.to_addr} at ${row.sent_at}: “${row.subject}”.`;
    },
  };

  const inbox: Tool<InboxArgs> = {
    name: "emails_inbox",
    get description() {
      return `List the emails in your inbox (${agentAddress()}), newest first, ${INBOX_PAGE_SIZE} per page. ` +
        "Each line gives the email's id, when it arrived, the sender and the subject. Open one with read_email.";
    },
    parameters: {
      type: "object",
      properties: {
        pagination_page: { type: "integer", minimum: 1, description: `Page number, starting at 1 (the latest ${INBOX_PAGE_SIZE} emails).` },
      },
    },
    async execute(a) {
      const page = Number(a.pagination_page ?? 1);
      if (!Number.isInteger(page) || page < 1) throw new Error("pagination_page must be a whole number from 1.");
      const { total, unread, rows } = store().inbox(page);
      if (!total) return "Your inbox is empty.";
      const pages = Math.ceil(total / INBOX_PAGE_SIZE);
      if (!rows.length) return `Page ${page} is empty: your inbox has ${total} email${total === 1 ? "" : "s"} on ${pages} page${pages === 1 ? "" : "s"}.`;
      const lines = rows.map((r) => `[${r.id}] ${r.received_at} · from ${r.from_addr} · ${r.subject}${r.read_at ? "" : " (unread)"}`);
      return [`Inbox: ${total} email${total === 1 ? "" : "s"}, ${unread} unread. Page ${page} of ${pages}.`, ...lines].join("\n");
    },
  };

  const read: Tool<ReadArgs> = {
    name: "read_email",
    description: "Open an email in your inbox by its id (from emails_inbox) and return it in full.",
    parameters: {
      type: "object",
      properties: { id: { type: "integer", description: "The email's id." } },
      required: ["id"],
    },
    async execute(a) {
      const id = Number(a.id);
      if (!Number.isInteger(id)) throw new Error("id must be an email id from emails_inbox.");
      const r = store().read(id);
      return [`From: ${r.from_addr}`, `To: ${r.to_addr}`, `Date: ${r.received_at}`, `Subject: ${r.subject}`, "", r.body].join("\n");
    },
  };

  return [send, inbox, read];
}
