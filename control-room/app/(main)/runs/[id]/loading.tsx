import { RunPageLoadingShell } from '@/components/run/run-page-loading-shell';

export default function Loading() {
  return (
    <div className="animate-in fade-in slide-in-from-right-4 duration-300 h-full">
      <RunPageLoadingShell />
    </div>
  );
}
