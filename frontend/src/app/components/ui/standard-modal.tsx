'use client';

import React from 'react';
import { useTranslations } from 'use-intl';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useUnsavedCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';

interface StandardModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl';
  /** 저장 중 ESC/배경/닫기 버튼으로 작성 상태를 잃지 않도록 닫기 요청을 잠근다. */
  closeDisabled?: boolean;
}

/**
 * 폭 매핑.
 *
 * `DialogContent` 기본 클래스에는 `max-w-[calc(100%-2rem)]` 와 `sm:max-w-lg` 가 함께 들어 있다.
 * tailwind-merge 는 같은 변형(variant) 그룹끼리만 충돌을 해소하므로, 무접두 클래스만 넘기면
 * `sm:max-w-lg` 가 살아남아 sm 이상에서 지정 폭을 덮어쓴다. 그래서 무접두 + `sm:` 를 함께 넘긴다.
 */
const maxWidthClasses: Record<NonNullable<StandardModalProps['maxWidth']>, string> = {
  sm: 'max-w-sm sm:max-w-sm',
  md: 'max-w-md sm:max-w-md',
  lg: 'max-w-lg sm:max-w-lg',
  xl: 'max-w-xl sm:max-w-xl',
  '2xl': 'max-w-2xl sm:max-w-2xl',
  '3xl': 'max-w-3xl sm:max-w-3xl',
  '4xl': 'max-w-4xl sm:max-w-4xl',
  '5xl': 'max-w-5xl sm:max-w-5xl',
};

/**
 * 프로젝트 표준 모달.
 *
 * 외부 계약(`isOpen`/`onClose`/`title`/`children`/`footer`/`maxWidth`)은 그대로 두고
 * 내부 구현만 Radix `Dialog` 로 위임한다. 종전 수제 포털 구현에는 ESC 닫기, 포커스 트랩,
 * 닫힘 후 포커스 복귀, 닫기 버튼 접근명, 배경 요소 inert(aria-hidden) 가 전부 없었다.
 * 스크롤 잠금도 `document.body.style.overflow` 를 직접 만지던 탓에 모달이 중첩되면
 * 안쪽 모달이 닫힐 때 바깥 모달이 열려 있는데도 잠금이 풀렸다 — Radix 가 참조 카운트로 처리한다.
 */
export function StandardModal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  maxWidth = 'md',
  closeDisabled = false,
}: StandardModalProps) {
  const tCommon = useTranslations('common');
  // [2026-10-01] 폼에 입력이 있으면 Esc·배경·X 닫기 전에 확인한다 — 화면이 따로 배선하지 않아도 모든 모달에 걸린다.
  const { requestClose, trackInput } = useUnsavedCloseGuard({ isOpen, onClose, closeDisabled });
  const invoker = React.useRef<HTMLElement | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement | null>(null);
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        // 헤더를 직접 구성하므로 기본 닫기 버튼은 끈다(닫기 버튼 중복 방지).
        showCloseButton={false}
        // 본문 설명 슬롯을 쓰지 않는다는 명시적 선언. 생략하면 Radix 가 개발 모드에서
        // "Missing Description ..." 경고를 콘솔에 남겨 E2E 콘솔 가드를 오염시킨다.
        aria-describedby={undefined}
        // Radix 는 DialogTitle 로 aria-labelledby 를 이미 걸지만,
        // 종전 계약(`aria-label={title}`)에 의존하는 호출부/테스트를 위해 유지한다.
        aria-label={title}
        onOpenAutoFocus={(event) => {
          // Controlled callers have no DialogTrigger for Radix to restore.
          invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          // Announce the form title before its controls, without scanning hidden form fields.
          if (titleRef.current) {
            event.preventDefault();
            titleRef.current.focus({ preventScroll: true });
          }
        }}
        onCloseAutoFocus={(event) => {
          if (invoker.current?.isConnected) {
            event.preventDefault();
            invoker.current.focus({ preventScroll: true });
          }
        }}
        onEscapeKeyDown={(event) => {
          if (closeDisabled) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (closeDisabled) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (closeDisabled) event.preventDefault();
        }}
        className={cn(
          'flex flex-col gap-0 overflow-hidden p-0',
          'w-[calc(100%-2rem)] border-border shadow-xl',
          // dvh: 모바일 브라우저 도구줄이 보이는 동안에도 창 아래가 화면 밖으로 나가지 않는다.
          'max-h-[calc(100dvh-2rem)] md:max-h-[calc(100dvh-4rem)]',
          maxWidthClasses[maxWidth]
        )}
      >
        {/* Header — 높이는 최소 44px 이고 긴 제목은 줄을 바꿔 늘어난다. 세로 여백은 제목에 둬서 한 줄 제목은 두 밀도 모두
            44px 그대로다(머리글에 두면 닫기 단추 높이에 더해져 커진다). min-w-0 이 없으면 끊을 수 없는 긴 낱말이 닫기를 밀어낸다. */}
        <div className="flex min-h-11 items-center justify-between gap-2 border-b border-border/50 px-6 shrink-0 bg-card">
          <DialogTitle ref={titleRef} tabIndex={-1} className="min-w-0 py-2 text-lg leading-snug font-bold text-foreground tracking-tight break-words">
            {title}
          </DialogTitle>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={tCommon('close')}
              disabled={closeDisabled}
              className="rounded-lg text-muted-foreground hover:text-foreground"
            >
              <X size={18} />
            </Button>
          </DialogClose>
        </div>

        {/* Content */}
        <div
          className="flex-1 min-h-0 overflow-y-auto p-6 scrollbar-thin"
          onInputCapture={trackInput}
          onChangeCapture={trackInput}
        >
          {children}
        </div>

        {/* Footer */}
        {footer && (
          <div className="px-6 py-4 border-t border-border/50 bg-muted/30 flex justify-end gap-3 shrink-0">
            {footer}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
