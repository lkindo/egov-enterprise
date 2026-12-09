'use client';

import type { ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { boardMenuRoute } from '@/lib/board/board-menu-links';

export function BoardMakerResultView({
  breadcrumb,
  bbsId,
  createdTitle,
  communityBound,
  inUse,
  canSwitchBoardUse,
  switchAction,
  canAttachMenu,
  attachMenu,
  menuHandoffFailed,
  copyBoardAddress,
  canOpenBoardOperations,
  canOpenBoardMasters,
  onOpenOperations,
  onOpenMasters,
  startOver,
}: {
  breadcrumb: ReactNode;
  bbsId: string;
  createdTitle: string;
  communityBound: boolean;
  inUse: boolean;
  canSwitchBoardUse: boolean;
  switchAction: ReactNode;
  canAttachMenu: boolean;
  attachMenu: () => void;
  menuHandoffFailed: boolean;
  copyBoardAddress: (route: string) => Promise<void>;
  canOpenBoardOperations: boolean;
  canOpenBoardMasters: boolean;
  onOpenOperations: () => void;
  onOpenMasters: () => void;
  startOver: () => void;
}) {
  const menuRoute = boardMenuRoute(bbsId);
  const addressBlock = (
    <div className="flex flex-wrap items-center gap-2">
      <code className="break-all rounded bg-muted px-2 py-1 font-mono text-xs">{menuRoute}</code>
      <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => void copyBoardAddress(menuRoute)}>
        <Copy className="size-4" aria-hidden="true" />
        주소 복사
      </Button>
    </div>
  );

  return (
    <div className="mx-auto mt-6 max-w-3xl space-y-4 text-left">
      {breadcrumb}
      <Card className="overflow-hidden rounded-md border border-border bg-card py-0 shadow-none">
        <CardContent className="space-y-5 p-6">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-success text-success-foreground">
              <Check size={20} strokeWidth={3} aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h1 className="text-xl font-bold text-foreground">게시판 만들기 완료</h1>
              <p className="text-[length:var(--font-size-body)] text-muted-foreground">
                게시판을 사용 안 함으로 만들었습니다. 메뉴는 만들지 않았습니다.
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-md border border-border p-4 text-[length:var(--font-size-body)] sm:grid-cols-[8rem_1fr]">
            <dt className="text-muted-foreground">게시판 이름</dt>
            <dd className="break-all text-foreground">{createdTitle}</dd>
            <dt className="text-muted-foreground">게시판 ID</dt>
            <dd className="break-all font-mono text-foreground">{bbsId}</dd>
            <dt className="text-muted-foreground">상태</dt>
            <dd className="text-foreground">
              <span role="status">
                {inUse
                  ? communityBound
                    ? '사용 중 — 귀속 커뮤니티의 승인 회원에게 열려 있습니다'
                    : '사용 중 — 게시글 권한이 있는 로그인 사용자에게 열려 있습니다'
                  : '사용 안 함 — 이용자에게 닫혀 있습니다'}
              </span>
            </dd>
          </dl>

          <section aria-labelledby="board-maker-next-steps" className="space-y-3">
            <h2 id="board-maker-next-steps" className="text-[length:var(--font-size-body)] font-semibold text-foreground">남은 일</h2>
            <ol className="list-decimal space-y-3 pl-5 text-[length:var(--font-size-body)] text-muted-foreground">
              <li>
                <p className="font-medium text-foreground">글 준비</p>
                <p>
                  이용자에게 열기 전에 첫 글이나 안내 글을 올려 둡니다. 사용 안 함인 동안에는 글 쓰기 권한과 게시물 조회 대행 권한(BOARD_READ_ALL)이
                  함께 있는 관리자만 글을 쓸 수 있습니다.
                </p>
              </li>
              <li>
                <p className="font-medium text-foreground">사용 전환</p>
                {inUse ? (
                  <p>사용으로 바꿨습니다.</p>
                ) : canSwitchBoardUse ? (
                  switchAction
                ) : (
                  <p>게시판을 사용으로 바꾸려면 게시판 관리 수정 권한(BBS_MST_UPDATE)이 있는 관리자에게 요청하세요.</p>
                )}
              </li>
              <li>
                <p className="font-medium text-foreground">(선택) 메뉴에 붙이기</p>
                {communityBound ? (
                  <p>이 게시판의 입구는 커뮤니티 화면입니다. 승인 회원만 열 수 있어 메뉴를 따로 붙이지 않습니다.</p>
                ) : canAttachMenu ? (
                  <div className="space-y-2">
                    <p>
                      메뉴는 길 안내일 뿐이라 없어도 사용 중인 게시판은 주소·통합 검색으로 열립니다. 메뉴 관리에서 위치를 고르고, 이용자 그룹에
                      보이도록 함께 저장합니다(그룹 표시는 권한 배정 권한이 필요합니다).
                    </p>
                    <Button type="button" variant="outline" onClick={attachMenu}>메뉴에 붙이기</Button>
                    {menuHandoffFailed && (
                      <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive-emphasis">
                        <p>메뉴 관리에 게시판을 넘기지 못했습니다. 브라우저 저장소를 쓸 수 없는 상태입니다. 메뉴 관리에서 새 메뉴를 추가하고 아래 주소를 직접 등록하세요.</p>
                        {addressBlock}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p>메뉴 연결은 메뉴 관리 권한이 있는 관리자에게 요청하세요. 요청할 때 아래 게시판 주소를 함께 전하세요.</p>
                    {addressBlock}
                  </div>
                )}
              </li>
            </ol>
          </section>

          <div className="flex flex-wrap gap-2">
            {canOpenBoardOperations && (
              <Button onClick={onOpenOperations}>
                운영 화면에서 공개 준비 계속하기
              </Button>
            )}
            {canOpenBoardMasters && (
              <Button variant="outline" onClick={onOpenMasters}>
                게시판 목록 보기
              </Button>
            )}
            <Button variant="ghost" onClick={startOver} className="text-muted-foreground hover:text-primary dark:hover:text-foreground">
              다른 게시판 만들기
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
