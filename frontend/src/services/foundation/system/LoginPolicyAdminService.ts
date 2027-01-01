import { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { PageResponse, SearchParams } from '@/types/foundation/system';
import type { GeneratedOperationRequest } from '@/types/generated-operations';
import {
  deleteLoginPolicyOperation,
  getLoginPolicyListOperation,
  getLoginPolicyOperation,
  insertLoginPolicyOperation,
  updateLoginPolicyOperation,
} from '@/types/generated-operations';

export interface LoginPolicy {
  userId: string;
  userNm: string;
  ipAddr: string;
  dpcnPrmYn: 'Y' | 'N';
  lmtYn: 'Y' | 'N';
  bgngTm?: string;
  endTm?: string;
  otpUseYn?: 'Y' | 'N';
  regYn: 'Y' | 'N';
  lastMdfrId?: string;
  /** 낙관적 잠금 버전(V2_155). 정책이 없는 사용자는 비어 있다 — 수정·해제 요청에 그대로 돌려보낸다. */
  version?: number | null;
}

export interface LoginPolicySearchParams extends SearchParams {
  regYn?: 'Y' | 'N' | '';
  lmtYn?: 'Y' | 'N' | '';
  sortBy?: 'userId' | 'userNm';
  sortDir?: 'asc' | 'desc';
}

/**
 * 로그인 정책 관리 서비스 (Admin)
 */
class LoginPolicyAdminService extends ApiService {
  /** 로그인 정책 목록 조회 */
  async getLoginPolicyList(params?: LoginPolicySearchParams, config?: AxiosRequestConfig): Promise<PageResponse<LoginPolicy>> {
    // page(1부터)·size 는 서버 이름·기준 그대로 넘긴다(ADR-0036).
    const page = params?.page ?? 1;
    const size = params?.size;
    const generatedConfig = config ? { ...config } : undefined;
    if (generatedConfig) delete generatedConfig.params;
    return this.executeGenerated(getLoginPolicyListOperation, {
      query: {
        page,
        ...(size !== undefined ? { size } : {}),
        ...(params?.searchCondition !== undefined ? { searchCondition: params.searchCondition } : {}),
        searchKeyword: params?.searchKeyword || params?.searchWrd || '',
        ...(params?.regYn ? { regYn: params.regYn } : {}),
        ...(params?.lmtYn ? { lmtYn: params.lmtYn } : {}),
        ...(params?.sortBy ? { sortBy: params.sortBy, sortDir: params.sortDir ?? 'asc' } : {}),
      },
      config: generatedConfig,
    }) as Promise<PageResponse<LoginPolicy>>;
  }

  /** 로그인 정책 상세 조회 */
  async getLoginPolicy(userId: string, config?: AxiosRequestConfig): Promise<LoginPolicy> {
    return this.executeGenerated(getLoginPolicyOperation, {
      path: { userId },
      config,
    }) as Promise<LoginPolicy>;
  }

  /**
   * 로그인 정책 신규 등록.
   *
   * <p>[2026-09-08] 목록(`searchLoginPolicies`)은 <b>전체 사용자</b>를 좌측 조인으로 돌려주고
   * `regYn` 이 정책 존재 여부다. 그런데 화면에는 등록 경로가 없어, 정책이 없는 사용자
   * (`regYn='N'`)를 골라 저장하면 서버 `updateLoginPolicy` 가 `findById(...).orElseThrow` 로
   * <b>404</b> 를 냈다 — 새 사용자에게 IP 제한·허용 시간대·OTP 를 걸 방법이 없었다.
   */
  async createLoginPolicy(userId: string, data: Partial<LoginPolicy>, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(insertLoginPolicyOperation, {
      path: { userId },
      body: { ...data, userId } as GeneratedOperationRequest<'insertLoginPolicy'>,
      config,
    });
  }

  /** 로그인 정책 수정. 대상 정책이 없으면 서버가 404 다 — 신규는 `createLoginPolicy` 를 쓴다. */
  async saveLoginPolicy(userId: string, data: Partial<LoginPolicy>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateLoginPolicyOperation, {
      path: { userId },
      body: { ...data, userId } as GeneratedOperationRequest<'updateLoginPolicy'>,
      config,
    });
  }

  /** 로그인 정책 삭제 */
  async deleteLoginPolicy(userId: string, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteLoginPolicyOperation, {
      path: { userId },
      query: { version },
      config,
    });
  }
}

export const loginPolicyAdminService = new LoginPolicyAdminService();
