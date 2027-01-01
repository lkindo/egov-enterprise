import { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { PageResponse, SearchParams } from '@/types/foundation/system';
import {
  Survey as SurveyInfo,
  SurveyQuestion,
  SurveyAnswer,
} from '@/types/business/survey';
import type { components } from '@/types/generated-api';
import {
  copySurveyOperation,
  deleteQuestionOperation,
  deleteItemOperation,
  deleteSurveyOperation,
  deleteTemplateOperation,
  getQuestionsOperation,
  getSurveyOperation,
  getSurveysOperation,
  getTemplatesOperation,
  getTemplateOperation,
  insertItemOperation,
  insertQuestionOperation,
  insertSurveyOperation,
  insertTemplateOperation,
  updateItemOperation,
  updateQuestionOperation,
  updateSurveyOperation,
  updateTemplateOperation,
} from '@/types/generated-operations';

/**
 * 설문 템플릿 — 백엔드 `SurveyTemplateDto` 의 생성 타입을 SSOT 로 삼는다.
 *
 * ⚠ 종전에는 `Survey as SurveyTemplate` 별칭이었다. 그러나 템플릿의 실제 필드는
 * `srvyTmpltSn`·`srvyTmpltTypeCd`·`srvyTmpltPathNm`·`srvyTmpltExpln` 로 설문(`Survey`)과
 * **전혀 겹치지 않는다**. 로그 도메인에서 수제 타입이 어긋나 화면이 빈 값을 그리던 것과 같은
 * 결함이며, 템플릿 화면이 없어서 드러나지 않고 있었을 뿐이다.
 */
export type SurveyTemplate = components['schemas']['SurveyTemplateDto'];

/** 문항·선택 항목을 바꾼 결과 — 대상 번호와 바뀐 뒤 설문 버전(`SurveyChildWriteResult`). */
export type SurveyChildWriteResult = components['schemas']['SurveyChildWriteResult'];

/**
 * 문항·선택 항목 쓰기는 화면이 읽은 설문 버전(설문 조회의 `version`)을 `srvyVersion` 으로 함께 보낸다 — 서버가 잠근 설문과
 * 대조해 없으면 400, 다르면 409 로 거부한다. 서버는 늘 버전을 주므로 비어 있으면 화면이 설문을 아직 읽지 못한 것이다.
 */
function requireSurveyVersion(srvyVersion: number | null | undefined): number {
  if (srvyVersion === null || srvyVersion === undefined) {
    throw new Error('설문지 정보를 다시 불러온 뒤 시도해 주세요.');
  }
  return srvyVersion;
}

type SurveyPageQuery = {
  keyword?: string;
  page?: number;
  size?: number;
};

/**
 * 공용 SearchParams 를 Spring Pageable OpenAPI query 로 옮긴다. `page` 는 1부터이고 서버가 받는 번호 그대로다(ADR-0036) —
 * 종전의 0 기반 `page`·1 기반 `pageIndex`·`pageNo` 별칭 정규화는 걷었다. 검색어 별칭(keyword·searchKeyword·searchWrd)만 하나로 모은다.
 */
function toSurveyPageQuery(params?: SearchParams): SurveyPageQuery {
  const page = typeof params?.page === 'number' ? params.page : undefined;
  const size = typeof params?.size === 'number' ? params.size : undefined;

  return {
    keyword: params?.keyword || params?.searchKeyword || params?.searchWrd || '',
    ...(page !== undefined ? { page } : {}),
    ...(size !== undefined ? { size } : {}),
  };
}

/**
 * 설문 관리 서비스 (Admin)
 */
class SurveyAdminService extends ApiService {
  /** 설문 목록 조회 */
  async getSurveyList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<SurveyInfo>> {
    const response = await this.executeGenerated(getSurveysOperation, {
      query: toSurveyPageQuery(params),
      config,
    });
    return response as PageResponse<SurveyInfo>;
  }

  /** 설문 상세 조회 */
  async getSurvey(srvySn: number, config?: AxiosRequestConfig): Promise<SurveyInfo> {
    return this.executeGenerated(getSurveyOperation, {
      path: { srvySn },
      config,
    }) as Promise<SurveyInfo>;
  }

  /** 설문 등록 */
  async createSurvey(data: Partial<SurveyInfo>, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(insertSurveyOperation, {
      body: data as components['schemas']['SurveyInfoDto'],
      config,
    });
  }

  /** 설문 수정 */
  async updateSurvey(srvySn: number, data: Partial<SurveyInfo>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateSurveyOperation, {
      path: { srvySn },
      body: data as components['schemas']['SurveyInfoDto'],
      config,
    });
  }

  /**
   * 설문 복제(2026-09-26 DIP B5 F6) — 문항·선택 항목까지 복제하고 사본 번호를 돌려준다. 제목·기간은 새로 받는다.
   */
  async copySurvey(
    srvySn: number,
    body: components['schemas']['SurveyCopyRequest'],
    config?: AxiosRequestConfig,
  ): Promise<number> {
    return this.executeGenerated(copySurveyOperation, { path: { srvySn }, body, config });
  }

  /** 설문 삭제 */
  async deleteSurvey(srvySn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteSurveyOperation, {
      path: { srvySn },
      query: { version },
      config,
    });
  }

  /** 설문 템플릿목록 조회 */
  async getTemplateList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<SurveyTemplate>> {
    const response = await this.executeGenerated(getTemplatesOperation, {
      query: toSurveyPageQuery(params),
      config,
    });
    return response as PageResponse<SurveyTemplate>;
  }

  /*
    [2026-09-08 PD-SRVY-001 결정] 설문 응답자 관리 표면을 걷었다.

    `tb_srvy_rspdnt` 는 성명·성별·생년월일·전화번호를 담는 개인정보인데 응답 결과
    (`tb_srvy_rslt`)와 **ID 로 연결돼 있지 않고**(결과는 `rspns_nm` 문자열만) 행을 만드는
    코드 경로가 저장소에 없어 구조적으로 비어 있었다 — 즉 이 화면은 **항상 빈 목록을 보여주는
    개인정보 화면**이었다. 서버 API 5본과 화면도 함께 제거했다.

    엔티티·리포지토리는 남는다(설문 템플릿 변경 가드가 existsBySrvySn 을 쓴다). 테이블 자체의
    처분은 파괴적 DB 변경이라 별도 승인 경계다.
  */

  // --- 템플릿 CRUD ---

  async getSurveyTemplate(srvyTmpltSn: number, config?: AxiosRequestConfig): Promise<SurveyTemplate> {
    return this.executeGenerated(getTemplateOperation, { path: { srvyTmpltSn }, config });
  }

  async createTemplate(data: Partial<SurveyTemplate>, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(insertTemplateOperation, { body: data, config });
  }

  async updateTemplate(srvyTmpltSn: number, data: Partial<SurveyTemplate>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateTemplateOperation, {
      path: { srvyTmpltSn },
      body: data,
      config,
    });
  }

  async deleteTemplate(srvyTmpltSn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteTemplateOperation, {
      path: { srvyTmpltSn },
      query: { version },
      config,
    });
  }

  // --- 문항·항목 CRUD ---

  /**
   * 설문의 문항 목록. **항목까지 중첩해서 온다** — 백엔드가 단일 IN 조회로 묶어 주므로
   * 문항별 항목 조회를 따로 호출하면 안 된다(N+1 을 프론트에서 되살리는 셈이다).
   */
  async getQuestions(srvySn: number, config?: AxiosRequestConfig): Promise<SurveyQuestion[]> {
    return this.executeGenerated(getQuestionsOperation, {
      path: { srvySn },
      config,
    }) as Promise<SurveyQuestion[]>;
  }

  // 아래 여섯 쓰기는 읽은 설문 버전을 함께 보내고(requireSurveyVersion), 성공하면 오른 설문 버전을 돌려준다.

  async createQuestion(
    srvySn: number,
    data: Partial<SurveyQuestion>,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(insertQuestionOperation, {
      path: { srvySn },
      body: { ...data, srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }

  async updateQuestion(
    srvySn: number,
    srvyQstnSn: number,
    data: Partial<SurveyQuestion>,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(updateQuestionOperation, {
      path: { srvySn, srvyQstnSn },
      body: { ...data, srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }

  async deleteQuestion(
    srvySn: number,
    srvyQstnSn: number,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(deleteQuestionOperation, {
      path: { srvySn, srvyQstnSn },
      query: { srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }

  /** 항목은 문항 하위 자원이다 — 경로가 소속 문항을 강제한다. */
  async createItem(
    srvyQstnSn: number,
    data: Partial<SurveyAnswer>,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(insertItemOperation, {
      path: { srvyQstnSn },
      body: { ...data, srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }

  async updateItem(
    srvyArtclSn: number,
    data: Partial<SurveyAnswer>,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(updateItemOperation, {
      path: { srvyArtclSn },
      body: { ...data, srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }

  async deleteItem(
    srvyArtclSn: number,
    srvyVersion: number | null | undefined,
    config?: AxiosRequestConfig
  ): Promise<SurveyChildWriteResult> {
    return this.executeGenerated(deleteItemOperation, {
      path: { srvyArtclSn },
      query: { srvyVersion: requireSurveyVersion(srvyVersion) },
      config,
    });
  }
}

export const surveyAdminService = new SurveyAdminService();
