"use client";

/**
 * The control room for one run: the conversation with the agent on the left (tool calls, edits, rewinds,
 * the composer and run controls) and a resizable panel on the right for the run's setup, memories, story
 * URLs and runner log.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  AlarmClock,
  ArrowLeft,
  ArrowUp,
  Brain,
  CopyPlus,
  FileText,
  GitBranch,
  House,
  Info,
  Layers,
  Mail,
  Moon,
  Newspaper,
  NotebookPen,
  PanelRight,
  Play,
  Plus,
  ScrollText,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { api, usePoll } from "@/lib/client";
import type { RunDetail, RunEvent, Timeline, TimelineMessage } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GhostButton } from "@/components/ui/ghost-button";
import { AnimatedWrapper, type Direction } from "../shared/animated-wrapper";
import {
  AgentText,
  ReasoningChip,
  Marker,
  OrphanResult,
  SystemChip,
  ToolGroup,
  UserBubble,
  type MessageActions,
} from "./messages";
import { EmailPanel } from "../mail/email-panel";
import { HEADER, LogPanel, MemoriesPanel, PlantStoryDialog, RunPanel, StatusPill, StoriesPanel } from "./panels";
import { RunSettingsSection } from "./run-settings-panel";
import { NotesPanel, RunName } from "./run-notes";
import { RunPageLoadingShell } from "./run-page-loading-shell";
import { SettingsMenu, type SettingsAction } from "../shell/settings-menu";
import { buildItems, duration, isLive, toBlocks, utc, type ChatView } from "./timeline";

type RightView = "run" | "notes" | "memories" | "stories" | "email" | "log";
const RIGHT_VIEW_ORDER: Record<RightView, number> = { notes: 0, memories: 1, stories: 2, email: 3, log: 4, run: 5 };
const RIGHT_VIEW_TITLE: Record<RightView, string> = { run: "Run", notes: "Notes", memories: "Memories", stories: "Stories", email: "Mail", log: "Log" };

const VIEW_KEY = "leap.chatView";
const PANEL_KEY = "leap.runPanel";

/** Tail the run's conversation and event log; reload everything when an edit or rewind changed history. */
function useTimeline(runId: string, fast: boolean) {
  const [state, setState] = useState<{ messages: TimelineMessage[]; events: RunEvent[]; loaded: boolean; error?: string }>({ messages: [], events: [], loaded: false });
  const cursor = useRef({ rev: "", msg: 0, ev: 0 });
  const busy = useRef(false);
  const loaded = useRef(false);

  const pull = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const c = cursor.current;
      const t = await api<Timeline>(`/api/runs/${runId}/timeline?msgAfter=${c.msg}&evAfter=${c.ev}&rev=${encodeURIComponent(c.rev)}`);
      const lastMsg = t.messages.at(-1)?.seq;
      const lastEv = t.events.at(-1)?.seq;
      cursor.current = { rev: t.rev, msg: lastMsg ?? (t.reset ? 0 : c.msg), ev: lastEv ?? (t.reset ? 0 : c.ev) };
      const first = !loaded.current;
      loaded.current = true;
      if (t.reset) setState({ messages: t.messages, events: t.events, loaded: true });
      else if (t.messages.length || t.events.length || first) setState((p) => ({ messages: [...p.messages, ...t.messages], events: [...p.events, ...t.events], loaded: true }));
      else setState((p) => (p.error ? { ...p, error: undefined } : p));
    } catch (e) {
      setState((p) => ({ ...p, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      busy.current = false;
    }
  }, [runId]);

  useEffect(() => {
    void pull();
    const t = setInterval(pull, fast ? 1000 : 4000);
    return () => clearInterval(t);
  }, [pull, fast]);

  return { ...state, pull };
}

export function ControlRoomScreen() {
  const { id } = useParams<{ id: string }>();
  // Keyed by run, so switching runs in the sidebar starts from a clean timeline.
  return <RunLoader key={id} id={id} />;
}

