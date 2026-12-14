import { Suspense } from 'react';
import { ControlRoomScreen } from '@/components/run/run-screen';
import { RunPageLoadingShell } from '@/components/run/run-page-loading-shell';

export default function RunPage() {
  return (
    <Suspense fallback={<RunPageLoadingShell />}>
      <ControlRoomScreen />
    </Suspense>
  );
}
