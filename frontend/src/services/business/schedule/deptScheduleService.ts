import { ApiService } from '@/services/core/ApiService';
import { PageResponse } from '@/types/foundation/system';
import { DeptSchedule, FollowingInvitation, FollowingSchedule, ScheduleSearchParams } from '@/types/business/schedule';
import type { GeneratedOperationRequest } from '@/types/generated-operations';
import {
  createScheduleOperation,
  deleteFollowingSchedulesOperation,
  deleteScheduleOperation,
  getDeptScheduleListOperation,
  getMonthlyScheduleOperation,
  getScheduleByDateRangeOperation,
  getScheduleOperation,
  respondAttendanceOperation,
  respondFollowingAttendanceOperation,
  searchSchedulesOperation,
  updateFollowingSchedulesOperation,
  updateScheduleOperation,
} from '@/types/generated-operations';

/** 함께 바꿀 회차는 번호와 버전만 보낸다. */
const chosen = (following: readonly FollowingSchedule[]) => following.map(({ schdlSn, version }) => ({ schdlSn, version }));

/**
 * 부서 일정 관리 서비스
 * 백엔드 ScheduleApiController (business-suite)와 연동
 */
class DeptScheduleService extends ApiService {
  /**
   * 부서 일정 목록 조회
   * @param params 검색 파라미터
   * @returns 일정 페이지 결과
   */
  public async getDeptScheduleList(params: ScheduleSearchParams = {}): Promise<PageResponse<DeptSchedule>> {
    // [ADR-0036] 서버가 page(1부터)·size 를 받는다 — 종전 pageIndex·pageUnit 으로 옮겨 담던 변환을 걷었다.
    return this.executeGenerated(getDeptScheduleListOperation, {
      query: {
        ...(params.page !== undefined ? { page: params.page } : {}),
        ...(params.size !== undefined ? { size: params.size } : {}),
        ...(params.schdlNm !== undefined ? { schdlNm: params.schdlNm } : {}),
        ...(params.startDate ? { startDate: params.startDate } : {}),
        ...(params.endDate ? { endDate: params.endDate } : {}),
        ...(params.sortBy ? { sortBy: params.sortBy } : {}),
        ...(params.sortDir ? { sortDir: params.sortDir } : {}),
      },
    }) as Promise<PageResponse<DeptSchedule>>;
  }

  /**
   * 월별 일정 데이터 조회
   * @param params yearMonth는 yyyyMM 형식이다. 하이픈을 포함하면 서버가 400으로 거부한다.
   * @returns 일정 배열 (PageResponse 봉투가 아니라 배열이 그대로 온다)
   */
  public async getDeptScheduleMonthList(params: { yearMonth: string }): Promise<DeptSchedule[]> {
    return this.executeGenerated(getMonthlyScheduleOperation, { query: params }) as Promise<DeptSchedule[]>;
  }

  /** 월별 캘린더에 보이는 일정을 이름으로 찾는다(통합 검색). 반복 일정은 서버가 한 건으로 묶는다. */
  public async searchSchedules(keyword: string) {
    return this.executeGenerated(searchSchedulesOperation, { query: { keyword } });
  }

  /**
   * 기간 내 일정 조회
   * @param startDate 시작일
   * @param endDate 종료일
   * @returns 일정 배열
   */
  public async getDeptScheduleByRange(startDate: string, endDate: string): Promise<DeptSchedule[]> {
    return this.executeGenerated(getScheduleByDateRangeOperation, {
      query: { startDate, endDate },
    }) as Promise<DeptSchedule[]>;
  }

  /**
   * 일정 상세 조회
   * @param schdlSn 일정 일련번호
   * @returns 일정 상세 정보
   */
  public async getDeptSchedule(schdlSn: number): Promise<DeptSchedule> {
    return this.executeGenerated(getScheduleOperation, {
      path: { schdlSn },
    }) as Promise<DeptSchedule>;
  }

  /**
   * 일정 등록
   * @param schedule 일정 정보. 날짜(schdlBgngYmd/schdlEndYmd)는 'yyyyMMdd' 8자여야 한다(@Size(max=8)).
   *   PK·담당자·부서·감사 필드는 서버가 생성하므로 요청에 포함하지 않는다.
   * @returns 생성된 일정의 숫자 일련번호
   */
  public async createDeptSchedule(schedule: GeneratedOperationRequest<'createSchedule'>): Promise<number> {
    return this.executeGenerated(createScheduleOperation, {
      body: schedule,
    });
  }

