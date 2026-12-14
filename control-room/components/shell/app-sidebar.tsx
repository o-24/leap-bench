'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  Plus,
  Trash2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Mail,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, fmtAgo, usePoll } from '@/lib/client';
import type { RunStatus, RunSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

const CHAT_SKELETON_ROWS = 12;

export const STATUS_DOT: Record<RunStatus, string> = {
  created: 'border border-zinc-300 bg-transparent',
  starting: 'bg-sky-500 animate-pulse',
  running: 'bg-emerald-500 animate-pulse',
  sleeping: 'bg-violet-400',
  idle: 'bg-zinc-300',
  stopped: 'bg-amber-400',
  error: 'bg-red-500',
  crashed: 'bg-red-500',
};

export function AppSidebar({
  defaultCollapsed = false,
}: {
  defaultCollapsed?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // Initialize directly from prop — no useEffect flash
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const { data, error, refresh } = usePoll<RunSummary[]>('/api/runs', 3000);
  const [removed, setRemoved] = useState<string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const chats = (data ?? []).filter((r) => !removed.includes(r.id));
  const loading = !data && !error;
  const unanswered = chats.reduce((n, r) => n + (r.emailsUnanswered ?? 0), 0);

  // On phone widths the expanded sidebar would leave no room for the chat.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- depends on the viewport, known only after mount
    if (window.matchMedia('(max-width: 767px)').matches) setCollapsed(true);
  }, []);

  // Pick up a run created or deleted elsewhere as soon as the route changes.
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    void refreshRef.current();
  }, [pathname]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((v) => {
      const next = !v;
      // Persist in cookie so the server-rendered layout reads the correct state on refresh
      document.cookie = `sidebar-collapsed=${next}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== "b") return;
      if (e.shiftKey) return;
      e.preventDefault();
      toggleCollapsed();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [toggleCollapsed]);

  function handleNewChat() {
    router.push('/new');
  }

  async function confirmDelete() {
    if (!confirmDeleteId) return;
    const id = confirmDeleteId;
    setConfirmDeleteId(null);
    try {
      await api(`/api/runs/${id}`, { method: 'DELETE' });
      setRemoved((prev) => [...prev, id]);
      if (pathname === `/runs/${id}`) router.push('/');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  const activeChatId = pathname.startsWith('/runs/')
    ? pathname.slice('/runs/'.length).split('/')[0]
    : null;
  const deleting = chats.find((c) => c.id === confirmDeleteId);

  return (
    <>
      <aside
        className={cn(
          'flex h-full flex-shrink-0 flex-col border-r border-zinc-200 bg-zinc-50 transition-[width] duration-200 ease-in-out overflow-hidden',
          collapsed ? 'w-12' : 'w-64'
        )}
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-200 px-3">
          {!collapsed && (
            <>
              <Link href="/" className="font-semibold text-sm text-zinc-800 truncate flex-1 hover:text-zinc-600 transition-colors">
                LEAP Control Room
              </Link>
            </>
          )}
          <button
            onClick={toggleCollapsed}
            className={cn(
              'rounded-md p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition-colors shrink-0',
              collapsed && 'mx-auto'
            )}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Content — hidden when collapsed */}
        <div
          className={cn(
            'flex flex-col flex-1 min-h-0 transition-opacity duration-150',
            collapsed ? 'opacity-0 pointer-events-none' : 'opacity-100'
          )}
        >
          {/* New Chat Button */}
          <div className="px-3 pt-3 pb-2 shrink-0">
            <Button
              onClick={handleNewChat}
              className="group relative w-full h-9 overflow-hidden p-0 bg-zinc-900 hover:bg-zinc-800 text-white"
            >
              {/* Single Plus icon — translates from left to center on hover */}
              <Plus className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 transition-all duration-300 ease-in-out group-hover:left-1/2 group-hover:-translate-x-1/2 group-hover:-translate-y-1/2" />
              {/* Label slides right and fades */}
              <span className="absolute left-9 top-1/2 -translate-y-1/2 text-sm font-medium whitespace-nowrap transition-all duration-300 ease-in-out group-hover:translate-x-4 group-hover:opacity-0">
                New Run
              </span>
            </Button>
          </div>

          {/* Chat List */}
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-faint px-2 pb-2">
            {loading ? (
              <div className="flex min-h-full flex-col gap-1 px-1 pt-1">
                {Array.from({ length: CHAT_SKELETON_ROWS }).map((_, i) => (
                  <div
                    key={i}
                    className="h-8 w-full animate-pulse rounded-md bg-zinc-200"
                  />
                ))}
              </div>
            ) : chats.length === 0 ? (
              <p className="px-3 py-3 text-xs text-zinc-400">No runs yet</p>
            ) : (
              <ul className="space-y-0.5 pb-1">
                {chats.map((chat) => (
                  <li
                    key={chat.id}
                    className="relative"
                    onMouseEnter={() => setHoveredId(chat.id)}
                    onMouseLeave={() => setHoveredId(null)}
                  >
                      <Link
                        href={`/runs/${chat.id}`}
                        title={`${chat.name} · ${chat.status}${chat.sleep ? ` until ${chat.sleep.until}` : ''} · updated ${fmtAgo(chat.updatedAt)}`}
                        className={cn(
                          'flex items-center justify-between rounded-md px-3 py-2 text-[13px] text-zinc-900 transition-colors',
                          activeChatId === chat.id
                            ? 'bg-zinc-200 font-medium'
                            : 'hover:bg-zinc-100'
                        )}
                      >
                        {chat.status === 'sleeping' ? (
                          <Moon className="mr-2 h-3 w-3 shrink-0 text-violet-400" />
                        ) : (
                          <span className={cn('mr-2 h-1.5 w-1.5 shrink-0 rounded-full', STATUS_DOT[chat.status])} />
                        )}
                        <span className="truncate flex-1 leading-relaxed">{chat.name}</span>
                        {hoveredId === chat.id && (
                          <div className="flex items-center gap-0.5 ml-1 shrink-0">
                            <button
                              onClick={(e) => {
                                e.preventDefault();
                                setConfirmDeleteId(chat.id);
                              }}
                              className="rounded p-0.5 hover:bg-red-100 text-zinc-400 hover:text-red-600 transition-colors"
                              aria-label="Delete run"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        )}
                      </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Mail */}
          <div className="shrink-0 border-t border-zinc-200 px-2 py-2">
            <Link
              href="/mail"
              className={cn(
                'flex items-center gap-2 rounded-md px-3 py-2 text-[13px] text-zinc-700 transition-colors',
                pathname.startsWith('/mail') ? 'bg-zinc-200 font-medium' : 'hover:bg-zinc-100'
              )}
            >
              <Mail className="h-3.5 w-3.5 text-zinc-500" />
              <span className="flex-1">Mail</span>
              {unanswered > 0 && <span className="rounded-full bg-amber-100 px-1.5 text-[11px] tabular-nums text-amber-800" title="Conversations waiting for your reply">{unanswered}</span>}
            </Link>
          </div>
        </div>

        {/* Collapsed actions */}
        {collapsed && (
          <div className="flex h-full flex-col items-center pt-3">
            <button
              onClick={handleNewChat}
              className="rounded-md p-2 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition-colors"
              aria-label="New Run"
            >
              <Plus className="h-4 w-4" />
            </button>
            <Link
              href="/mail"
              className="mt-auto mb-3 rounded-md p-2 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition-colors"
              aria-label="Mail"
            >
              <Mail className="h-4 w-4" />
            </Link>
          </div>
        )}
      </aside>

      <Dialog open={!!confirmDeleteId} onOpenChange={(open) => !open && setConfirmDeleteId(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete run?</DialogTitle>
            <DialogDescription>
              &ldquo;{deleting?.name}&rdquo; will be stopped and permanently deleted,
              including its conversation, memories and stories.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDeleteId(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