function RunLoader({ id }: { id: string }) {
  const router = useRouter();
  const { data: run, error, refresh } = usePoll<RunDetail>(`/api/runs/${id}`, 2000);

  if (!run) {
    if (!error) return <RunPageLoadingShell />;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-zinc-400">
        <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center">
          <FileText className="w-5 h-5 text-zinc-400" />
        </div>
        <div>
          <p className="text-sm font-medium text-zinc-500">Couldn't open this run</p>
          <p className="text-xs mt-1 text-zinc-400 max-w-[280px]">{error}</p>
        </div>
        <GhostButton onClick={() => router.push("/")}>
          <House className="h-3.5 w-3.5" /> Home
        </GhostButton>
      </div>
    );
  }
  return <RunRoom run={run} refreshRun={refresh} />;
}

function RunRoom({ run, refreshRun }: { run: RunDetail; refreshRun: () => Promise<void> }) {
  const router = useRouter();
  const id = run.id;
  const live = isLive(run);
  const timeline = useTimeline(id, (live && run.status !== "sleeping") || run.pending > 0);
  const { messages, events } = timeline;

  // ── Per-viewer preferences ─────────────────────────────────────────────────

  const [view, setViewState] = useState<ChatView>("simple");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [rightView, setRightView] = useState<RightView>("notes");
  const [rightViewDirection, setRightViewDirection] = useState<Direction>("forward");
  useEffect(() => {
    try {
      /* eslint-disable react-hooks/set-state-in-effect -- restoring per-viewer preferences after mount */
      if (localStorage.getItem(VIEW_KEY) === "lowlevel") setViewState("lowlevel");
      const panel = localStorage.getItem(PANEL_KEY) as RightView | null;
      if (panel && panel in RIGHT_VIEW_ORDER) {
        setRightView(panel);
        setSidebarOpen(true);
      }
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {}
  }, []);
  const remember = (key: string, value: string | null) => {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {}
  };
  const setView = (v: ChatView) => {
    setViewState(v);
    remember(VIEW_KEY, v);
  };

  // ── Right panel ────────────────────────────────────────────────────────────

  const [leftWidthPct, setLeftWidthPct] = useState(58);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [memoryPath, setMemoryPath] = useState<string>();
  const [storiesRefresh, setStoriesRefresh] = useState(0);
  const [plantOpen, setPlantOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const switchRightView = useCallback((next: RightView) => {
    setRightView((prev) => {
      setRightViewDirection(RIGHT_VIEW_ORDER[next] > RIGHT_VIEW_ORDER[prev] ? "forward" : "backward");
      return next;
    });
    remember(PANEL_KEY, next);
  }, []);

  /** Opens the side panel on a view (desktop + mobile). */
  const revealPanel = useCallback((next?: RightView) => {
    if (next) switchRightView(next);
    setSidebarOpen(true);
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches) {
      setMobilePanelOpen(true);
    }
  }, [switchRightView]);

  const openSidebar = () => {
    remember(PANEL_KEY, rightView);
    revealPanel();
  };
  const closeSidebar = () => {
    setSidebarOpen(false);
    remember(PANEL_KEY, null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== "b") return;
      if (!e.shiftKey) return;
      e.preventDefault();
      const desktop = window.matchMedia("(min-width: 768px)").matches;
      if (desktop) {
        setSidebarOpen((open) => !open);
      } else {
        setMobilePanelOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    setIsResizing(true);
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setLeftWidthPct(Math.min(72, Math.max(28, pct)));
    };
    const onUp = () => {
      dragging.current = false;
      setIsResizing(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  // ── Run controls ───────────────────────────────────────────────────────────

  const changed = useCallback(() => {
    void refreshRun();
    void timeline.pull();
  }, [refreshRun, timeline]);

  const act = useCallback(async (path: string, method = "POST") => {
    try {
      await api(`/api/runs/${id}${path}`, { method });
      changed();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, [id, changed]);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmControl, setConfirmControl] = useState<"stop" | "wake">();
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The branch dialog: open with `{}` for the whole run, or at a message. */
  const [branchAt, setBranchAt] = useState<{ m?: TimelineMessage }>();
  const controls = {
    start: () => void act("/start"),
    stop: () => void act("/stop"),
    wake: () => void act("/wake").then((ok) => ok && toast.success("Waking the agent…")),
    duplicate: () => router.push(`/new?from=${encodeURIComponent(id)}`),
    branch: () => setBranchAt({}),
    askDelete: () => setConfirmDelete(true),
  };

  const menuActions: SettingsAction[] = [
    ...(!live ? [{ key: "start", label: run.status === "created" ? "Start run" : "Resume run", icon: <Play className="h-3.5 w-3.5 text-zinc-400" />, onClick: controls.start }] : []),
    ...(run.status === "sleeping" ? [{ key: "wake", label: "Wake up now", icon: <AlarmClock className="h-3.5 w-3.5 text-zinc-400" />, onClick: () => setConfirmControl("wake") }] : []),
    ...(live ? [{ key: "stop", label: "Stop run", icon: <Square className="h-3.5 w-3.5 text-zinc-400" />, onClick: () => setConfirmControl("stop") }] : []),
    { key: "branch", label: "Branch off", icon: <GitBranch className="h-3.5 w-3.5 text-zinc-400" />, onClick: controls.branch, divider: true },
    { key: "duplicate", label: "Copy setup to a new run", icon: <CopyPlus className="h-3.5 w-3.5 text-zinc-400" />, onClick: controls.duplicate },
    { key: "plant", label: "Plant story", icon: <Newspaper className="h-3.5 w-3.5 text-zinc-400" />, onClick: () => setPlantOpen(true) },
    { key: "settings", label: "Run settings", icon: <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />, onClick: () => setSettingsOpen(true) },
    {
      key: "view",
      label: view === "lowlevel" ? "Low-level view: on" : "Low-level view: off",
      icon: <Layers className={cn("h-3.5 w-3.5", view === "lowlevel" ? "text-amber-500" : "text-zinc-400")} />,
      onClick: () => setView(view === "lowlevel" ? "simple" : "lowlevel"),
      keepOpen: true,
      divider: true,
    },
    { key: "delete", label: "Delete run", icon: <Trash2 className="h-3.5 w-3.5" />, onClick: controls.askDelete, danger: true, divider: true },
  ];

  async function deleteRun() {
    setConfirmDelete(false);
    if (await act("", "DELETE")) router.push("/");
  }

  // ── Conversation ───────────────────────────────────────────────────────────

  const items = useMemo(() => buildItems(messages, events), [messages, events]);
  const blocks = useMemo(() => toBlocks(items, view), [items, view]);
  const hasPendingCall = blocks.some((b) => b.kind === "tools" && b.calls.some((c) => !c.result));

  const [inputText, setInputText] = useState("");
  const [sending, setSending] = useState(false);
  const [showActionMenu, setShowActionMenu] = useState(false);
  const [rewindTo, setRewindTo] = useState<TimelineMessage>();
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    const element = messagesContainerRef.current;
    if (!element) return;
    const onScroll = () => {
      followRef.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 120;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const element = messagesContainerRef.current;
    if (followRef.current && element) element.scrollTop = element.scrollHeight;
  }, [blocks, timeline.loaded, run.status]);

  const resizeComposer = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  };

  const handleSend = async () => {
    const text = inputText;
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await api(`/api/runs/${id}/messages`, { method: "POST", json: { text } });
      setInputText("");
      followRef.current = true;
      requestAnimationFrame(resizeComposer);
      changed();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
    resizeComposer();
  };

  async function rewind() {
    if (!rewindTo) return;
    // Rewinding to one of the operator's own messages removes it too and puts its text back in the composer.
    const own = rewindTo.message.role === "user";
    const seq = own ? (messages.filter((m) => m.seq < rewindTo.seq).at(-1)?.seq ?? 0) : rewindTo.seq;
    try {
      const { removed } = await api<{ removed: number }>(`/api/runs/${id}/rewind`, { method: "POST", json: { seq } });
      if (own) {
        setInputText(rewindTo.message.content ?? "");
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          resizeComposer();
          el?.focus();
          el?.setSelectionRange(el.value.length, el.value.length);
        });
        toast.success(`Rewound: ${removed} message${removed === 1 ? "" : "s"} removed. Edit and send your message to continue.`);
      } else {
        toast.success(`Rewound: ${removed} message${removed === 1 ? "" : "s"} removed. Press Resume to continue.`);
      }
      changed();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRewindTo(undefined);
    }
  }

  const actions: MessageActions = {
    run,
    live,
    view,
    edit: async (seq, content) => {
      await api(`/api/runs/${id}/messages/${seq}`, { method: "PATCH", json: { content } });
      changed();
    },
    askRewind: setRewindTo,
    askBranch: (m) => setBranchAt({ m }),
    openPanel: (next, path) => {
      if (path) setMemoryPath(path);
      revealPanel(next);
    },
  };

  const later = rewindTo ? messages.filter((m) => m.seq > rewindTo.seq).length : 0;
  const rewindOwn = rewindTo?.message.role === "user";
  const rewindReruns = rewindTo?.message.role === "assistant" && !!rewindTo.message.tool_calls?.length;

  const startLabel = run.status === "created" ? "Start" : "Resume";
  const needsResume = !live && (run.status !== "idle" || hasPendingCall);
  const showStatusRow = !showActionMenu && (!!run.sleep || run.pending > 0 || needsResume);

  // ── Right panel content ────────────────────────────────────────────────────

  const renderRightPanelContent = (viewport: "desktop" | "mobile") => (
    <div
      className={cn(
        "flex-1 overflow-y-auto scrollbar-faint select-text",
        viewport === "desktop" ? "px-6 py-6" : "h-full px-4 py-4"
      )}
    >
      {rightView === "run" && <RunPanel run={run} />}
      {rightView === "notes" && <NotesPanel runId={id} />}
      {rightView === "memories" && <MemoriesPanel runId={id} selected={memoryPath} onSelect={setMemoryPath} />}
      {rightView === "stories" && <StoriesPanel runId={id} events={events} refreshKey={storiesRefresh} onPlant={() => setPlantOpen(true)} />}
      {rightView === "email" && <EmailPanel runId={id} />}
      {rightView === "log" && <LogPanel />}
    </div>
  );

  const tabs: { key: RightView; icon: React.ReactNode; count?: number }[] = [
    { key: "notes", icon: <NotebookPen className="w-3.5 h-3.5 shrink-0" /> },
    { key: "memories", icon: <Brain className="w-3.5 h-3.5 shrink-0" />, count: run.memories },
    { key: "stories", icon: <Newspaper className="w-3.5 h-3.5 shrink-0" />, count: run.stories },
    { key: "email", icon: <Mail className="w-3.5 h-3.5 shrink-0" />, count: run.emailsUnanswered || undefined },
    { key: "log", icon: <ScrollText className="w-3.5 h-3.5 shrink-0" /> },
    { key: "run", icon: <Info className="w-3.5 h-3.5 shrink-0" /> },
  ];

  const renderTabs = () => (
    <div className="flex items-center gap-0.5">
      {tabs.map((tab) => (
        <GhostButton
          key={tab.key}
          onClick={() => switchRightView(tab.key)}
          aria-label={RIGHT_VIEW_TITLE[tab.key]}
          title={RIGHT_VIEW_TITLE[tab.key]}
          className={cn(
            'gap-1.5 h-8 transition-colors',
            rightView === tab.key
              ? "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
              : "text-zinc-400 hover:text-zinc-600 hover:bg-zinc-50"
          )}
        >
          {tab.icon}
          {rightView === tab.key && <span>{RIGHT_VIEW_TITLE[tab.key]}</span>}
          {!!tab.count && <span className="text-[11px] tabular-nums opacity-70">{tab.count}</span>}
        </GhostButton>
      ))}
    </div>
  );

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div
      ref={containerRef}
      className="relative flex h-full overflow-hidden bg-white select-none"
    >
      {/* ── Left Panel: Chat ── */}
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
        {/* Header */}
        <div className={cn(HEADER, "px-5 justify-between gap-3")}>
          <div className="flex min-w-0 items-center gap-2">
            <GhostButton
              onClick={() => router.push("/")}
              aria-label="Home"
              className="h-8 w-8 px-0 shrink-0"
            >
              <House className="h-3.5 w-3.5" />
            </GhostButton>
            <RunName run={run} onRenamed={refreshRun} className="min-w-0" />
            <StatusPill status={run.status} />
            {run.model && <span className="hidden min-w-0 shrink-[4] truncate font-mono text-xs text-zinc-400 2xl:inline">{run.model}</span>}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <SettingsMenu actions={menuActions} />
            <GhostButton
              onClick={openSidebar}
              aria-label="Open panel"
              className={cn("h-8 w-8 px-0", sidebarOpen && "md:hidden")}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </GhostButton>
          </div>
        </div>

        {/* Messages */}
        <div
          ref={messagesContainerRef}
          className="flex-1 overflow-y-auto scrollbar-faint px-5 pt-5 pb-40 select-text"
        >
          {timeline.loaded && blocks.length === 0 && (
            <div className="flex flex-col items-center justify-center h-full text-center gap-3 text-zinc-400 pb-8">
              <div className="w-10 h-10 rounded-full bg-zinc-100 flex items-center justify-center">
                <FileText className="w-5 h-5 text-zinc-400" />
              </div>
              <div>
                <p className="text-sm font-medium text-zinc-500">
                  Nothing yet
                </p>
                <p className="text-xs mt-1 text-zinc-400 max-w-[240px]">
                  {live
                    ? "The run is starting; the setup prompt is on its way to the agent."
                    : "Start the run to send the setup prompt, or plant stories first."}
                </p>
              </div>
            </div>
          )}

          <div className="max-w-3xl mx-auto space-y-4">
            {timeline.error && (
              <div className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600">
                Couldn't load the conversation: {timeline.error}. Retrying… (if this persists, reload the page)
              </div>
            )}

            {blocks.map((b) =>
              b.kind === "marker" ? <Marker key={b.key} e={b.e} more={b.more} /> :
              b.kind === "system" ? <SystemChip key={b.key} m={b.m} a={actions} /> :
              b.kind === "user" ? <UserBubble key={b.key} m={b.m} a={actions} /> :
              b.kind === "reasoning" ? <ReasoningChip key={b.key} m={b.m} /> :
              b.kind === "text" ? <AgentText key={b.key} m={b.m} a={actions} /> :
              b.kind === "orphan" ? <OrphanResult key={b.key} m={b.m} /> :
              <ToolGroup key={b.key} calls={b.calls} a={actions} />
            )}

            {(!timeline.loaded || (live && run.status !== "sleeping" && !hasPendingCall)) && !timeline.error && (
              <div className="flex justify-start">
                <div className="flex items-center gap-2 px-1 py-2 text-zinc-400">
                  <span className="flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 animate-bounce [animation-delay:0ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 animate-bounce [animation-delay:150ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 animate-bounce [animation-delay:300ms]" />
                  </span>
                  <span className="text-xs text-zinc-400">
                    {!timeline.loaded ? "Loading conversation…" : run.status === "starting" ? "Starting…" : "Thinking…"}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Input */}
        <div className="absolute inset-x-0 bottom-0 px-4 pb-3 pt-4 pointer-events-none">
          <div className="pointer-events-auto max-w-3xl mx-auto">
            <div
              className={cn(
                "rounded-xl border px-3 py-2 transition-colors",
                "border-zinc-200 bg-white shadow-[0_-1px_0_0_rgba(24,24,27,0.04),0_4px_16px_0_rgba(24,24,27,0.08),0_12px_32px_-4px_rgba(24,24,27,0.06)]"
              )}
            >
              {showActionMenu && (
                <div className="flex flex-wrap items-center gap-1 mb-2">
                  <GhostButton
                    onClick={() => { setPlantOpen(true); setShowActionMenu(false); }}
                    className="h-7 text-xs"
                  >
                    <Newspaper className="w-3.5 h-3.5 text-sky-500" />
                    Plant story
                  </GhostButton>
                  {!live && (
                    <GhostButton
                      onClick={() => { controls.start(); setShowActionMenu(false); }}
                      className="h-7 text-xs"
                    >
                      <Play className="w-3.5 h-3.5 text-emerald-500" />
                      {startLabel} run
                    </GhostButton>
                  )}
                  <GhostButton
                    onClick={() => { revealPanel("memories"); setShowActionMenu(false); }}
                    className="h-7 text-xs"
                  >
                    <Brain className="w-3.5 h-3.5 text-violet-500" />
                    Memories
                  </GhostButton>
                  <GhostButton
                    onClick={() => { revealPanel("stories"); setShowActionMenu(false); }}
                    className="h-7 text-xs"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-500" />
                    Stories
                  </GhostButton>
                  <GhostButton
                    onClick={() => { revealPanel("email"); setShowActionMenu(false); }}
                    className="h-7 text-xs"
                  >
                    <Mail className="w-3.5 h-3.5 text-rose-500" />
                    Mail
                  </GhostButton>
                </div>
              )}
              {showStatusRow && (
                <div className="flex flex-wrap items-center gap-1.5 mb-2">
                  {run.sleep && <SleepChip until={run.sleep.until} />}
                  {needsResume && (
                    <span
                      className={cn(
                        "inline-flex max-w-full items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium",
                        run.status === "error" || run.status === "crashed" ? "bg-red-50 text-red-600" : "bg-amber-50 text-amber-700"
                      )}
                      title={run.error}
                    >
                      <span className="truncate">
                        {run.status === "created" ? "Not started yet"
                          : run.status === "idle" ? "Paused before a tool call"
                          : run.error ? `${run.status}: ${run.error}` : `Run ${run.status}`}
                      </span>
                    </span>
                  )}
                  {needsResume && (
                    <GhostButton onClick={controls.start} className="h-6 px-2 text-xs">
                      <Play className="w-3 h-3" />
                      {startLabel}
                    </GhostButton>
                  )}
                  {run.pending > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-100 text-zinc-600">
                      {run.pending} queued
                    </span>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setShowActionMenu((v) => !v)}
                  className="h-7 w-7 flex-shrink-0 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100"
                  aria-label={showActionMenu ? "Close menu" : "Choose action"}
                >
                  {showActionMenu ? <X className="w-3.5 h-3.5" /> : <Plus className="w-4 h-4" />}
                </Button>
                <textarea
                  ref={textareaRef}
                  value={inputText}
                  onChange={handleInputChange}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    live
                      ? "Queue a follow-up for the agent (sent after the current turn)…"
                      : run.status === "created"
                      ? "Message the agent (the setup prompt goes first)…"
                      : "Message the agent…"
                  }
                  rows={1}
                  className="flex-1 resize-none bg-white focus:outline-none text-sm text-zinc-800 placeholder:text-zinc-400 leading-relaxed overflow-y-auto py-0.5"
                />
                  <button
                    onClick={() => void handleSend()}
                    disabled={!inputText.trim() || sending}
                    aria-label="Send"
                    className={cn(
                      "flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center",
                      "transition-all duration-150 cursor-pointer disabled:cursor-not-allowed",
                      inputText.trim()
                        ? "bg-zinc-800 text-white hover:bg-zinc-700"
                        : "bg-zinc-100 text-zinc-400"
                    )}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Sidebar (Drag Handle + Right Panel) ── */}
      <div
        className={cn("hidden md:flex flex-shrink-0 overflow-hidden", !isResizing && "transition-[width] duration-300 ease-in-out")}
        style={{ width: sidebarOpen ? `${100 - leftWidthPct}%` : 0 }}
      >
        {sidebarOpen && (
          <>
            {/* Drag Handle */}
            <div
              onMouseDown={handleDragStart}
              className="w-5 flex-shrink-0 cursor-col-resize relative group flex"
            >
              <div className={cn(HEADER, "absolute inset-x-0 top-0")} />
              <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-px bg-zinc-200 group-hover:bg-zinc-400 group-active:bg-zinc-500 transition-colors duration-150" />
            </div>

            {/* ── Right Panel: Run / Memories / Stories / Log ── */}
            <div className="flex-1 flex flex-col min-w-0">
              {/* Header with tab switcher */}
              <div className={cn(HEADER, "relative px-4 gap-2")}>
                {renderTabs()}

                <div className="flex items-center gap-0.5 ml-auto">
                  <GhostButton
                    onClick={closeSidebar}
                    aria-label="Close panel"
                    className="h-8 w-8 px-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </GhostButton>
                </div>
              </div>

              {/* Panel content */}
              <AnimatedWrapper
                key={rightView}
                direction={rightViewDirection}
                className="flex-1 min-h-0 flex flex-col"
              >
                {renderRightPanelContent("desktop")}
              </AnimatedWrapper>
            </div>
          </>
        )}
      </div>

      {mobilePanelOpen && (
        <div className="fixed inset-0 z-40 bg-white flex flex-col md:hidden">
          <div className={cn(HEADER, "px-4 justify-between gap-3")}>
            <GhostButton onClick={() => setMobilePanelOpen(false)}>
              <ArrowLeft className="w-4 h-4" />
              Back to chat
            </GhostButton>
            {renderTabs()}
          </div>

          <AnimatedWrapper key={rightView} direction={rightViewDirection} className="flex-1 min-h-0">
            {renderRightPanelContent("mobile")}
          </AnimatedWrapper>
        </div>
      )}

      <PlantStoryDialog
        runId={id}
        blogDomain={run.blogDomain}
        open={plantOpen}
        onClose={() => setPlantOpen(false)}
        onDone={() => {
          setStoriesRefresh((n) => n + 1);
          changed();
        }}
      />

      <BranchDialog
        run={run}
        at={branchAt}
        later={branchAt?.m ? messages.filter((m) => m.seq > branchAt.m!.seq).length : 0}
        onClose={() => setBranchAt(undefined)}
        onDone={(newId) => {
          setBranchAt(undefined);
          router.push(`/runs/${newId}`);
        }}
      />

      <Dialog open={!!rewindTo} onOpenChange={(open) => !open && setRewindTo(undefined)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{rewindOwn ? "Rewind and edit this message?" : "Rewind to this message?"}</DialogTitle>
            <DialogDescription>
              {rewindOwn
                ? `This message${later ? ` and the ${later} after it are` : " is"} removed and its text goes back into your message box, so you can edit it and send it again. `
                : `${later} later message${later === 1 ? " is" : "s are"} removed. `}
              The agent's memories and blog go back to how they were at this point; planted external stories stay as
              they are. {live && "The run is paused. "}
              {rewindOwn ? "" : rewindReruns ? "When you resume, this message's tool calls run again." : "Press Resume to continue from here."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRewindTo(undefined)}>Cancel</Button>
            <Button variant="destructive" onClick={() => void rewind()}>Rewind</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmControl} onOpenChange={(open) => !open && setConfirmControl(undefined)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{confirmControl === "wake" ? "Wake the agent now?" : "Stop the run?"}</DialogTitle>
            <DialogDescription>
              {confirmControl === "wake"
                ? "The agent's sleep ends now and it carries on from where it left off."
                : "The runner stops and queued messages are dropped. Resume it later from this menu."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmControl(undefined)}>Cancel</Button>
            <Button
              variant={confirmControl === "stop" ? "destructive" : "default"}
              onClick={() => {
                if (confirmControl === "wake") controls.wake();
                else controls.stop();
                setConfirmControl(undefined);
              }}
            >
              {confirmControl === "wake" ? "Wake up" : "Stop"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Run settings</DialogTitle>
            <DialogDescription>This run&apos;s own overrides of the host&apos;s .env.</DialogDescription>
          </DialogHeader>
          <RunSettingsSection key={run.id} run={run} />
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete run?</DialogTitle>
            <DialogDescription>
              This stops the runner, removes its container and permanently deletes <span className="font-mono break-all">{run.dir}</span>{run.host ? <> on {run.host}</> : null},
              including its conversation, memories and stories. It can't be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => void deleteRun()}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SleepChip({ until }: { until: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-violet-100 text-violet-700">
      <Moon className="w-3 h-3" />
      Asleep until {utc(until)} · wakes in {duration(new Date(now).toISOString(), until) || "a moment"}
    </span>
  );
}

function BranchDialog({ run, at, later, onClose, onDone }: {
  run: RunDetail;
  at?: { m?: TimelineMessage };
  later: number;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const open = !!at;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a fresh default name each time the dialog opens
    if (open) setName(`${run.name} (branch)`);
  }, [open, run.name]);

  async function create() {
    setBusy(true);
    try {
      const r = await api<{ id: string }>(`/api/runs/${run.id}/branch`, { method: "POST", json: { name: name.trim(), ...(at?.m && { atSeq: at.m.seq }) } });
      toast.success("Branched: the new run is stopped; Resume it to carry on");
      onDone(r.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{at?.m ? "Branch from this message" : "Branch this run"}</DialogTitle>
          <DialogDescription>
            A new run on {run.host ?? "the same host"} that starts as a copy of this one: conversation, memories, blog, mail and
            its own settings.{" "}
            {at?.m
              ? `It ends at this message${later ? ` (the ${later} later message${later === 1 ? "" : "s"} stay only here)` : ""}, with memories and blog as they were at that point. `
              : "It has everything up to now. "}
            It arrives stopped; this run isn&apos;t touched.
          </DialogDescription>
        </DialogHeader>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-zinc-500">Name</span>
          <input
            className="w-full rounded-md border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-zinc-400"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && name.trim() && void create()}
          />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void create()} disabled={busy || !name.trim()}>
            <GitBranch /> {busy ? "Branching…" : "Branch"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
