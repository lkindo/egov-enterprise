import { ApiService } from '@/services/core/ApiService';
import { PageResponse } from '@/types/foundation/system';
import {
  type DeptJobBoxInput,
  type DeptJobBxVO,
  type DeptJobCommentVO,
  type DeptJobDueFilter,
  type DeptJobInput,
  type DeptJobListStatus,
  type DeptJobPriorityCode,
  type DeptJobSearchCondition,
  type DeptJobSortBy,
  type DeptJobSortDir,
  type DeptJobStatusCode,
  type DeptJobVO,
} from '@/types/business/deptJob';
import { AxiosRequestConfig } from 'axios';
import {
  changeDeptJobStatusOperation,
  createDeptJobBoxOperation,
  createDeptJobCommentOperation,
  createDeptJobOperation,
  deleteDeptJobBoxOperation,
  deleteDeptJobCommentOperation,
  deleteDeptJobOperation,
  getDeptJobBoxListOperation,
  getDeptJobBoxOperation,
  getDeptJobCommentsOperation,
  getDeptJobListOperation,
  getDeptJobOperation,
  reassignDeptJobOperation,
  updateDeptJobBoxOperation,
  updateDeptJobOperation,
} from '@/types/generated-operations';

/**
 * 부서업무 관리 서비스(User)
 * 백엔드 DeptJobApiController 연동 (/api/v1/dept-jobs)
 */
class DeptJobUserService extends ApiService {
  /**
   * 부서 업무함 목록 조회
   */
  async getDeptJobBoxes(
    params: { 
      /** 1부터 세는 페이지 번호(ADR-0036). */
      page?: number; 
      size?: number; 
      searchWrd?: string;
      deptId?: string;
      assignableOnly?: boolean;
    }, 
    config?: AxiosRequestConfig
  ): Promise<PageResponse<DeptJobBxVO>> {
    return this.executeGenerated(getDeptJobBoxListOperation, {
      query: {
        ...(params.page !== undefined ? { page: params.page } : {}),
        ...(params.size !== undefined ? { size: params.size } : {}),
        ...(params.searchWrd !== undefined ? { searchWrd: params.searchWrd } : {}),
        ...(params.deptId !== undefined ? { deptId: params.deptId } : {}),
        ...(params.assignableOnly !== undefined ? { assignableOnly: params.assignableOnly } : {}),
      },
      config,
    }) as Promise<PageResponse<DeptJobBxVO>>;
  }

  /**
   * 부서 업무함 상세 조회
   */
  async getDeptJobBox(
    deptTaskBoxSn: number,
    config?: AxiosRequestConfig & { assignableOnly?: boolean },
  ): Promise<DeptJobBxVO> {
    const { assignableOnly, ...axiosConfig } = config ?? {};
    return this.executeGenerated(getDeptJobBoxOperation, {
      path: { deptTaskBoxSn },
      ...(assignableOnly !== undefined ? { query: { assignableOnly } } : {}),
      config: Object.keys(axiosConfig).length > 0 ? axiosConfig : undefined,
    }) as Promise<DeptJobBxVO>;
  }

  /**
   * 부서 업무함 등록
   */
  async createDeptJobBox(data: DeptJobBoxInput, config?: AxiosRequestConfig): Promise<number> {
    return this.executeGenerated(createDeptJobBoxOperation, {
      body: data,
      config,
    });
  }

