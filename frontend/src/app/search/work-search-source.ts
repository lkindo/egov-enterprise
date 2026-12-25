import { ListTodo } from 'lucide-react';
import type { SearchHits, SearchSource } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';

const MAX_RESULTS = 10;

/** 부서 업무 화면의 '부서 전체' 범위를 업무 이름으로 찾는다. */
async function searchWork(keyword: string): Promise<SearchHits> {
  const page = await deptJobUserService.getDeptJobList({
    scope: 'dept', searchCondition: '0', searchWrd: keyword, page: 1, size: MAX_RESULTS,
  });
  return {
    hits: page.list.map((job) => ({
      key: String(job.deptTaskSn),
      title: job.deptTaskNm?.trim() || '(제목 없음)',
      href: `/smart-toolkit/dept-job/${job.deptTaskSn}`,
      facts: [
        `담당자 ${job.picNm || '없음'}`,
        ...(job.ddlnYmd ? [`마감 ${toDisplayYmd(job.ddlnYmd)}`] : []),
      ],
    })),
    more: page.total > page.list.length,
  };
}

/** 통합 검색의 업무 칸. 부서 업무는 core 라 확장 자리에 기여하지 않고 검색 화면이 직접 갖는다. */
export const WORK_SEARCH_SOURCE: SearchSource = {
  id: 'work',
  order: 20,
  label: '업무',
  icon: ListTodo,
  field: '제목',
  listHref: '/smart-toolkit/dept-job',
  search: searchWork,
  visibleWhen: { permissions: ['DEPT_JOB_READ'] },
};
