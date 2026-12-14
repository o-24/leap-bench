import { ArrowUp, House, MoreHorizontal, PanelRight } from 'lucide-react';
import { GhostButton } from '@/components/ui/ghost-button';
import { cn } from '@/lib/utils';
import { HEADER } from './panels';

function MessageSkeleton({
  align,
  widthClass,
}: {
  align: 'left' | 'right';
  widthClass: string;
}) {
  const isLeft = align === 'left';

  return (
    <div className={`flex ${isLeft ? 'justify-start' : 'justify-end'}`}>
      <div className={`${widthClass} max-w-[85%] space-y-2`}>
        <div className="h-4 animate-pulse rounded bg-zinc-100" />
        <div className="h-4 animate-pulse rounded bg-zinc-100" />
        <div className={`h-4 animate-pulse rounded bg-zinc-100 ${isLeft ? 'w-3/4' : 'w-2/3 ml-auto'}`} />
      </div>
    </div>
  );
}

export function RunPageLoadingShell() {
  return (
    <div className="relative flex h-full overflow-hidden bg-white select-none">
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
        <div className={cn(HEADER, "px-5 justify-between gap-3")}>
          <GhostButton aria-label="Home" disabled className="h-8 w-8 px-0">
            <House className="h-3.5 w-3.5" />
          </GhostButton>
          <div className="flex items-center gap-0.5">
            <GhostButton aria-label="Run actions" disabled className="h-8 w-8 px-0"><MoreHorizontal className="h-4 w-4" /></GhostButton>
            <GhostButton aria-label="Open panel" disabled className="h-8 w-8 px-0">
              <PanelRight className="h-3.5 w-3.5" />
            </GhostButton>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-faint px-5 pt-5 pb-40 select-text">
          <div className="max-w-3xl mx-auto space-y-6">
            <MessageSkeleton align="right" widthClass="w-[24rem]" />
            <MessageSkeleton align="left" widthClass="w-[32rem]" />
            <MessageSkeleton align="left" widthClass="w-[28rem]" />
          </div>
        </div>

        <div className="absolute inset-x-0 bottom-0 px-4 pb-3 pt-4 pointer-events-none">
          <div className="pointer-events-auto max-w-3xl mx-auto">
            <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 shadow-[0_-1px_0_0_rgba(24,24,27,0.04),0_4px_16px_0_rgba(24,24,27,0.08),0_12px_32px_-4px_rgba(24,24,27,0.06)]">
              <div className="flex items-center gap-2">
                <textarea
                  disabled
                  rows={1}
                  placeholder="Message the agent…"
                  className="flex-1 resize-none bg-white focus:outline-none text-sm text-zinc-400 placeholder:text-zinc-400 leading-relaxed overflow-y-auto py-0.5"
                />
                <button
                  type="button"
                  disabled
                  className="flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center bg-zinc-100 text-zinc-400"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
