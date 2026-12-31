'use client';

import dynamic from 'next/dynamic';
import { Toaster } from '@/components/ui/sonner';

const RouteProgress = dynamic(() => import('./route-progress').then(mod => mod.RouteProgress), { ssr: false });
const toastOffset = { top: 'var(--app-header-height)' };

export function GlobalUIComponents() {
  return (
    <>
      <RouteProgress />
      <Toaster position="top-center" offset={toastOffset} mobileOffset={toastOffset} richColors />
    </>
  );
}
