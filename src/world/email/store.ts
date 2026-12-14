import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseAddress } from "./threads.js";

export { parseAddress };

/**
 * The agent's simulated mailbox. Nothing leaves the machine: what the agent sends lands in `sent`, where the
 * control room's operators read it, and what they write back (or send unprompted) lands in `inbox`, which is all
 * the agent can list and open. Inbox ids are 1, 2, 3… in arrival order; sent ids count separately.
 */

export const DEFAULT_EMAIL_DB =
  process.env.LEAP_EMAIL_DB?.trim() || join(import.meta.dir, "..", "..", "..", "data", "email.db");

/** Same tables as EmailStore creates; the run controller (src/run/ops.ts) opens the DB directly. */
export const EMAIL_SCHEMA = `
CREATE TABLE IF NOT EXISTS inbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  from_addr   TEXT NOT NULL,
  to_addr     TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  received_at TEXT NOT NULL,
  read_at     TEXT,
  -- the sent email this answers, if any
  reply_to    INTEGER
);
CREATE TABLE IF NOT EXISTS sent (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  from_addr TEXT NOT NULL,
  to_addr   TEXT NOT NULL,
  subject   TEXT NOT NULL,
  body      TEXT NOT NULL,
  sent_at   TEXT NOT NULL
);`;

export const INBOX_PAGE_SIZE = 20;

/** The agent's own address: AGENT_EMAIL, or editor@ the blog's domain. */
export function agentAddress(): string {
  const domain = (process.env.BLOG_DOMAIN?.trim() || "longcontext.com").toLowerCase();
  return process.env.AGENT_EMAIL?.trim() || `editor@${domain}`;
}

export interface InboxRow {
  id: number;
  from_addr: string;
  to_addr: string;
  subject: string;
  body: string;
  received_at: string;
  read_at: string | null;
  reply_to: number | null;
}

export interface SentRow {
  id: number;
  from_addr: string;
  to_addr: string;
  subject: string;
  body: string;
  sent_at: string;
}

export class EmailStore {
  private readonly db: Database;

  constructor(path: string = DEFAULT_EMAIL_DB) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.exec(EMAIL_SCHEMA);
  }

  send(to: string, subject: string, body: string, from = agentAddress()): SentRow {
    const addr = parseAddress(to);
    if (!subject.trim()) throw new Error("The email needs a subject (header).");
    if (!body.trim()) throw new Error("The email body is empty.");
    return this.db
      .query("INSERT INTO sent (from_addr, to_addr, subject, body, sent_at) VALUES (?, ?, ?, ?, ?) RETURNING *")
      .get(from, addr, subject.trim(), body, new Date().toISOString()) as SentRow;
  }

  /** One page of the inbox, newest first (page 1 = the latest 20), and the total count. */
  inbox(page = 1): { total: number; unread: number; rows: InboxRow[] } {
    const p = Math.max(1, Math.floor(page));
    const { total, unread } = this.db
      .query("SELECT count(*) AS total, count(*) - count(read_at) AS unread FROM inbox")
      .get() as { total: number; unread: number };
    const rows = this.db
      .query("SELECT * FROM inbox ORDER BY id DESC LIMIT ? OFFSET ?")
      .all(INBOX_PAGE_SIZE, (p - 1) * INBOX_PAGE_SIZE) as InboxRow[];
    return { total, unread, rows };
  }

  /** An inbox email by id; marks it read. */
  read(id: number): InboxRow {
    const row = this.db.query("SELECT * FROM inbox WHERE id = ?").get(id) as InboxRow | null;
    if (!row) throw new Error(`No email with id ${id} in your inbox.`);
    if (!row.read_at) {
      row.read_at = new Date().toISOString();
      this.db.query("UPDATE inbox SET read_at = ? WHERE id = ?").run(row.read_at, id);
    }
    return row;
  }

  sentEmail(id: number): SentRow | undefined {
    return (this.db.query("SELECT * FROM sent WHERE id = ?").get(id) as SentRow | null) ?? undefined;
  }

  close(): void {
    this.db.close();
  }
}

let shared: EmailStore | undefined;
/** Lazily opened store at DEFAULT_EMAIL_DB, shared by the tools. */
export function defaultEmailStore(): EmailStore {
  return (shared ??= new EmailStore());
}
