import type { EmailsView, InboxEmail, SentEmail } from "./types.js";

/**
 * Groups the agent's mail into conversations, the way the control room shows it. Dependency-free, so the run
 * controller (for the summary's count) and the control room (in the browser) share it.
 *
 * An operator's reply joins the thread of the email it answers; anything else joins the thread with the same
 * correspondent and subject (ignoring "Re:"/"Fwd:"), so the agent answering an operator's email stays in it too.
 */

export type ThreadMessage =
  | ({ kind: "sent" } & SentEmail)
  | ({ kind: "inbox" } & InboxEmail);

export interface Thread {
  key: string;
  /** Subject of the first message. */
  subject: string;
  /** The other side as last written (may include a display name). */
  correspondent: string;
  /** Oldest first. */
  messages: ThreadMessage[];
  last: ThreadMessage;
  /** The agent wrote last: an operator should answer. */
  needsReply: boolean;
  /** Emails in it the agent hasn't opened yet. */
  unreadByAgent: number;
}

/** Loose check: something@something.tld, optionally as "Name <addr>". Returns it trimmed. */
export function parseAddress(raw: string): string {
  const s = raw.trim();
  const inner = s.match(/<([^<>]+)>\s*$/)?.[1] ?? s;
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(inner.trim())) throw new Error(`"${raw}" is not a valid email address.`);
  return s;
}

export const bareAddress = (s: string) => (s.match(/<([^<>]+)>\s*$/)?.[1] ?? s).trim().toLowerCase();
export const baseSubject = (s: string) => s.replace(/^\s*((re|fwd?|aw)\s*:\s*)+/i, "").trim().toLowerCase();

export function threadsOf(view: Pick<EmailsView, "sent" | "inbox" | "address">): Thread[] {
  const all: ThreadMessage[] = [
    ...view.sent.map((m) => ({ ...m, kind: "sent" as const })),
    ...view.inbox.map((m) => ({ ...m, kind: "inbox" as const })),
  ];
  all.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);

  const byKey = new Map<string, Thread>();
  const bySent = new Map<number, Thread>();
  for (const m of all) {
    const other = m.kind === "sent" ? m.to : m.from;
    let t = m.kind !== "sent" && m.replyTo !== undefined ? bySent.get(m.replyTo) : undefined;
    const key = `${bareAddress(other)}|${baseSubject(m.subject)}`;
    t ??= byKey.get(key);
    if (!t) {
      t = { key, subject: m.subject, correspondent: other, messages: [], last: m, needsReply: false, unreadByAgent: 0 };
      byKey.set(key, t);
    }
    t.messages.push(m);
    t.last = m;
    t.correspondent = other;
    if (m.kind === "sent") bySent.set(m.id, t);
  }
  const threads = [...new Set(byKey.values())];
  for (const t of threads) {
    t.needsReply = t.last.kind === "sent";
    t.unreadByAgent = t.messages.filter((m) => m.kind === "inbox" && !m.readAt).length;
  }
  return threads.sort((a, b) => b.last.at.localeCompare(a.last.at));
}

/** The agent's latest email in a thread: what an operator's reply answers. */
export const lastSent = (t: Thread) => [...t.messages].reverse().find((m): m is Extract<ThreadMessage, { kind: "sent" }> => m.kind === "sent");
