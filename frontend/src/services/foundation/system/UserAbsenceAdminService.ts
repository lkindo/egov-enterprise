import { ApiService } from '@/services/core/ApiService';
import type { AxiosRequestConfig } from 'axios';
import type { components } from '@/types/generated-api';
import {
  endAbsencePeriodOperation,
  getAbsenceOperation,
  getAbsentTodayOperation,
  getAbsencesOperation,
  updateAbsenceOperation,
} from '@/types/generated-operations';

export type UserAbsence = components['schemas']['UserAbsenceDto'];
export type AbsentToday = components['schemas']['AbsentTodayDto'];

/** 부재 여부 어휘. 물리 컬럼은 `varchar(1) NOT NULL` 이다. */
export const ABSENT = 'Y';
export const PRESENT = 'N';

class UserAbsenceAdminService extends ApiService {
  /** 기록이 있는 사용자만 반환한다. 목록에 없는 ID의 기본 상태는 정상이다. */
  async getAbsences(userIds: string[], config?: AxiosRequestConfig): Promise<UserAbsence[]> {
    if (userIds.length === 0) return [];
    const response = await this.executeGenerated(getAbsencesOperation, { query: { userIds }, config });
    if (!Array.isArray(response)) {
      throw new Error('부재 목록 응답이 배열 계약과 일치하지 않습니다.');
    }
    return response;
  }

  /** 결재로 확정된 부재 기간이 오늘을 포함하는 사용자와 서버가 판정한 날. 기간의 날짜와 까닭은 오지 않는다. */
  async getAbsentToday(userIds: string[], config?: AxiosRequestConfig): Promise<AbsentToday> {
    return this.executeGenerated(getAbsentTodayOperation, { query: { userIds }, config });
  }

  /**
   * 오늘을 포함한 부재 기간을 끝낸다. 관리자가 적은 부재와 앞으로의 기간, 결재 문서는 그대로다. `seenYmd` 는 {@link getAbsentToday} 가
   * 알려 준 날이다 — 그날이 서버의 오늘이 아니면 409 로 거절한다. 브라우저의 시계로 만들지 않는다.
   */
  async endAbsencePeriod(esntlId: string, seenYmd: string, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(endAbsencePeriodOperation, { path: { emplyrId: esntlId }, query: { seenYmd }, config });
  }

  /** 기록이 없는 사용자도 404 가 아니라 `userAbsnYn='N'` 으로 돌아온다(서버 기본값). */
  async getAbsence(esntlId: string, config?: AxiosRequestConfig): Promise<UserAbsence> {
    return this.executeGenerated(getAbsenceOperation, { path: { emplyrId: esntlId }, config });
  }

  /**
   * 업서트다 — 기록이 없던 사용자도 이 호출로 처음 행이 생긴다. 실존하지 않는 사용자는 서버가 404 로 막는다.
   * [V2_151] 부재·복귀만 바꾸므로 대리결재 지정은 비운다(통째로 바꾸는 PUT 이다) — 대리결재는 {@link updateDelegation} 으로 정한다.
   */
  async updateAbsence(esntlId: string, userAbsnYn: string, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(updateAbsenceOperation, {
      path: { emplyrId: esntlId },
      body: { userId: esntlId, userAbsnYn },
      config,
    });
  }

  /**
   * [V2_151] 부재 기간과 대리결재자를 함께 정한다(부재로 표시된다). 본인·사용 중이 아니거나 잠긴 계정·그 기간에 부재 중이거나
   * 이미 다른 사람의 대리결재자인 사람은 서버가 400 으로 거부하며, 화면은 그 문구를 그대로 보인다.
   */
  async updateDelegation(esntlId: string, delegation: { sbtAprvrId: string; absnBgngYmd: string; absnEndYmd: string },
    config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(updateAbsenceOperation, {
      path: { emplyrId: esntlId },
      body: { userId: esntlId, userAbsnYn: ABSENT, ...delegation },
      config,
    });
  }
}

export const userAbsenceAdminService = new UserAbsenceAdminService();
