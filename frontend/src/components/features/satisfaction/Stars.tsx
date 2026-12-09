'use client';

import { useRef, type KeyboardEvent } from 'react';
import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

const MAX_SCORE = 5;

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * 별 표시. 읽기 전용(점수 렌더)과 입력(클릭 가능) 양쪽에 쓴다.
 *
 * <p>입력일 때는 라디오 묶음의 키보드 규칙을 따른다 — Tab 은 선택된 별(없으면 첫 별) 하나에만 멈추고, 방향키가 선택을
 * 옮긴다(끝에서는 반대쪽 끝으로 돈다).
 *
 * <p>읽기 전용일 때 별 아이콘은 이름이 없어 보조기술에서 빠지므로 점수를 글자로 함께 둔다. 옆에 점수 숫자가 이미 보이는
 * 자리는 `decorative` 로 그 글자를 빼 같은 점수를 두 번 읽지 않게 한다.
 */
export function Stars({
  score,
  onSelect,
  size = 16,
  decorative = false,
}: {
  score: number;
  onSelect?: (n: number) => void;
  size?: number;
  decorative?: boolean;
}) {
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const tabStop = score >= 1 && score <= MAX_SCORE ? score : 1;

  const moveByKey = (event: KeyboardEvent<HTMLButtonElement>, n: number) => {
    if (!onSelect) return;
    const step = NEXT_KEYS.has(event.key) ? 1 : PREVIOUS_KEYS.has(event.key) ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = ((n - 1 + step + MAX_SCORE) % MAX_SCORE) + 1;
    onSelect(next);
    buttonsRef.current[next - 1]?.focus();
  };

  return (
    <div className="flex items-center gap-0.5">
      {Array.from({ length: MAX_SCORE }, (_, i) => i + 1).map((n) => {
        const filled = n <= score;
        const star = (
          <Star
            size={size}
            className={cn(filled ? 'fill-hub-amber text-hub-amber' : 'text-muted-foreground')}
          />
        );
        return onSelect ? (
          <button
            key={n}
            ref={(element) => { buttonsRef.current[n - 1] = element; }}
            type="button"
            onClick={() => onSelect(n)}
            onKeyDown={(event) => moveByKey(event, n)}
            aria-label={`${n}점`}
            role="radio"
            aria-checked={n === score}
            tabIndex={n === tabStop ? 0 : -1}
            className="p-0.5 hover:scale-110 transition-transform"
          >
            {star}
          </button>
        ) : (
          <span key={n}>{star}</span>
        );
      })}
      {!onSelect && !decorative ? <span className="sr-only">{`${MAX_SCORE}점 만점에 ${score}점`}</span> : null}
    </div>
  );
}

