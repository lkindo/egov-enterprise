'use client';

import { Suspense } from 'react';
import { DynamicBreadcrumb } from '@/app/components/layout/DynamicBreadcrumb';

export interface PageBreadcrumbItem {
  label: string;
  href?: string;
}

interface PageBreadcrumbSlotProps {
  items?: PageBreadcrumbItem[];
  currentLabel: string;
}

/** DynamicBreadcrumb 는 useSearchParams 를 쓰므로 Suspense 경계로 감싸 셸 상단 여백과 맞춘다. */
export function PageBreadcrumbSlot({ items, currentLabel }: PageBreadcrumbSlotProps) {
  return (
    <div className="[&>nav]:mb-0">
      <Suspense fallback={<div className="h-5" aria-hidden="true" />}>
        <DynamicBreadcrumb
          customItems={items?.map(({ label, href }) => ({ name: label, href }))}
          currentLabel={currentLabel}
        />
      </Suspense>
    </div>
  );
}
