import type { ReactNode } from 'react';
import { Tab } from '@/app/components/ui/standard-tabs';
import { cn } from '@/lib/utils';

/** 두 쪽지함 탭이 고르는 목록 패널(하나)과 탭 id. */
export const NOTE_TABPANEL_ID = 'note-tabpanel';
export const noteTabId = (value: string) => `note-tab-${value}`;

interface NoteTabButtonProps {
  id: string;
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  count?: number;
}

export function TabButton({ id, active, onClick, icon, label, count }: NoteTabButtonProps) {
  return (
    <Tab
      id={id}
      selected={active}
      aria-controls={NOTE_TABPANEL_ID}
      onClick={onClick}
      className={cn(
        'flex h-[var(--control-h-sm)] items-center gap-2 rounded px-4 text-xs font-bold transition-colors',
        active ? 'bg-muted text-primary dark:text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {icon}
      {label}
      {count !== undefined && (
        <span className={cn(
          'ml-1 rounded px-1.5 py-0.5 text-xs tabular-nums',
          active ? 'bg-surface-inverse text-surface-inverse-foreground' : 'bg-muted text-muted-foreground',
        )}>
          {count}
        </span>
      )}
    </Tab>
  );
}
