'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { homeKeys } from '@/queries/home-keys';
import { useAuth } from '@/contexts/AuthContext';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { HomeSummaryCard, useSummaryValue } from './HomeSummaryCard';

/**
 * 업무 홈의 '내 담당 업무' 카드(core, 2026-10-20). 부서 업무는 core 기능이라 home-sections 기여가 아니라 업무 홈 셸이 직접 그린다 —
 * 나의 업무 탭 줄의 core 탭(업무 관리)과 같은 방식이다. 셸은 이 카드가 부르는 부서 업무 목록 API 의 권한(DEPT_JOB_READ)이 있을 때만
 * 그린다.
 *
 * 원천은 부서 업무 화면(/smart-toolkit/dept-job)의 기본 목록과 같은 조회(scope=mine — 내가 담당자인 업무, status=open — 끝나지 않은 업무)이고,
 * 값은 그 전체 건수다. 완료한 업무는 세지 않는다. 마감이 빠른 두 건의 이름을 덧붙인다(순서는 서버가 정한다).
 */
const MAX_ITEMS = 2;

export function DeptJobHomeCard() {
  const t = useTranslations('home');
  const { user } = useAuth();
  const jobs = useQuery({
    queryKey: [...homeKeys.all, 'dept-jobs-mine', user?.id] as const,
    queryFn: () => deptJobUserService.getDeptJobList({ page: 1, size: MAX_ITEMS, scope: 'mine', status: 'open' }),
    retry: false,
    // 홈에 들어올 때마다 다시 센다 — 담당 업무는 부서 업무 화면의 등록·수정·완료·삭제와 다른 사람의 담당 지정으로 바뀌고, 그쪽은 이 키를 무효화하지 않는다.
    staleTime: 0,
    // 홈 카드의 보조 조회다 — 첫 5xx 도 오류 경계로 올리지 않고 카드 안에서 '조회 실패'로 말한다.
    throwOnError: false,
  });
  const value = useSummaryValue(jobs, jobs.data?.total);
  return (
    <HomeSummaryCard
      href="/smart-toolkit/dept-job"
      label={t('deptJobLabel')}
      value={value}
      items={(jobs.data?.list ?? []).slice(0, MAX_ITEMS).map(job => job.deptTaskNm || t('deptJobFallback'))}
    />
  );
}