  /**
   * 부서 업무함 수정
   */
  async updateDeptJobBox(deptTaskBoxSn: number, data: DeptJobBoxInput, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateDeptJobBoxOperation, {
      path: { deptTaskBoxSn },
      body: data,
      config,
    });
  }

  /**
   * 부서 업무함 삭제
   */
  async deleteDeptJobBox(deptTaskBoxSn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteDeptJobBoxOperation, {
      path: { deptTaskBoxSn },
      query: { version },
      config,
    });
  }

  /**
   * 부서 업무 목록 조회
   */
  async getDeptJobList(
    params: {
      /** 1부터 세는 페이지 번호(ADR-0036) */
      page?: number;
      /** 페이지당 건수 */
      size?: number;
      searchWrd?: string;
      /**
       * '0' 업무명 · '1' 업무 내용 · '2' 담당자(이름·로그인 ID·고유 ID).
       * 생략 시 컨트롤러가 '0'(업무명)으로 처리하지만 호출 의도가 드러나도록 검색 시 함께 보낸다.
       */
      searchCondition?: DeptJobSearchCondition;
      deptTaskBoxSn?: number;
      /** true 이면 업무함 미지정 업무만 조회한다(deptTaskBoxSn·deptId 와 병행 불가). */
      unassignedBox?: boolean;
      deptId?: string;
      /**
       * 소유 스코프. 'mine'(기본) = 내가 담당자인 업무만, 'dept' = 부서 전체.
       * 서버도 미지정 시 'mine' 으로 해석하지만, 의도가 드러나도록 항상 명시해 보낸다
       * (서버 기본값이 바뀌어도 화면 토글 상태가 그대로 반영되게).
       */
      scope?: 'mine' | 'dept';
      /** 상태 구분. 생략하면 서버가 전체를 최근 등록 순으로 준다. */
      status?: DeptJobListStatus;
      /** 기한 필터(한국 날짜 기준, 완료 업무 제외). */
      dueState?: DeptJobDueFilter;
      /** 우선순위 필터('1' 높음 · '2' 보통 · '3' 낮음). */
      priority?: DeptJobPriorityCode;
      /** 세부 상태 필터('TODO' · 'DOING' · 'DONE'). */
      taskStatus?: DeptJobStatusCode;
      /** 서버 정렬 기준(인덱스 허용 목록: ddlnYmd · deptTaskSn). */
      sortBy?: DeptJobSortBy;
      /** 서버 정렬 방향('asc' · 'desc'). sortBy 없이 단독으로 보내면 400 이다. */
      sortDir?: DeptJobSortDir;
    },
    config?: AxiosRequestConfig
  ): Promise<PageResponse<DeptJobVO>> {
    // [ADR-0036] 서버가 다른 목록과 같은 page(1부터)·size 를 받는다 — 종전 pageIndex·pageUnit 이름을 걷었다.
    return this.executeGenerated(getDeptJobListOperation, {
      query: {
        page: params.page ?? 1,
        size: params.size ?? 10,
        scope: params.scope ?? 'mine',
        ...(params.status ? { status: params.status } : {}),
        ...(params.searchWrd ? { searchWrd: params.searchWrd } : {}),
        ...(params.searchCondition ? { searchCondition: params.searchCondition } : {}),
        ...(params.unassignedBox ? { unassignedBox: true } : {}),
        ...(params.deptTaskBoxSn ? { deptTaskBoxSn: params.deptTaskBoxSn } : {}),
        ...(params.deptId ? { deptId: params.deptId } : {}),
        ...(params.dueState ? { dueState: params.dueState } : {}),
        ...(params.priority ? { priority: params.priority } : {}),
        ...(params.taskStatus ? { taskStatus: params.taskStatus } : {}),
        ...(params.sortBy ? { sortBy: params.sortBy } : {}),
        ...(params.sortBy && params.sortDir ? { sortDir: params.sortDir } : {}),
      },
      config,
    }) as Promise<PageResponse<DeptJobVO>>;
  }

  /**
   * 부서 업무 상세 조회
   */
  async getDeptJob(deptTaskSn: number, config?: AxiosRequestConfig): Promise<DeptJobVO> {
    return this.executeGenerated(getDeptJobOperation, {
      path: { deptTaskSn },
      config,
    }) as Promise<DeptJobVO>;
  }

  /**
   * 부서 업무 등록
   */
  async createDeptJob(data: DeptJobInput, config?: AxiosRequestConfig): Promise<number> {
    // 서버가 채번한 식별자를 돌려준다(등록 직후 상세로 이동하기 위해 필요).
    return this.executeGenerated(createDeptJobOperation, {
      body: data,
      config,
    });
  }

  /**
   * 부서 업무 수정
   */
  async updateDeptJob(deptTaskSn: number, data: DeptJobInput, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateDeptJobOperation, {
      path: { deptTaskSn },
      body: data,
      config,
    });
  }

  /**
   * 부서 업무 삭제. 화면이 읽은 버전을 보내 그 사이 바뀐 업무를 모르고 지우지 않게 한다(다르면 409).
   */
  async deleteDeptJob(deptTaskSn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteDeptJobOperation, {
      path: { deptTaskSn },
      query: { version },
      config,
    });
  }

  /**
   * 담당자만 다시 지정한다(2026-10-01 결정 22). 등록자는 맡긴 업무의 담당자를 바꿀 수 있지만 내용은 고칠 수 없다.
   * picId 는 esntlId 다(로그인 ID 가 아니다).
   */
  async reassignDeptJob(deptTaskSn: number, picId: string, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(reassignDeptJobOperation, {
      path: { deptTaskSn },
      body: { picId, version },
      config,
    });
  }

  /** 상태만 바꾼다. 업무 수정(PUT)은 상태를 받지 않는다. */
  async changeDeptJobStatus(
    deptTaskSn: number,
    deptTaskSttsCd: DeptJobStatusCode,
    version: number,
    config?: AxiosRequestConfig,
  ): Promise<void> {
    return this.executeGenerated(changeDeptJobStatusOperation, {
      path: { deptTaskSn },
      body: { deptTaskSttsCd, version },
      config,
    });
  }

  /** 업무 댓글 한 쪽(최근에 쓴 것부터). */
  async getDeptJobComments(
    deptTaskSn: number,
    params: { page: number; size: number },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<DeptJobCommentVO>> {
    return this.executeGenerated(getDeptJobCommentsOperation, {
      path: { deptTaskSn },
      query: { page: params.page, size: params.size },
      config,
    });
  }

  async createDeptJobComment(deptTaskSn: number, cmntCn: string, config?: AxiosRequestConfig): Promise<number> {
    return this.executeGenerated(createDeptJobCommentOperation, {
      path: { deptTaskSn },
      body: { cmntCn },
      config,
    });
  }

  async deleteDeptJobComment(deptTaskSn: number, deptTaskCmntSn: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteDeptJobCommentOperation, {
      path: { deptTaskSn, deptTaskCmntSn },
      config,
    });
  }
}

export const deptJobUserService = new DeptJobUserService();
