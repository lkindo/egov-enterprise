import { ApiService } from '@/services/core/ApiService';
import { PageResponse } from '@/types/foundation/system';
import { AxiosRequestConfig } from 'axios';
import type { z } from 'zod';
import {
  createWorkReportOperation,
  deleteWorkReportOperation,
  getWorkReportListOperation,
  getWorkReportOperation,
  updateWorkReportOperation,
} from '@/types/generated-operations';
import { WorkReportDtoRequestSchema, WorkReportDtoResponseSchema } from '@/types/generated-zod';

/** 화면에서 리소스 경로에 쓰는 자동 생성 일련번호가 존재하는 조회 결과 타입. */
export type WorkReport = z.output<typeof WorkReportDtoResponseSchema> & { rptpSn: number };

/** 업무보고 등록·수정 입력은 응답 DTO가 아니라 생성된 요청 계약을 따른다. */
export type WorkReportInput = z.input<typeof WorkReportDtoRequestSchema>;

/**
 * 보고 관리 서비스 (User)
 */
class ReportService extends ApiService {
  /**
   * 보고 목록 조회
   */
  async getReports(
    params: {
      page?: number;
      size?: number;
      searchCondition?: '0' | '1' | '2';
      searchWrd?: string;
      scope?: 'all' | 'mine';
    },
    config?: AxiosRequestConfig
  ): Promise<PageResponse<WorkReport>> {
    // ⚠ 서버는 @ModelAttribute BaseSearchDto 로 받아 searchKeyword 와 page(1부터)·size 를 읽는다(ADR-0036).
    //   검색어는 searchWrd 로 보내면 어떤 필드에도 바인딩되지 않아 검색이 서버에 도달하지 못한다(무음 실패).
    //   호출부의 어휘(searchWrd)는 유지하되 여기서 서버 이름으로 옮겨 담는다.
    const trimmedKeyword = params.searchWrd?.trim();
    const response = await this.executeGenerated(getWorkReportListOperation, {
      query: {
        page: params.page ?? 1,
        size: params.size ?? 10,
        ...(params.searchCondition ? { searchCondition: params.searchCondition } : {}),
        ...(trimmedKeyword ? { searchKeyword: trimmedKeyword } : {}),
        ...(params.scope ? { scope: params.scope } : {}),
      },
      config,
    });
    return response as PageResponse<WorkReport>;
  }

  /**
   * 보고 상세 조회
   */
  async getReport(rptpSn: number, config?: AxiosRequestConfig): Promise<WorkReport> {
    return this.executeGenerated(getWorkReportOperation, {
      path: { rptpSn },
      config,
    }) as Promise<WorkReport>;
  }

  /**
   * 보고 등록
   */
  async createReport(data: WorkReportInput, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(createWorkReportOperation, { body: data, config });
  }

  /**
   * 보고 수정 — 작성자 본인 또는 관리자만 가능하다(서버에서 검증).
   */
  async updateReport(rptpSn: number, data: WorkReportInput, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateWorkReportOperation, {
      path: { rptpSn },
      body: data,
      config,
    });
  }

  /**
   * 보고 삭제 — 작성자 본인 또는 관리자만 가능하다(서버에서 검증).
   */
  async deleteReport(rptpSn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteWorkReportOperation, {
      path: { rptpSn },
      query: { version },
      config,
    });
  }

  // [제거됨] confirmReport(승인/반려)
  //   `PUT /work-reports/{rptpSn}/confirm` 을 호출했으나 그런 엔드포인트는 백엔드에 존재하지 않고,
  //   프론트에도 호출자가 0이었다. 있지도 않은 기능을 있는 것처럼 보이게 하는 死코드라 삭제한다.
  //   승인 흐름이 필요해지면 백엔드 엔드포인트부터 만들고 다시 추가할 것.
}

export const reportService = new ReportService();
