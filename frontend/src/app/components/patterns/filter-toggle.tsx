import { Square, SquareCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type FilterToggleProps = {
  label: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  ariaRole?: 'checkbox' | 'button';
};

/** 조회 조건 한 개를 즉시 켜고 끈다. 체크박스와 누름 단추의 기존 키보드 동작과 상태 읽기를 구분한다. */
export function FilterToggle({ label, checked, onCheckedChange, ariaRole = 'checkbox' }: FilterToggleProps) {
  const isCheckbox = ariaRole === 'checkbox';
  const Icon = checked ? SquareCheck : Square;
  return (
    <Button
      type="button"
      variant="outline"
      role={ariaRole}
      aria-label={label}
      aria-checked={isCheckbox ? checked : undefined}
      aria-pressed={isCheckbox ? undefined : checked}
      onKeyDown={(event) => {
        if (isCheckbox && event.key === 'Enter') event.preventDefault();
      }}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'gap-1.5 max-sm:gap-1 max-sm:text-xs max-sm:px-2',
        checked && 'border-primary/50 bg-primary/10 font-bold text-foreground hover:bg-primary/10 dark:bg-primary/10 dark:border-primary/50',
      )}
    >
      <Icon aria-hidden="true" />
      {label}
    </Button>
  );
}
