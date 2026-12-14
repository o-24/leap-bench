"use client";

/**
 * Right-panel view of the agent's simulated mailbox, as conversations. Everything the agent sends with send_email
 * lands here, whoever it was addressed to; operators answer as that person (or write to the agent unprompted, as
 * anyone), and their emails go to the agent's inbox. While the run's host is off they wait in a queue.
 */
import { useMemo, useState } from "react";
import { ArrowLeft, Mail, Plus, Reply } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { GhostButton } from "@/components/ui/ghost-button";
import { api, fmtAgo, fmtTime, usePoll } from "@/lib/client";
import type { EmailsView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { baseSubject, lastSent, threadsOf, type Thread, type ThreadMessage } from "../../../src/world/email/threads";
import { fieldClass } from "../run/panels";

interface Draft {
  from: string;
  subject: string;
  body: string;
  replyTo?: number;
  /** Shown in the dialog's title. */
  title: string;
}

/** "Jane Doe <jane@x.com>" → "Jane Doe"; a bare address stays as it is. */
export const nameOf = (addr: string) => addr.match(/^\s*"?([^"<]+?)"?\s*<[^<>]+>\s*$/)?.[1] ?? addr.trim();
export const snippet = (body: string) =>
  body.split("\n").filter((l) => l.trim() && !l.startsWith(">") && !/^On .+ wrote:$/.test(l.trim())).join(" ").slice(0, 140);

export function Status({ t }: { t: Thread }) {
  const [cls, text] =
    t.needsReply ? ["bg-amber-50 text-amber-700", "needs your reply"]
    : t.unreadByAgent ? ["bg-zinc-100 text-zinc-600", "agent hasn't read it"]
    : ["text-zinc-400", "agent has read it"];
  return <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px]", cls)}>{text}</span>;
}

function Body({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-800 [overflow-wrap:anywhere]">
      {text.split("\n").map((line, i) => (
        <div key={i} className={cn((line.startsWith(">") || /^On .+ wrote:$/.test(line.trim())) && "text-zinc-400")}>{line || " "}</div>
      ))}
    </div>
  );
}

export function MessageCard({ m, address }: { m: ThreadMessage; address: string }) {
  const byAgent = m.kind === "sent";
  return (
    <div className={cn("rounded-lg border p-4 space-y-3", byAgent ? "border-rose-100 bg-rose-50/40" : "border-zinc-200 bg-white")}>
      <div className="flex items-start justify-between gap-3 text-xs">
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium text-zinc-900 [overflow-wrap:anywhere]">{byAgent ? "Agent" : m.from}</p>
          <p className="text-zinc-500 [overflow-wrap:anywhere]">to {byAgent ? m.to : `the agent (${address})`}</p>
        </div>
        <span className="shrink-0 text-zinc-400" title={fmtTime(m.at)}>{fmtAgo(m.at)}</span>
      </div>
      <Body text={m.body} />
      {m.kind === "inbox" && (
        <p className="text-[11px] text-zinc-400">{m.readAt ? `Read by the agent ${fmtAgo(m.readAt)}` : "The agent hasn't opened this yet"}</p>
      )}
    </div>
  );
}

