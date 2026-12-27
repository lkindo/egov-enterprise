import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { cn } from '@/lib/utils';

type ResultSortProps<T extends string> = {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
};

/** 결과 도구에서 바로 적용하는 짧은 정렬 목록. 같은 항목을 다시 눌러도 쪽과 선택을 유지한다. */
export function ResultSort<T extends string>({ label, value, options, onChange }: ResultSortProps<T>) {
  return (
    <div role="group" aria-label={label} className={SEGMENT_LIST_CLASS}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => { if (!selected) onChange(option.value); }}
            className={cn(
              segmentItemClass(selected),
              'h-[calc(var(--control-h-sm)-6px)] min-h-[26px] max-sm:min-h-[30px] max-sm:px-2.5',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
