'use client';

import React from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/app/components/layout/page-header';
import { HubSectionCard } from '@/components/ui/hub/HubSectionCard';
import { Button } from '@/components/ui/button';
import { ShieldCheck, UserMinus,  
  Calendar, 
  MessageSquare, 
  Globe, 
  Settings, 
  UserPlus, 
  BookOpen, 
  Info } from 'lucide-react';
;
;
import { communityUserService } from '@/services/business/user/community/CommunityUserService';
import { useToast } from '@/app/components/ui/toast';
import { useAuthorizedConfirm } from '@/hooks/use-authorized-confirm';
import { CommunityVO } from '@/types/business/community';
import Link from 'next/link';
import { BackToListButton } from '@/app/components/navigation/BackToListButton';
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { CommunityOperatorPanel } from '@/components/business/community/CommunityOperatorPanel';
import { communityKeys, communityMemberKeys } from '@/queries/community-keys';

export default function CommunityDetailHubClient({ 
  cmntySn,
  initialData 
}: { 
  cmntySn: number;
  initialData: CommunityVO 
}) {

  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const joinFlight = useSingleFlight();
  const leaveFlight = useSingleFlight();

  const { data: community } = useQuery({
    queryKey: communityKeys.detail(cmntySn),
    queryFn: () => communityUserService.getCommunity(cmntySn),
    initialData: initialData
  });

  /**
   * 내 멤버십 상태. 승인 절차가 생겼으므로(관리자 '커뮤니티 관리 → 회원 관리') 화면이
   * 신청 뒤 상태를 말할 수 있다 — NONE 이면 신청 버튼, REQUESTED 면 '승인 대기', MEMBER 면 '회원' 과 탈퇴 버튼,
   * WITHDRAWN 이면 다시 신청 버튼(2026-09-25 — 탈퇴한 사용자는 새 신청으로 돌아온다).
   * 아직 모르는 동안(로딩·조회 실패)은 버튼을 연다: 서버가 중복·비활성을 409 로 막으므로 열어 두는 쪽이 안전하고,
   * 조회 실패 하나로 가입 경로를 닫지 않기 위해서다.
   */
  const { data: membership } = useQuery({
    queryKey: communityKeys.membership(cmntySn),
    queryFn: () => communityUserService.getMyMembership(cmntySn),
  });
  const membershipStatus = membership?.status;
  const canParticipate = canPermission(user, 'COMMUNITY_JOIN');
  const canLeave = canParticipate && membershipStatus === 'MEMBER';
  const confirm = useAuthorizedConfirm(user, canLeave, cmntySn);
  /*
   * [GAP-CMTY-001] 이 커뮤니티의 운영자(승인 회원이면서 운영자로 지정됨)에게만 운영 패널을 보인다. 표시 판정일 뿐이고,
   * 서버가 요청마다 그 커뮤니티의 운영자인지 다시 본다 — 다른 커뮤니티의 운영자는 403 이다.
   */
  const isOperator = membershipStatus === 'MEMBER' && membership?.operator === true
    && canPermission(user, 'COMMUNITY_OPERATE');
  // [2026-10-24] 아직 데이터가 없는 조회가 진행 중이면 TanStack Query 는 무효화해도 새로 받지 않고 그 요청을 재사용한다 — 화면을
  //   열자마자 가입하면 가입 전에 나간 조회의 NONE 이 최종 결과가 되어 '승인 대기' 대신 신청 버튼이 다시 보였다(PR #973 run
  //   40071454996 trace). 진행 중인 조회를 먼저 취소해 가입·탈퇴 뒤의 조회가 반드시 새로 나가게 한다.
  const refreshMembership = async () => {
    const keys = communityMemberKeys(cmntySn);
    await Promise.all(keys.map(queryKey => queryClient.cancelQueries({ queryKey })));
    await Promise.all(keys.map(queryKey => queryClient.invalidateQueries({ queryKey })));
  };

  /*
    [2026-09-08 PD-CMTY-001] 회원 자격이 처음으로 여는 기능 — 커뮤니티 귀속 게시판 목록.

    종전에는 이 화면의 '커뮤니티 게시글' 섹션이 아무 조회도 하지 않고 '아직 제공되지 않습니다'
    라고만 말했다. `tb_bbs_master.cmnty_sn` 과 `findByCmntySnAndUseYn` 은 있었지만 호출자가
    0 이었다(GAP-CMTY-001). 이제 서버가 승인된 회원에게만 목록을 내려준다.

    회원이 아닐 때는 **조회 자체를 하지 않는다** — 서버가 403 을 줄 것이 확실한 요청을 보내
    콘솔에 오류를 남길 이유가 없고, 화면은 어차피 안내를 보여 준다.
  */
  // 커뮤니티 게시판 목록 API 는 COMMUNITY_READ + (회원 || BOARD_READ_ALL || BBS_MST_READ_ALL),
  // 게시판 열기 링크는 (회원 || BOARD_READ_ALL) + BOARD_READ 와 맞춘다.
  const canReadCommunity = canPermission(user, 'COMMUNITY_READ');
  const canReadBoards = canPermission(user, 'BOARD_READ');
  const eligibleForCommunityBoards = membershipStatus === 'MEMBER' || canPermission(user, 'BOARD_READ_ALL');
  const canSeeBoards = canReadCommunity && (eligibleForCommunityBoards || canPermission(user, 'BBS_MST_READ_ALL'));
  const canOpenBoards = eligibleForCommunityBoards && canReadBoards;
  const {
    data: boards,
    isLoading: isBoardsLoading,
    error: boardsError,
  } = useQuery({
    queryKey: communityKeys.boards(cmntySn),
    queryFn: () => communityUserService.getCommunityBoards(cmntySn),
    enabled: canSeeBoards,
  });

  /**
   * 커뮤니티 가입 신청.
   *
   * 서버는 상태 위반을 구분해 돌려준다 — 비활성 커뮤니티는 409(RESOURCE_IN_USE),
   * 이미 가입/신청 중이면 409(DUPLICATE_RESOURCE). 그래서 성공·실패를 같은 문구로 뭉개지 않고
   * 서버 메시지를 그대로 보여 준다(A3 금지 항목과 같은 규율).
   *
   * [2026-08-28] 성공 문구에서 '관리자 승인 후 이용할 수 있습니다' 를 뺐었다 — 당시에는 그 승인 절차가
   * 존재하지 않았다(가입이 만드는 `mbrSttsCd='A'` 를 읽거나 옮기는 코드가 0건).
   * 승인·반려 API 와 관리자 화면이 생겨 이제는 사실이다 — 문구를 되살리되
   * 화면이 실제로 하는 일만 말한다(관리자가 승인하면 회원이 된다). 회원이 되어도 열리는 기능은 아직 없으므로
   * '이용할 수 있다' 고는 말하지 않는다.
   */
  const joinMutation = useMutation({
    mutationFn: () => communityUserService.joinCommunity(cmntySn),
    onSuccess: () => {
      toast('가입을 신청했습니다. 운영자나 관리자가 승인하면 회원이 됩니다.', 'success');
      void refreshMembership();
    },
    onError: (error: unknown) => {
      toast(failureMessage(error, '가입 신청 중 오류가 발생했습니다.'), 'error');
    },
  });

  const handleJoin = async () => {
    if (!canParticipate) return;
    await joinFlight.run(async () => {
      try {
        await joinMutation.mutateAsync();
      } catch {
        // mutation onError가 실패 안내를 소유하며 상세 화면은 그대로 유지한다.
      }
    });
  };

  /**
   * [2026-09-25] 본인 탈퇴. 종전에는 가입만 있고 나갈 길이 없었다(서버에 전이 메서드는 있었지만 경로가 없었다).
   * 회원 전용 게시판 접근이 끊기므로 destructive 확인을 거친다. 실패는 서버 메시지를 그대로 보여 준다.
   */
  const handleLeave = async () => {
    if (!canLeave) return;
    await leaveFlight.run(async () => {
      try {
        const ok = await confirm({
          title: '커뮤니티 탈퇴',
          message: '이 커뮤니티에서 탈퇴합니다. 회원 전용 게시판을 더 이상 볼 수 없고, 다시 이용하려면 새로 가입을 신청해 승인을 받아야 합니다.',
          confirmText: '탈퇴',
          variant: 'destructive',
        });
        if (!ok) return;
        await communityUserService.leaveCommunity(cmntySn);
        toast('커뮤니티에서 탈퇴했습니다.', 'success');
        void refreshMembership();
      } catch (error) {
        toast(failureMessage(error, '커뮤니티 탈퇴 중 오류가 발생했습니다.'), 'error');
      }
    });
  };

  const joinLabel = membershipStatus === 'WITHDRAWN' ? '다시 가입 신청' : '커뮤니티 가입 신청';

  if (!community) return null;

  return (
    <TooltipProvider delayDuration={0}>
      <div className="space-y-[var(--gap-hub-section)] pb-24">
        <PageHeader
          title={community.cmntyNm}
          breadcrumbs={[{ label: '소통·지식' }, { label: '커뮤니티', href: '/admin/help?tab=COMMUNITY' }, { label: '커뮤니티 목록', href: '/cop/cmy/selectCommunityList' }, { label: '상세 정보' }]}
          actions={
            <div className="flex items-center gap-2">
              <BackToListButton
                size="sm"
                fallback="/cop/cmy/selectCommunityList"
                origins={['/cop/cmy/selectCommunityList', '/admin/help']}
              />
              {membershipStatus === 'REQUESTED' ? (
                <span role="status" className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-warning/10 px-3 text-xs font-bold text-foreground">
                  <UserPlus size={16} aria-hidden="true" /> 가입 승인 대기 중
                </span>
              ) : membershipStatus === 'MEMBER' ? (
                <>
                  <span role="status" className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-success/10 px-3 text-xs font-bold text-success-emphasis">
                    <ShieldCheck size={16} aria-hidden="true" /> {isOperator ? '운영자' : '회원'}
                  </span>
                  {canLeave ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => { void handleLeave(); }}
                      disabled={leaveFlight.pending}
                      aria-busy={leaveFlight.pending || undefined}
                      aria-label={leaveFlight.pending ? '커뮤니티 탈퇴 중' : '커뮤니티 탈퇴'}
                      className="text-destructive-emphasis hover:text-destructive-emphasis"
                    >
                      <UserMinus size={16} aria-hidden="true" />
                      {leaveFlight.pending ? '탈퇴 중…' : '탈퇴'}
                    </Button>
                  ) : (
                    <span className="text-sm text-muted-foreground">탈퇴하려면 커뮤니티 운영자나 관리자에게 문의하세요.</span>
                  )}
                </>
              ) : membershipStatus === 'UNKNOWN' ? (
                <span role="status" className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-muted px-3 text-xs font-bold text-muted-foreground">
                  멤버십 상태 확인 필요
                </span>
              ) : !canParticipate ? (
                <span className="text-sm text-muted-foreground">커뮤니티 가입을 신청할 권한이 없습니다.</span>
              ) : (
                <Button
                  size="sm"
                  onClick={() => { void handleJoin(); }}
                  disabled={joinFlight.pending}
                  aria-busy={joinFlight.pending || undefined}
                  aria-label={joinFlight.pending ? `${joinLabel} 중` : joinLabel}
                >
                  <UserPlus size={16} aria-hidden="true" />
                  {joinFlight.pending ? '신청 중…' : joinLabel}
                </Button>
              )}
            </div>
          }
        />

        {/* [2026-08-26] 페이지 헤더가 두 겹이었다 — PageHeader 아래 HubHeader(`Space Detail` +
            `IDENTITY NODE: n` 문구)가 한 번 더 있었다. 거기 붙어 있던 두 버튼은 **onClick 이 없는
            죽은 컨트롤**이었다(G10). 공유 기능은 정의된 적이 없어 삭제하고, 가입 신청은 실제
            API(`POST /communities/{cmntySn}/join`)가 있으므로 페이지 헤더에서 배선한다. */}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-[var(--gap-hub-section)]">
          {/* Main Content Area */}
          <div className="min-w-0 lg:col-span-8 space-y-[var(--gap-hub-section)]">
            {/* [2026-08-28] 영문·의사코드 라벨을 업무 문구로 정정한다(ADR-0002 한국어 우선). */}
            <HubSectionCard
              title="커뮤니티 소개"
              description="커뮤니티 소개와 등록 정보입니다"
              icon={Info}
            >
              <div className="space-y-[var(--gap-hub-section)] py-6">
                <div className="space-y-6">
                   <h3 className="text-xs font-bold text-primary tracking-tight">소개</h3>
                   <div className="p-4 sm:p-10 bg-muted border-2 border-border rounded-[var(--radius-hub-widget)] shadow-inner relative overflow-hidden group">
                      <div className="absolute top-0 right-0 p-8 opacity-5 scale-150 rotate-12 text-primary">
                        <BookOpen size={120} />
                      </div>
                      <p className="wrap-anywhere text-lg sm:text-2xl font-bold tracking-tighter text-foreground leading-relaxed relative z-10">
                        &ldquo;{community.cmntyIntroCn || '등록된 소개 정보가 정의되지 않았습니다.'}&rdquo;
                      </p>
                   </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  {/*
                    [2026-08-28] 'Operational Manager = frstRegisterNm || System_Admin' 을 걷어냈다.
                    **서버는 frstRegisterNm 을 어떤 경로에서도 채우지 않는다** — CommunityDto.from()
                    이 frstRgtrId 만 매핑하고 그 필드는 빌더에서 빠져 있다(목록·상세·포틀릿 모두
                    같은 from() 을 쓴다). 그래서 모든 커뮤니티가 'System_Admin' 으로 보였다 —
                    바로 옆에서 지운 '42_Active_Entities' 와 정확히 같은 부류의 지어낸 값이다.
                    서버가 실제로 채우는 등록자 ID(BaseEntity 규약상 loginId)를 그대로 보여 준다.

                    [2026-09-26 DIP V9] 그 '등록자' 칸도 걷었다. 로그인 ID 는 사람에게 보여 줄 이름이 아니라
                    계정 식별자이고, 모든 회원에게 개설자의 로그인 ID 를 알리는 것은 계정 열거 표면이다
                    (메모보고 응답에 식별자를 싣지 않은 것과 같은 이유). 이름이 필요하면
                    서버가 이름을 싣도록 계약을 넓히는 것이 먼저다.
                  */}
                  <DetailBlock icon={<Calendar size={18} />} label="등록일" value={community.crtDt?.substring(0, 10) || '알 수 없음'} />
                  {/*
                    [2026-08-28] 'Member Count 42_Active_Entities' 제거.
                    **회원 수를 내려주는 API 가 없다** — /api/v1/communities 는 목록·상세·join 3개뿐이고
                    CommunityDto 에 회원 수 필드가 없다(실측). 고정 문자열을 실측값처럼 보여 주면
                    관리자가 그 숫자를 근거로 판단한다. 값을 지어내는 대신 노출하지 않는다.
                  */}
                  <DetailBlock icon={<Globe size={18} />} label="사용 여부" value={community.useYn === 'Y' ? '사용' : '미사용'} />
                </div>
              </div>
            </HubSectionCard>

            {/*
              [2026-09-08 PD-CMTY-001] '아직 제공되지 않습니다' 를 실제 목록으로 바꾼다.
              [2026-08-28] 그 이전에는 '등록된 게시글이 없습니다' 라고 단정했는데 이 섹션은 어떤
              조회도 하지 않았다 — 글이 있는 커뮤니티에서도 비었다고 말했다. 지금은 조회하고,
              조회할 수 없는 사람에게는 그 이유를 말한다.
            */}
            <HubSectionCard
              title="커뮤니티 게시판"
              description="이 커뮤니티에 귀속된 게시판입니다. 회원만 볼 수 있습니다."
              icon={MessageSquare}
            >
              {!canSeeBoards ? (
                <div className="flex flex-col items-center justify-center gap-4 py-16 text-center border-2 border-dashed border-border rounded-[var(--radius-hub-section)] bg-muted/30">
                  <BookOpen size={32} className="text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-bold text-muted-foreground">
                    {membershipStatus === 'REQUESTED'
                      ? '가입 승인을 기다리는 중입니다. 승인되면 이 커뮤니티의 게시판이 보입니다.'
                      : canParticipate && membershipStatus === 'WITHDRAWN'
                        ? '탈퇴한 커뮤니티입니다. 다시 가입을 신청해 승인되면 게시판이 보입니다.'
                        : '이 커뮤니티의 게시판은 승인된 회원만 볼 수 있습니다.'}
                  </p>
                </div>
              ) : isBoardsLoading ? (
                <p className="py-16 text-center text-sm text-muted-foreground">게시판을 불러오는 중…</p>
              ) : boardsError ? (
                <p role="alert" className="py-16 text-center text-sm font-bold text-destructive-emphasis">
                  게시판 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
                </p>
              ) : (boards ?? []).length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-4 py-16 text-center border-2 border-dashed border-border rounded-[var(--radius-hub-section)] bg-muted/30">
                  <BookOpen size={32} className="text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-bold text-muted-foreground">이 커뮤니티에 등록된 게시판이 없습니다.</p>
                </div>
              ) : (
                <ul className="space-y-3 py-4">
                  {(boards ?? []).map((board) => (
                    <li key={board.bbsId}>
                      {canOpenBoards ? (
                        <Link
                          href={`/admin/community/boards/select-board-list?bbsId=${encodeURIComponent(board.bbsId)}`}
                          className="flex items-center gap-4 rounded-[var(--radius-hub-widget)] border border-border bg-card px-6 py-4 transition-all hover:bg-muted"
                        >
                          <BookOpen size={20} className="shrink-0 text-primary" aria-hidden="true" />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-bold text-foreground">
                              {board.bbsTtl || board.bbsId}
                            </span>
                            {board.bbsExpln ? (
                              <span className="block truncate text-xs text-muted-foreground">{board.bbsExpln}</span>
                            ) : null}
                          </span>
                        </Link>
                      ) : (
                        <div className="flex items-center gap-4 rounded-[var(--radius-hub-widget)] border border-border bg-muted/30 px-6 py-4">
                          <BookOpen size={20} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-bold text-foreground">
                              {board.bbsTtl || board.bbsId}
                            </span>
                            {board.bbsExpln ? (
                              <span className="block truncate text-xs text-muted-foreground">{board.bbsExpln}</span>
                            ) : null}
                          </span>
                          <span className="shrink-0 text-xs font-medium text-muted-foreground">
                            {eligibleForCommunityBoards ? '게시판 조회 권한이 없습니다' : '회원만 열 수 있습니다'}
                          </span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </HubSectionCard>

            {isOperator ? (
              <HubSectionCard
                title="커뮤니티 운영"
                description="이 커뮤니티의 가입 신청·회원·소개를 관리합니다. 운영자만 볼 수 있습니다."
                icon={Settings}
              >
                <CommunityOperatorPanel key={cmntySn} cmntySn={cmntySn} community={community} />
              </HubSectionCard>
            ) : null}
          </div>

          {/* Sidebar Area */}
          <div className="min-w-0 lg:col-span-4 space-y-[var(--gap-hub-section)]">
            <div className="rounded-[var(--radius-hub-section)] bg-surface-inverse text-surface-inverse-foreground p-12 space-y-10 shadow-2xl relative overflow-hidden group border-none">
              <div className="absolute top-0 right-0 p-16 opacity-5 scale-150 rotate-12">
                <Settings size={240} className="text-primary" />
              </div>
              <div className="relative z-10 space-y-8 text-center">
                <div className="w-20 h-11 bg-white/10 rounded-[var(--radius-hub-item)] flex items-center justify-center mx-auto border border-white/5 shadow-inner">
                  <ShieldCheck size={40} className="text-primary" />
                </div>
                <div className="space-y-4">
                  {/*
                    [2026-08-28] '_ SECURITY POLICY / 가입 승인 필요 / 내부 임직원 전용' 을 걷어냈다.
                    당시에는 승인 절차가 없었고, '내부 임직원 전용' 을 집행하는 게이트도 없었다(가입 API 는
                    인증 사용자면 통과한다 — 지금도 그렇다).
                    승인 절차가 생겼다(관리자 '커뮤니티 관리 → 회원 관리'). 화면은
                    실제 절차만 말한다 — 임직원 전용 같은 집행되지 않는 정책은 여전히 표방하지 않는다.
                  */}
                  <h2 className="text-lg font-bold tracking-tight leading-tight">
                    {membershipStatus === 'MEMBER'
                      ? (isOperator ? '운영자 안내' : '회원 안내')
                      : membershipStatus === 'REQUESTED'
                        ? '가입 승인 대기'
                        : canParticipate ? '가입 신청' : '가입 안내'}
                  </h2>
                  <p className="text-xs text-white/60 font-bold tracking-tight leading-relaxed">
                    {membershipStatus === 'MEMBER'
                      ? (isOperator ? '이 커뮤니티의 운영자입니다. 아래 커뮤니티 운영에서 가입 신청과 회원을 관리합니다.' : '이 커뮤니티의 회원입니다.')
                      : membershipStatus === 'REQUESTED'
                        ? '가입 신청이 접수되었습니다. 운영자나 관리자가 승인하면 회원이 됩니다.'
                        : !canParticipate
                          ? '가입 권한은 관리자에게 문의하세요.'
                          : membershipStatus === 'WITHDRAWN'
                            ? '탈퇴한 커뮤니티입니다. 다시 신청하면 운영자나 관리자가 검토해 승인하거나 반려합니다.'
                            : '신청하면 운영자나 관리자가 검토해 승인하거나 반려합니다.'}
                    <br />
                    {/* [2026-09-08 PD-CMTY-001] 회원 전용 게시판이 생겼으므로 미제공 고지를 걷는다. */}
                    회원이 되면 이 커뮤니티에 귀속된 게시판을 이용할 수 있습니다.
                  </p>
                </div>
                {/*
                  [2026-08-28] 'ADMIN_PANEL_LOGIN' 버튼 제거 — onClick·href 가 없어 눌러도 아무 일이
                  일어나지 않았고, 가리키던 대상 라우트가 정의된 적도 없다.
                */}
              </div>
            </div>

            {/*
              [2026-08-28] 'Member_Pulse' 패널 통째 제거.
              하드코딩한 다섯 명(_ Active_Entity_1~5)을 'Live' 라벨과 초록 점으로 **접속 중인 실제
              회원처럼** 보여 주고 있었다. 회원 목록을 내려주는 API 는 없고
              (CommunityUserRepository.findByIdCmntySn 은 main 소스에서 호출자 0건),
              'VIEW_ALL_ENTITIES' 버튼도 onClick·href 가 없어 죽어 있었다.
              실측 데이터가 생기면 그때 되살린다 — 지금은 없는 것을 있는 척하지 않는다.
            */}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

function DetailBlock({ icon, label, value }: { icon: React.ReactNode, label: string, value: string }) {
  return (
    <div className="p-8 rounded-[var(--radius-hub-widget)] bg-muted border border-border group relative overflow-hidden">
      <div className="absolute top-0 right-0 p-6 opacity-[0.03] scale-150 rotate-12 text-primary">
        {icon}
      </div>
      <h3 className="text-xs font-bold text-muted-foreground tracking-tight flex items-center gap-3 mb-4 relative z-10">
        {icon} {label}
      </h3>
      <p className="text-xl font-bold tracking-tighter text-foreground truncate relative z-10">
        {value}
      </p>
    </div>
  );
}
