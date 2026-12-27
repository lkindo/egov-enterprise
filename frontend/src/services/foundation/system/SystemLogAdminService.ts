import { ApiService } from '@/services/core/ApiService';
import { requirePageResponse } from '@/services/core/page-response';
import type {
  LoginLog,
  PageResponse,
  PrivacyLog,
  SearchParams,
  SysLog,
  UserLog,
  WebLog,
} from '@/types/foundation/system';
import type { AxiosRequestConfig } from 'axios';
import type { operations } from '@/types/generated-api';
import {
  getLoginLogListOperation,
  getLoginLogOperation,
  getPrivacyLogListOperation,
  getSysLogListOperation,
  getSysLogOperation,
  getUserLogListOperation,
  getWebLogListOperation,
} from '@/types/generated-operations';

type LogSearchQuery = NonNullable<operations['getSysLogList']['parameters']['query']>;

const LOG_QUERY_KEYS = [
  'searchCondition',
  'searchKeyword',
  'searchUseYn',
  'page',
  'size',
  'searchKeywordFrom',
  'searchKeywordTo',
] as const satisfies readonly (keyof LogSearchQuery)[];

/**
 * 목록 화면의 조회 조건을 BaseSearchDto 의 생성 query 로 옮긴다. `page` 는 1부터이고 화면·서버가 같은 번호를 쓴다(ADR-0036) —
 * 변환하지 않는다. 검색어는 화면 어휘 `searchWrd` 를 서버 이름 `searchKeyword` 로 옮겨 담는다.
 */
function normalizeLogSearchParams(params: SearchParams): LogSearchQuery {
  const query: LogSearchQuery = {};
  const generatedParams = params as Partial<LogSearchQuery>;
  for (const key of LOG_QUERY_KEYS) {
    const value = generatedParams[key];
    if (value !== undefined) Object.assign(query, { [key]: value });
  }
  query.page = params.page ?? 1;
  query.searchKeyword = params.searchKeyword ?? params.searchWrd ?? '';
  return query;
}

/**
 * 시스템 로그 관리 서비스 (Admin)
 */
class SystemLogAdminService extends ApiService {
  /**
   * 시스템 로그 목록 조회
   */
  async getSystemLogs(
    params: ({ page?: number; size?: number; searchWrd?: string } | SearchParams) & {
      sortBy?: 'ocrnYmd' | 'dmndId';
      sortDir?: 'asc' | 'desc';
    },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<SysLog>> {
    const { sortBy, sortDir, ...search } = params;
    const response = await this.executeGenerated(getSysLogListOperation, {
      query: {
        ...normalizeLogSearchParams(search as SearchParams),
        ...(sortBy ? { sortBy } : {}),
        ...(sortBy && sortDir ? { sortDir } : {}),
      },
      config,
    });
    return requirePageResponse<SysLog>(response, '로그');
  }

  /**
   * 시스템 로그 상세 조회
   */
  async getSystemLog(sysLogSn: number, config?: AxiosRequestConfig): Promise<SysLog> {
    return this.executeGenerated(getSysLogOperation, { path: { sysLogSn }, config });
  }

  /**
   * 로그인 로그 목록 조회. `sortDir` 을 주면 접속일시(sortBy=crtDt)로 서버가 목록 전체를 정렬하며, 주지 않으면 최신순이다.
   */
  async getLoginLogs(
    params: ({ page?: number; size?: number; searchWrd?: string } | SearchParams) & { sortDir?: 'asc' | 'desc' },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<LoginLog>> {
    const { sortDir, ...search } = params;
    const response = await this.executeGenerated(getLoginLogListOperation, {
      query: { ...normalizeLogSearchParams(search), ...(sortDir ? { sortBy: 'crtDt', sortDir } : {}) },
      config,
    });
    return requirePageResponse<LoginLog>(response, '로그');
  }

  /**
   * 로그인 로그 상세 조회
   */
  async getLoginLog(lgnSn: number, config?: AxiosRequestConfig): Promise<LoginLog> {
    return this.executeGenerated(getLoginLogOperation, { path: { lgnSn }, config });
  }

  /**
   * 개인정보 접근 로그 목록 조회
   */
  async getPrivacyLogs(
    params: SearchParams & { sortBy?: 'inqDt'; sortDir?: 'asc' | 'desc' },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<PrivacyLog>> {
    const { sortBy, sortDir, ...search } = params;
    const response = await this.executeGenerated(getPrivacyLogListOperation, {
      query: {
        ...normalizeLogSearchParams(search),
        ...(sortBy ? { sortBy } : {}),
        ...(sortBy && sortDir ? { sortDir } : {}),
      },
      config,
    });
    return requirePageResponse<PrivacyLog>(response, '로그');
  }

  /**
   * 사용자 로그 목록 조회 (관리자용)
   */
  async getUserLogs(
    params: SearchParams & { sortBy?: 'ocrnYmd'; sortDir?: 'asc' | 'desc' },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<UserLog>> {
    const { sortBy, sortDir, ...search } = params;
    const response = await this.executeGenerated(getUserLogListOperation, {
      query: {
        ...normalizeLogSearchParams(search),
        ...(sortBy ? { sortBy } : {}),
        ...(sortBy && sortDir ? { sortDir } : {}),
      },
      config,
    });
    return requirePageResponse<UserLog>(response, '로그');
  }

  /**
   * 웹 로그 목록 조회 (HTTP 요청 로그)
   */
  async getWebLogs(
    params: SearchParams & { sortBy?: 'occrYmd' | 'webLogSn'; sortDir?: 'asc' | 'desc' },
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<WebLog>> {
    const { sortBy, sortDir, ...search } = params;
    const response = await this.executeGenerated(getWebLogListOperation, {
      query: {
        ...normalizeLogSearchParams(search),
        ...(sortBy ? { sortBy } : {}),
        ...(sortBy && sortDir ? { sortDir } : {}),
      },
      config,
    });
    return requirePageResponse<WebLog>(response, '로그');
  }

  /*
   * 전송 로그(getTransferLogs)는 두지 않는다 (2026-08-05 제거).
   *
   * 이 메서드는 `/transfer` 를 쳤으나 백엔드에 대응 엔드포인트가 없었고, 더 근본적으로
   * **테이블도 엔티티도 존재한 적이 없다**(DB 90개 테이블 전수 확인). 즉 "구현이 안 된 것"이
   * 아니라 **무엇을 전송 로그로 기록할지 정의된 적이 없는 것**이다.
   *
   * 화면(/admin/system/logs/transfer)과 타입(TransferLog)도 함께 제거했다. 남겨두면 다음 사람이
   * "백엔드만 붙이면 된다" 고 오인하는데, 실제로는 도메인 설계부터 필요하다.
   * 필요해지면 요구사항(무엇을·어디로 전송한 기록인가)부터 정의할 것.
   */
}

export const systemLogAdminService = new SystemLogAdminService();