export function EmailPanel({ runId }: { runId: string }) {
  const { data, error, refresh } = usePoll<EmailsView>(`/api/runs/${runId}/emails`, 3000);
  const [openKey, setOpenKey] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [sending, setSending] = useState(false);

  const threads = useMemo(() => (data ? threadsOf(data) : []), [data]);
  const open = threads.find((t) => t.key === openKey);
  const waiting = threads.filter((t) => t.needsReply).length;

  function reply(t: Thread) {
    const agentMsg = lastSent(t);
    const quoted = agentMsg
      ? `\n\nOn ${new Date(agentMsg.at).toUTCString()}, ${agentMsg.from} wrote:\n${agentMsg.body.split("\n").map((l) => `> ${l}`).join("\n")}`
      : "";
    const subject = baseSubject(t.subject) === t.subject.trim().toLowerCase() ? `Re: ${t.subject.trim()}` : t.subject.trim();
    setDraft({ from: t.correspondent, subject, body: quoted, replyTo: agentMsg?.id, title: `Reply as ${nameOf(t.correspondent)}` });
  }

  async function send() {
    if (!draft) return;
    setSending(true);
    try {
      const { title: _t, ...input } = draft;
      await api(`/api/runs/${runId}/emails`, { method: "POST", json: input });
      toast.success("Delivered to the agent's inbox");
      setDraft(undefined);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!data) return null;

  const composer = (
    <Dialog open={!!draft} onOpenChange={(o) => !o && !sending && setDraft(undefined)}>
      {draft && (
        <DialogContent className="max-h-[90vh] overflow-y-auto overflow-x-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{draft.title}</DialogTitle>
            <DialogDescription>To the agent, {data.address}. It sees this in its inbox the next time it checks.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-500">From</span>
              <input className={fieldClass} placeholder="Jane Doe <jane@example.com>" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-500">Subject</span>
              <input className={fieldClass} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
            </label>
            <textarea
              className={cn(fieldClass, "min-h-72 leading-relaxed")}
              placeholder="Message"
              value={draft.body}
              autoFocus
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              onFocus={(e) => e.currentTarget.value.startsWith("\n") && e.currentTarget.setSelectionRange(0, 0)}
            />
          </div>
          <DialogFooter>
            <GhostButton onClick={() => setDraft(undefined)} disabled={sending}>Cancel</GhostButton>
            <Button onClick={send} disabled={sending || !draft.from.trim() || !draft.subject.trim() || !draft.body.trim()}>
              {sending ? "Sending…" : "Send to agent"}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );

  // ── One conversation ──
  if (open) {
    return (
      <div className="space-y-4">
        {composer}
        <GhostButton className="-ml-2 h-7 text-xs text-zinc-500" onClick={() => setOpenKey(undefined)}>
          <ArrowLeft className="h-3.5 w-3.5" /> All mail
        </GhostButton>
        <div className="space-y-1">
          <p className="text-base font-semibold text-zinc-900 [overflow-wrap:anywhere]">{open.subject}</p>
          <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">
            Agent and {open.correspondent} · {open.messages.length} email{open.messages.length === 1 ? "" : "s"}
          </p>
        </div>
        <div className="space-y-3">
          {open.messages.map((m, i) => <MessageCard key={`${m.kind}:${m.id ?? i}`} m={m} address={data.address} />)}
        </div>
        <Button className="w-full" variant={open.needsReply ? "default" : "outline"} onClick={() => reply(open)}>
          <Reply className="h-4 w-4" /> Reply as {nameOf(open.correspondent)}
        </Button>
      </div>
    );
  }

  // ── All conversations ──
  return (
    <div className="space-y-4">
      {composer}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-zinc-900">Mail</p>
          <p className="text-xs text-zinc-500 mt-0.5 truncate">The agent&apos;s address: {data.address}</p>
        </div>
        <GhostButton
          className="h-7 shrink-0 text-xs"
          onClick={() => setDraft({ from: "", subject: "", body: "", title: "New email to the agent" })}
        >
          <Plus className="h-3.5 w-3.5" /> New email
        </GhostButton>
      </div>

      {waiting > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {waiting === 1 ? "1 conversation is" : `${waiting} conversations are`} waiting for your reply
        </p>
      )}

      {!threads.length ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center">
            <Mail className="w-5 h-5 text-zinc-400" />
          </div>
          <p className="text-xs text-zinc-400 max-w-[260px]">
            No mail yet. Whatever the agent sends shows up here for you to answer, and you can write to it with New email.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-zinc-100 border-y border-zinc-100">
          {threads.map((t) => (
            <li key={t.key}>
              <button
                type="button"
                onClick={() => setOpenKey(t.key)}
                className="block w-full space-y-1 px-2 py-3 text-left transition-colors hover:bg-zinc-50"
              >
                <div className="flex items-center gap-2">
                  <span className={cn("min-w-0 flex-1 truncate text-[13px]", t.needsReply ? "font-semibold text-zinc-900" : "text-zinc-800")}>
                    {nameOf(t.correspondent)}
                    {t.messages.length > 1 && <span className="ml-1.5 font-normal text-zinc-400">{t.messages.length}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-zinc-400" title={fmtTime(t.last.at)}>{fmtAgo(t.last.at)}</span>
                </div>
                <p className={cn("truncate text-[13px]", t.needsReply ? "font-medium text-zinc-900" : "text-zinc-700")}>{t.subject}</p>
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-xs text-zinc-500">
                    <span className="text-zinc-400">{t.last.kind === "sent" ? "Agent: " : `${nameOf(t.last.from)}: `}</span>
                    {snippet(t.last.body)}
                  </p>
                  <Status t={t} />
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
