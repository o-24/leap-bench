import { cookies } from 'next/headers';
import { AppShell } from '@/components/shell/app-shell';

export default async function MainLayout({ children }: LayoutProps<'/'>) {
  const cookieStore = await cookies();
  const defaultCollapsed = cookieStore.get('sidebar-collapsed')?.value === 'true';

  return <AppShell defaultCollapsed={defaultCollapsed}>{children}</AppShell>;
}
