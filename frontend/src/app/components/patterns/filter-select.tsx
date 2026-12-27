import { useId, type ComponentProps, type ReactNode } from 'react';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

type FilterSelectFrameProps = {
  htmlFor: string;
  label: string;
  className?: string;
  children: ReactNode;
};

/** 선택한 뒤에도 무엇을 거르는 값인지 알 수 있도록 항목명과 선택기를 한 테두리에 둔다. */
export function FilterSelectFrame({ htmlFor, label, className, children }: FilterSelectFrameProps) {
  return (
    <div className={cn(
      'flex h-[var(--control-h)] min-w-0 max-w-full items-center max-sm:grow overflow-hidden rounded-md border border-input bg-background shadow-xs',
      'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
      className,
    )}>
      <label
        htmlFor={htmlFor}
        className="flex h-full shrink-0 cursor-pointer items-center whitespace-nowrap border-r border-border bg-muted px-2 text-xs font-semibold text-muted-foreground"
      >
        {label}
      </label>
      {children}
    </div>
  );
}

type FilterSelectProps = Omit<ComponentProps<typeof NativeSelect>, 'multiple' | 'size'> & { label: string };

/** className은 항목명을 포함한 조회 조건 전체의 폭과 배치를 정한다. */
export function FilterSelect({ id, label, className, ...props }: FilterSelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;

  return (
    <FilterSelectFrame htmlFor={selectId} label={label} className={className}>
      <NativeSelect
        {...props}
        id={selectId}
        className="h-full flex-auto cursor-pointer truncate rounded-none border-0 pl-2 pr-1 shadow-none focus-visible:ring-0 focus-visible:-outline-offset-2"
      />
    </FilterSelectFrame>
  );
}
