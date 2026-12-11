'use client';

import { useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface PasswordRevealProps {
  /** 가려진 동안의 단추 이름. 한 화면에 칸이 여럿이면 어느 칸인지까지 말한다. */
  showLabel: string;
  /** 드러난 동안의 단추 이름. */
  hideLabel: string;
  /** 제출 중처럼 칸을 잠근 동안. 단추를 누를 수 없고, 드러나 있던 칸은 다시 가린다. */
  disabled?: boolean;
  /** 입력 칸. 받은 type 을 그대로 넘기고, 단추 자리만큼 오른쪽 안여백(pr-12)을 둔다. */
  children: (type: 'text' | 'password') => ReactNode;
}

/**
 * 비밀번호 칸의 보기 전환. 입력 칸은 화면이 그린다 — 검증 연결·ref·필드 이름을 화면이 쥐고, 여기서는 type 과 단추만 낸다.
 * 단추는 호출자의 `relative` 요소 오른쪽 가운데에 얹힌다. 상태는 단추 이름이 말한다(표시 ↔ 숨기기).
 *
 * 문구를 두지 않는다 — 번역 화면이 가져오는 부품이라 이름은 화면이 카탈로그로 준다.
 */
export function PasswordReveal({ showLabel, hideLabel, disabled, children }: PasswordRevealProps) {
  const [visible, setVisible] = useState(false);
  // 잠그면 가린다 — 잠긴 단추로는 사용자가 스스로 가릴 수 없고, 잠금이 풀린 뒤(제출 실패)에도 가려진 채여야 한다.
  if (disabled && visible) setVisible(false);
  return (
    <>
      {children(visible ? 'text' : 'password')}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={visible ? hideLabel : showLabel}
        disabled={disabled}
        onClick={() => setVisible((current) => !current)}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg text-muted-foreground hover:text-foreground"
      >
        {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </Button>
    </>
  );
}
