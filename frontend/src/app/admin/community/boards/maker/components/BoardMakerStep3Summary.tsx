'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import type { UseFormWatch } from 'react-hook-form';
import { ArrowUpRight, Info, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import {
  BOARD_PURPOSES,
  PRIVATE_POST_POLICY_SUMMARY,
  templateName,
  yesNo,
} from './board-maker-model';
import type { BoardMakerFormValues } from './board-maker-schema';

export function BoardMakerStep3Summary({
  bbsTtl,
  bbsExpln,
  purpose,
  selectedTemplate,
  watch,
  attachmentSummary,
  communitySummaryRow,
  communityAccessRuleItem,
}: {
  bbsTtl: string;
  bbsExpln: string | undefined;
  purpose: string;
  selectedTemplate: string;
  watch: UseFormWatch<BoardMakerFormValues>;
  attachmentSummary: string;
  communitySummaryRow?: ReactNode;
  communityAccessRuleItem?: ReactNode;
}) {
  const { user } = useAuth();
  const canOpenAuthority = canOpenPage(user, '/admin/security/authority');
  return (
    <div className="max-w-2xl space-y-4 text-left">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-md border border-border p-4 text-[length:var(--font-size-body)] sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted-foreground">게시판 이름</dt>
        <dd className="break-all text-foreground">{bbsTtl}</dd>
        <dt className="text-muted-foreground">게시판 소개</dt>
        <dd className="break-all text-foreground">{bbsExpln?.trim() ? bbsExpln : '입력하지 않음'}</dd>
        <dt className="text-muted-foreground">용도</dt>
        <dd className="text-foreground">{BOARD_PURPOSES.find((option) => option.id === purpose)?.label ?? '고르지 않음'}</dd>
        <dt className="text-muted-foreground">화면 유형</dt>
        <dd className="text-foreground">{templateName(selectedTemplate)} <span className="text-muted-foreground">(만든 뒤 바꿀 수 없음)</span></dd>
        <dt className="text-muted-foreground">댓글</dt>
        <dd className="text-foreground">{yesNo(watch('ansYn'))}</dd>
        <dt className="text-muted-foreground">만족도 평가</dt>
        <dd className="text-foreground">{yesNo(watch('stsfdgYn'))}</dd>
        <dt className="text-muted-foreground">추천</dt>
        <dd className="text-foreground">{yesNo(watch('rcmdtnUseYn'))}</dd>
        <dt className="text-muted-foreground">파일 첨부</dt>
        <dd className="text-foreground">{attachmentSummary}</dd>
        <dt className="text-muted-foreground">예약 게시</dt>
        <dd className="text-foreground">{watch('rsvtPstgPsbltyYn') === 'Y' ? '받음' : '받지 않음'}</dd>
        <dt className="text-muted-foreground">상단 고정</dt>
        <dd className="text-foreground">
          {watch('upendFixPsbltyYn') === 'Y'
            ? `허용(상한 ${watch('upendFixUplmtNocs')}건 · 기본 ${watch('upendFixBscDayCnt')}일)`
            : '허용 안 함'}
        </dd>
        <dt className="text-muted-foreground">비밀글 정책</dt>
        <dd className="text-foreground">{PRIVATE_POST_POLICY_SUMMARY[watch('prvtPstPlcyCd') ?? 'NONE']}</dd>
        {communitySummaryRow}
        <dt className="text-muted-foreground">만든 직후 상태</dt>
        <dd className="text-foreground">사용 안 함</dd>
        <dt className="text-muted-foreground">메뉴</dt>
        <dd className="text-foreground">만들지 않음</dd>
      </dl>

      <div className="flex items-start gap-3 rounded-md border border-warning/40 bg-warning/15 p-4 text-left">
        <Info className="size-4 shrink-0 text-foreground" aria-hidden="true" />
        <div className="space-y-1 text-left">
          <p className="font-semibold text-foreground text-[length:var(--font-size-body)] text-left">만든 직후의 상태</p>
          <ul className="list-disc space-y-1 pl-5 text-[length:var(--font-size-body)] text-muted-foreground">
            <li>게시판: 사용 안 함으로 만들어져 이용자에게 닫혀 있습니다. 글을 준비한 뒤 결과 화면이나 운영 화면 설정 탭에서 사용으로 바꿉니다.</li>
            <li>메뉴: 만들지 않습니다. 필요하면 만든 뒤 결과 화면이나 운영 화면 메뉴·접근 탭에서 메뉴에 붙입니다.</li>
            <li>권한: 새로 주지 않습니다. 게시글 권한은 모든 게시판에 함께 적용됩니다.</li>
          </ul>
        </div>
      </div>

      <div className="space-y-3 rounded-md border border-border bg-muted/30 p-4 text-left">
        <div className="flex items-start gap-3">
          <div className="shrink-0 rounded-md border border-border bg-card p-2 text-primary">
            <ShieldCheck size={24} aria-hidden="true" />
          </div>
          <div className="space-y-2 text-left">
            <p className="font-semibold text-foreground text-[length:var(--font-size-body)] text-left">이 게시판을 누가 쓸 수 있는지는 아래 규칙으로 정해집니다</p>
            <p className="text-[length:var(--font-size-body)] text-muted-foreground text-left">
              게시판 단위로 이용자를 나누는 권한 설정은 제공하지 않습니다.
            </p>
          </div>
        </div>

        <div className="rounded-md border border-border bg-card p-3 space-y-2 text-left">
          <p className="text-xs font-semibold text-muted-foreground">현재 적용되는 규칙</p>
          <ul className="space-y-1 text-[length:var(--font-size-body)] text-foreground list-disc pl-5">
            <li>메뉴 노출: 메뉴는 길 안내일 뿐 접근을 막지 않습니다. 메뉴가 보이지 않아도 주소를 아는 로그인 사용자는 사용 중인 게시판을 엽니다.</li>
            <li>게시글 권한: 글 보기·쓰기·고치기·지우기 권한은 모든 게시판에 함께 적용되고, 기본으로 일반 사용자 그룹에 있습니다.</li>
            {communityAccessRuleItem}
            <li>로그인하지 않은 사용자는 게시판을 열 수 없습니다.</li>
          </ul>
        </div>

        <p className="text-xs text-muted-foreground">
          만들려면 게시판 만들기 권한(BBS_MST_CREATE)이 필요합니다. 메뉴 권한은 필요하지 않습니다.
        </p>

        {canOpenAuthority && (
          <Link
            href="/admin/security/authority"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 text-sm font-bold text-primary hover:underline"
          >
            권한 정책 관리에서 그룹별 게시글 권한 확인하기<span className="sr-only"> (새 창)</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        )}
      </div>
    </div>
  );
}
