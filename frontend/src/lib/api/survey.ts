import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { QustnrRespondInfo, SurveyResultStats } from '@/types/business/survey';
import type { PageResponse } from '@/types/foundation/system';
import type { components } from '@/types/generated-api';
import {
  cancelSubmissionOperation,
  exportStatsOperation,
  getResponseOperation,
  getResponsesOperation,
  getStatsOperation,
} from '@/types/generated-operations';

/**
 * 설문 응답(`tb_srvy_rslt`) API.
 *
 * 백엔드는 D-4 3단계에서 신설했다. 그 전까지 이 파일의 4개 중 3개는 존재하지 않는 경로를
 * 가리켰고, 화면이 `as any` 로 받아 **조용히 빈 목록**을 그려 그 사실이 드러나지 않았다.
 */

function requireSurveyResponse(
  item: components['schemas']['SurveyResultDto'],
): QustnrRespondInfo {
  if (
    typeof item.srvyRspnsSn !== 'number'
    || typeof item.srvySn !== 'number'
    || typeof item.srvyTmpltSn !== 'number'
    || typeof item.srvyQstnSn !== 'number'
    || typeof item.srvyArtclSn !== 'number'
    || (item.srvyTtl != null && typeof item.srvyTtl !== 'string')
    || (item.artclCn != null && typeof item.artclCn !== 'string')
    || (item.rspdntAnsCn !== null && typeof item.rspdntAnsCn !== 'string')
    || (item.rspnsNm !== null && typeof item.rspnsNm !== 'string')
    || (item.etcAnsCn !== null && typeof item.etcAnsCn !== 'string')
    || (item.frstRgtrId !== null && typeof item.frstRgtrId !== 'string')
    || (item.crtDt !== null && typeof item.crtDt !== 'string')
  ) {
    throw new Error('설문 응답이 필수 계약과 일치하지 않습니다.');
  }
  return {
    srvyRspnsSn: item.srvyRspnsSn,
    srvySn: item.srvySn,
    srvyTtl: item.srvyTtl ?? '',
    srvyTmpltSn: item.srvyTmpltSn,
    srvyQstnSn: item.srvyQstnSn,
    srvyArtclSn: item.srvyArtclSn,
    artclCn: item.artclCn ?? '',
    rspdntAnsCn: item.rspdntAnsCn ?? '',
    rspnsNm: item.rspnsNm ?? '',
    etcAnsCn: item.etcAnsCn ?? '',
    frstRgtrId: item.frstRgtrId ?? '',
    crtDt: item.crtDt ?? '',
  };
}

function requireSurveyResponsePage(
  page: components['schemas']['PageResponseSurveyResultDto'],
): PageResponse<QustnrRespondInfo> {
  if (
    !Array.isArray(page.list)
    || typeof page.total !== 'number'
    || typeof page.page !== 'number'
    || typeof page.size !== 'number'
    || typeof page.totalPage !== 'number'
  ) {
    throw new Error('설문 응답 목록이 필수 계약과 일치하지 않습니다.');
  }
  return {
    list: page.list.map(requireSurveyResponse),
    total: page.total,
    page: page.page,
    size: page.size,
    totalPage: page.totalPage,
  };
}

function requireSurveyStats(
  item: components['schemas']['SurveyStatsDto'],
): SurveyResultStats {
  // 문항 내용·유형은 컬럼이 NULL 을 허용한다 — 비어 있는 문항 하나 때문에 통계 전체를 막지 않는다.
  if (
    typeof item.srvyQstnSn !== 'number'
    || (item.qstnCn != null && typeof item.qstnCn !== 'string')
    || (item.qstnTypeCd != null && typeof item.qstnTypeCd !== 'string')
    || typeof item.srvyArtclSn !== 'number'
    || typeof item.count !== 'number'
    || typeof item.percentage !== 'number'
    || (item.artclCn !== undefined && item.artclCn !== null && typeof item.artclCn !== 'string')
    || (item.respondentCount !== undefined && item.respondentCount !== null && typeof item.respondentCount !== 'number')
  ) {
    throw new Error('설문 통계가 필수 계약과 일치하지 않습니다.');
  }
  return {
    srvyQstnSn: item.srvyQstnSn,
    qstnCn: item.qstnCn ?? '',
    qstnTypeCd: item.qstnTypeCd ?? '',
    srvyArtclSn: item.srvyArtclSn,
    ...(typeof item.artclCn === 'string' ? { artclCn: item.artclCn } : {}),
    count: item.count,
    percentage: item.percentage,
    ...(typeof item.respondentCount === 'number' ? { respondentCount: item.respondentCount } : {}),
  };
}

/** 설문 응답 목록 (관리자). 설문 번호(선택)와 응답자명 부분일치(선택)로 좁힌다. */
export const getQustnrRespondInfoList = async (
  params: { srvySn?: number; keyword?: string; page?: number; size?: number } = {}
): Promise<PageResponse<QustnrRespondInfo>> => {
  const response = await executeGeneratedOperation(getResponsesOperation, { query: params });
  return requireSurveyResponsePage(response);
};

export const getQustnrRespondInfoDetail = async (srvyRspnsSn: number): Promise<QustnrRespondInfo> => {
  const response = await executeGeneratedOperation(getResponseOperation, { path: { srvyRspnsSn } });
  return requireSurveyResponse(response);
};

/** 관리자의 전체 제출 취소. 답변 ID와 같은 설문·제출자의 전체 묶음을 취소한다. */
export const cancelSurveySubmission = async (srvyRspnsSn: number): Promise<void> => {
  return executeGeneratedOperation(cancelSubmissionOperation, { path: { srvyRspnsSn } });
};

/**
 * 결과 통계를 xlsx 로 내려받는다(2026-09-26 DIP B5 F6). 화면 통계와 같은 행·같은 분모이며 응답자 이름·기타 답은 없다.
 *
 * <p>경로 변수가 있는 binary 연산이라 주소 이동 다운로드(`navigateToDownload`)를 쓰지 못한다. 첨부 다운로드와 같이
 * 인증 axios 로 바이트를 받아 object URL 로 저장한다 — 인증 경로가 하나로 모인다.
 */
export const downloadSurveyStatsXlsx = async (srvySn: number): Promise<void> => {
  const blob = await executeGeneratedOperation(exportStatsOperation, { path: { srvySn } });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `survey-${srvySn}-stats.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 클릭 직후 revoke 하면 저장이 시작되기 전에 URL 이 사라질 수 있다.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
};

/** 문항별 항목 응답 분포. 화면 2곳(`/survey/stats`·`/survey/[id]`)이 같은 형태를 렌더한다. */
export const getSurveyStats = async (data: { srvySn: number }): Promise<SurveyResultStats[]> => {
  const response = await executeGeneratedOperation(getStatsOperation, { path: { srvySn: data.srvySn } });
  return response.map(requireSurveyStats);
};