  /**
   * 일정 수정
   * @param schdlSn 일정 일련번호
   * @param schedule 수정할 일정 정보
   */
  public async updateDeptSchedule(schdlSn: number, schedule: GeneratedOperationRequest<'updateSchedule'>): Promise<void> {
    return this.executeGenerated(updateScheduleOperation, {
      path: { schdlSn },
      body: schedule,
    });
  }

  /**
   * 지금 일정과 고른 이후 회차를 함께 수정한다. 하나라도 그 사이 바뀌었으면 서버가 409 로 전부 거부한다.
   * @param following 상세 조회가 준 회차 가운데 내용이 같은 것(번호와 버전)
   */
  public async updateFollowingDeptSchedules(
    schdlSn: number,
    schedule: GeneratedOperationRequest<'updateFollowingSchedules'>['schedule'],
    following: readonly FollowingSchedule[],
  ): Promise<void> {
    return this.executeGenerated(updateFollowingSchedulesOperation, {
      path: { schdlSn },
      body: { schedule, following: chosen(following) },
    });
  }

  /** 지금 일정과 고른 이후 회차를 함께 지운다. */
  public async deleteFollowingDeptSchedules(schdlSn: number, version: number, following: readonly FollowingSchedule[]): Promise<void> {
    return this.executeGenerated(deleteFollowingSchedulesOperation, {
      path: { schdlSn },
      body: { version, following: chosen(following) },
    });
  }

  /** 지금 일정과 고른 이후 회차에 본인의 같은 답을 한다. 화면이 읽은 답도 보내, 다른 창에서 방금 한 답을 덮지 않는다. */
  public async respondFollowingDeptScheduleAttendance(
    schdlSn: number,
    atndRspnsCd: 'ACCEPT' | 'DECLINE',
    version: number,
    myAtndRspnsCd: FollowingInvitation['atndRspnsCd'],
    following: readonly FollowingInvitation[],
  ): Promise<void> {
    return this.executeGenerated(respondFollowingAttendanceOperation, {
      path: { schdlSn },
      body: { atndRspnsCd, version, myAtndRspnsCd, following: following.map((row) => ({ schdlSn: row.schdlSn, version: row.version, atndRspnsCd: row.atndRspnsCd })) },
    });
  }

  /**
   * 참석자 본인의 참석·불참 응답
   * @param schdlSn 일정 일련번호
   * @param atndRspnsCd ACCEPT 참석 · DECLINE 불참
   * @param version 읽은 버전. 그 사이 일정이 바뀌었으면 서버가 409 로 거부한다.
   */
  public async respondDeptScheduleAttendance(schdlSn: number, atndRspnsCd: 'ACCEPT' | 'DECLINE', version: number): Promise<void> {
    return this.executeGenerated(respondAttendanceOperation, {
      path: { schdlSn },
      body: { atndRspnsCd, version },
    });
  }

  /**
   * 일정 삭제
   * @param schdlSn 일정 일련번호
   * @param version 읽은 버전(낙관적 잠금)
   */
  public async deleteDeptSchedule(schdlSn: number, version: number): Promise<void> {
    return this.executeGenerated(deleteScheduleOperation, {
      path: { schdlSn },
      query: { version },
    });
  }
}

export const deptScheduleService = new DeptScheduleService();

export const getDeptScheduleList = deptScheduleService.getDeptScheduleList.bind(deptScheduleService);
export const getDeptScheduleMonthList = deptScheduleService.getDeptScheduleMonthList.bind(deptScheduleService);
export const getDeptSchedule = deptScheduleService.getDeptSchedule.bind(deptScheduleService);
export const createDeptSchedule = deptScheduleService.createDeptSchedule.bind(deptScheduleService);
export const updateDeptSchedule = deptScheduleService.updateDeptSchedule.bind(deptScheduleService);
export const updateFollowingDeptSchedules = deptScheduleService.updateFollowingDeptSchedules.bind(deptScheduleService);
export const deleteFollowingDeptSchedules = deptScheduleService.deleteFollowingDeptSchedules.bind(deptScheduleService);
export const respondFollowingDeptScheduleAttendance = deptScheduleService.respondFollowingDeptScheduleAttendance.bind(deptScheduleService);
export const respondDeptScheduleAttendance = deptScheduleService.respondDeptScheduleAttendance.bind(deptScheduleService);
export const deleteDeptSchedule = deptScheduleService.deleteDeptSchedule.bind(deptScheduleService);
