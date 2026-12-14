// The agent's mailbox as the email tools, the run controller and the control room see it.


/** One email in the agent's simulated mailbox (src/world/email/store.ts). */
export interface EmailMessage {
  id: number;
  from: string;
  to: string;
  subject: string;
  body: string;
  /** When it was sent (by the agent) or arrived (in its inbox). */
  at: string;
}

export interface InboxEmail extends EmailMessage {
  /** When the agent opened it with read_email. */
  readAt?: string;
  /** The sent email it answers. */
  replyTo?: number;
}

export interface SentEmail extends EmailMessage {
  /** Inbox ids of the operators' replies to it. */
  replies: number[];
}

/** The agent's mailbox as the operators see it: what it sent (to them) and what it has been sent. */
export interface EmailsView {
  /** The agent's own address. */
  address: string;
  sent: SentEmail[];
  inbox: InboxEmail[];
}
