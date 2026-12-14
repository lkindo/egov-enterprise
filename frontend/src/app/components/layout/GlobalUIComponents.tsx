'use client';

import dynamic from 'next/dynamic';
import { Toaster } from '@/components/ui/sonner';

const RouteProgress = dynamic(() => import('./route-progress').then(mod => mod.RouteProgress), { ssr: false });

export function GlobalUIComponents() {
  return (
    <>
      <RouteProgress />
      <Toaster position="top-center" richColors />
    </>
  );
}
