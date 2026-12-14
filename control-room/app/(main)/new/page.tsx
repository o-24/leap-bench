import { Suspense } from 'react';
import { NewRunScreen } from '@/components/home/new-run-screen';

export default function Home() {
  return (
    <Suspense>
      <NewRunScreen />
    </Suspense>
  );
}
