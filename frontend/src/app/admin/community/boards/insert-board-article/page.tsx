import type { Metadata } from 'next';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { SITE_IDENTITY } from '@/config/site-identity';
import { BoardRegistClient } from './BoardRegistClient';
import { BoardRevisionOpening } from './BoardRevisionOpening';
import { BoardWritePicker } from './BoardWritePicker';
import { knowledgeService } from '@/services/business/knowledge/knowledgeService';

export const metadata: Metadata = {
  title: `게시글 작성·수정 | ${SITE_IDENTITY.frameworkName}`,
};

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function InsertBoardArticlePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const bbsId = typeof params.bbsId === 'string' ? params.bbsId.trim() : '';
  /*
    [2026-10-26 ADR-0043 1차 UX-09] 게시판 없이 들어오면(옛 주소 /admin/community/boards/write·/boards/[id], 북마크) 공지사항으로 정하지
    않고 글을 쓸 수 있는 게시판을 고르게 한다. 종전에는 공지사항(NOTICE_BOARD_ID)을 기본값으로 써서, 공지 편집 권한자는 모르는 채
    공지사항에 썼고 그 밖의 사용자는 쓸 수 없는 화면에 닿았다. 글 번호만 있는 주소는 어느 게시판의 글인지 알 수 없으므로 고쳐 쓰는
    화면을 열지 않고 같은 선택에서 시작한다(게시판을 추정해 엉뚱한 글을 고치지 않는다 — H4).
  */
  if (!bbsId) return (
    <div className="mx-auto max-w-[var(--page-max-w)] space-y-4">
      <PageBreadcrumbSlot items={[{ label: '게시판 선택' }]} currentLabel="게시판 선택" />
      <BoardWritePicker />
    </div>
  );
  const pstSn = positiveInteger(params.pstSn);
  const pstRvsnSn = positiveInteger(params.revision);

  let initialData = null;
  if (pstSn) {
    // 수정 대상 조회 실패를 빈 신규 작성 폼으로 위장하지 않는다. 운영 빌드에서 서버 컴포넌트가 던진 오류는 상태 코드를 잃고 오류
    //   경계에 '시스템 오류'로 닿으므로, 없는 글(404)·볼 수 없는 글(403)은 여기서 가르고 그 밖의 실패만 오류 경계에 맡긴다.
    // 수정 화면 진입은 글을 읽는 것이 아니다 — 조회수를 올리지 않는다(DIP I8).
    try {
      initialData = await knowledgeService.getArticle(bbsId, pstSn, { countView: false });
    } catch (error) {
      const status = getHttpStatus(error);
      if (status === 404) notFound();
      if (status === 403) return <ArticleEditForbidden bbsId={bbsId} />;
      throw error;
    }
  }

  const action = pstSn ? '글 수정' : '글쓰기';
  return (
    <div className="mx-auto max-w-[var(--page-max-w)] space-y-4">
      <PageBreadcrumbSlot
        items={[{ label: '게시판', href: `/admin/community/boards/select-board-list?bbsId=${encodeURIComponent(bbsId)}` }, { label: action }]}
        currentLabel={action}
      />
      {initialData && pstSn && pstRvsnSn
        ? <BoardRevisionOpening key={pstRvsnSn} initialData={initialData} bbsId={bbsId} pstSn={pstSn} pstRvsnSn={pstRvsnSn} />
        : <BoardRegistClient initialData={initialData} bbsId={bbsId} pstSn={pstSn} />}
    </div>
  );
}

function positiveInteger(value: string | string[] | undefined): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** 권한으로 막힌 글은 장애가 아니다 — '다시 시도' 대신 이유와 돌아갈 길만 준다(게시글 상세의 같은 안내). */
function ArticleEditForbidden({ bbsId }: { readonly bbsId: string }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center min-h-[600px] space-y-6 text-center px-6">
      <div className="space-y-2">
        <h1 className="text-xl font-bold text-foreground">고칠 수 없는 게시글입니다</h1>
        <p className="text-sm font-medium text-muted-foreground max-w-md">이 게시글을 볼 권한이 없습니다.</p>
      </div>
      <Link href={`/admin/community/boards/select-board-list?bbsId=${encodeURIComponent(bbsId)}`} className="underline">
        목록으로
      </Link>
    </div>
  );
}
