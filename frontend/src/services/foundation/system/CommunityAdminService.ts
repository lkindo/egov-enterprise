import { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { toAdminPageQuery } from '@/services/core/admin-page-query';
import { copyPageResponse } from '@/services/core/page-response';
import { PageResponse, SearchParams } from '@/types/foundation/system';
import type { components, operations } from '@/types/generated-api';
import {
  approveMemberOperation,
  createCommunityOperation,
  deleteCommunityOperation,
  getCommunitiesOperation,
  getCommunityOperation,
  getCommunityPortletOperation,
  getMembersOperation,
  getTemplateOptionsOperation,
  type GeneratedOperationRequest,
  rejectMemberOperation,
  updateCommunityOperation,
  withdrawMemberOperation,
} from '@/types/generated-operations';

export interface Community {
  cmntySn: number;
  cmntyNm: string;
  cmntyIntrcn: string;
  useYn: 'Y' | 'N';
  rgstrSeCd?: string;
  tmpltId?: string | null;
  createdByMe?: boolean;
  editable?: boolean;
  deletable?: boolean;
  /** 승인을 기다리는 가입 신청 수. 관리자 목록만 싣는다(결정 20). */
  pendingMemberCount?: number | null;
  crtDt?: string;
  version?: number;
}

/**
 * 관리 창의 템플릿 후보. 템플릿은 커뮤니티의 선택 연동이라 이 구성에 템플릿 기능이 없으면 available 이 false 다.
 * 후보는 사용 중인 항목만 온다(서버가 거른다).
 */
export interface CommunityTemplateOptions {
  available: boolean;
  templates: { tmpltId: string; tmpltNm: string | null }[];
}

type CommunityWire = components['schemas']['CommunityDto'];
type CommunityTemplateOptionsWire = components['schemas']['CommunityTemplateOptionsDto'];

function fromTemplateOptions(value: CommunityTemplateOptionsWire): CommunityTemplateOptions {
  if (typeof value.available !== 'boolean' || !Array.isArray(value.templates)) {
    throw new Error('커뮤니티 템플릿 후보 응답이 필수 계약과 일치하지 않습니다.');
  }
  return {
    available: value.available,
    templates: value.templates
      .filter((template): template is { tmpltId: string; tmpltNm?: string | null } => typeof template.tmpltId === 'string' && template.tmpltId !== '')
      .map((template) => ({ tmpltId: template.tmpltId, tmpltNm: template.tmpltNm ?? null })),
  };
}
type CommunityMemberWire = components['schemas']['CommunityMemberDto'];
type MemberListQuery = NonNullable<operations['getMembers']['parameters']['query']>;

/** 서버가 내려주는 멤버십 상태 어휘. 어휘 밖 코드는 status 가 비고 mbrSttsCd 원문만 온다. */
export type CommunityMemberStatus = NonNullable<CommunityMemberWire['status']>;
export type CommunityMemberStatusFilter = CommunityMemberStatus | 'ALL';

/** 관리자용 회원·가입 신청 행. userId 는 로그인 ID 가 아니라 esntlId 다(tb_cmnty_user_map.user_id). */
export interface CommunityMember {
  cmntySn: number;
  userId: string;
  userNm: string | null;
  status: CommunityMemberStatus | null;
  mbrSttsCd: string;
  mngrYn: string;
  joinYmd: string | null;
  useYn: string;
}

function fromCommunityMember(value: CommunityMemberWire): CommunityMember {
  if (typeof value.cmntySn !== 'number' || typeof value.userId !== 'string') {
    throw new Error('커뮤니티 회원 응답이 필수 계약과 일치하지 않습니다.');
  }
  return {
    cmntySn: value.cmntySn,
    userId: value.userId,
    userNm: value.userNm ?? null,
    status: value.status ?? null,
    mbrSttsCd: value.mbrSttsCd ?? '',
    mngrYn: value.mngrYn ?? 'N',
    joinYmd: value.joinYmd ?? null,
    useYn: value.useYn ?? 'Y',
  };
}

type CommunityListQuery = NonNullable<operations['getCommunities']['parameters']['query']>;

function toCommunityListQuery(params?: SearchParams): CommunityListQuery {
  if (!params) return { searchCnd: '', searchWrd: '' };
  return {
    searchCnd: params.searchCondition || '',
    searchWrd: params.searchKeyword || params.searchWrd || '',
    ...toAdminPageQuery(params),
  };
}

function toCommunityRequest(data: Partial<Community>): CommunityWire {
  const source = data as Partial<Community> & Partial<CommunityWire>;
  const { cmntyIntrcn, rgstrSeCd, ...wire } = source;
  return {
    ...wire,
    ...(source.cmntyIntroCn !== undefined
      ? { cmntyIntroCn: source.cmntyIntroCn }
      : cmntyIntrcn !== undefined
        ? { cmntyIntroCn: cmntyIntrcn }
        : {}),
    ...(source.regSeCd !== undefined
      ? { regSeCd: source.regSeCd }
      : rgstrSeCd !== undefined
        ? { regSeCd: rgstrSeCd }
        : {}),
  } as CommunityWire;
}

function fromCommunity(value: CommunityWire): Community {
  // 소개는 선택 칸이다(컬럼 NULL 허용, 운영자가 비우면 NULL 로 저장된다). 필수로 요구하면 소개 없는 커뮤니티 하나 때문에
  //   관리 목록 전체가 오류가 된다 — 빈 소개는 빈 문자열로 옮기고 화면이 '소개 없음'으로 그린다.
  if (typeof value.cmntySn !== 'number' || typeof value.cmntyNm !== 'string') {
    throw new Error('커뮤니티 응답이 필수 계약과 일치하지 않습니다.');
  }
  return {
    ...value,
    cmntySn: value.cmntySn,
    cmntyNm: value.cmntyNm,
    cmntyIntrcn: value.cmntyIntroCn ?? '',
    useYn: value.useYn,
    rgstrSeCd: value.regSeCd,
  };
}

/**
 * 커뮤니티 관리 서비스 (Admin)
 */
class CommunityAdminService extends ApiService {
  /** 커뮤니티 목록 조회 */
  async getCommunityList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<Community>> {
    const response = await this.executeGenerated(getCommunitiesOperation, {
      query: toCommunityListQuery(params),
      config,
    });
    return copyPageResponse(response, '커뮤니티', fromCommunity);
  }

  /** 커뮤니티 상세 조회 */
  async getCommunity(cmntySn: number, config?: AxiosRequestConfig): Promise<Community> {
    const response = await this.executeGenerated(getCommunityOperation, { path: { cmntySn }, config });
    return fromCommunity(response);
  }

  /** 커뮤니티 개설/등록 */
  async createCommunity(data: Partial<Community>, config?: AxiosRequestConfig): Promise<Community> {
    const response = await this.executeGenerated(createCommunityOperation, {
      body: toCommunityRequest(data) as GeneratedOperationRequest<'createCommunity'>,
      config,
    });
    return fromCommunity(response);
  }

  /** 커뮤니티 정보 수정 */
  async updateCommunity(cmntySn: number, data: Partial<Community>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateCommunityOperation, {
      path: { cmntySn },
      body: toCommunityRequest(data) as GeneratedOperationRequest<'updateCommunity'>,
      config,
    });
  }

  /** 관리 창의 템플릿 후보. 템플릿 기능이 없는 구성이면 available=false 다. 템플릿 조회 권한이 없으면 403 이다. */
  async getTemplateOptions(config?: AxiosRequestConfig): Promise<CommunityTemplateOptions> {
    const response = await this.executeGenerated(getTemplateOptionsOperation, { config });
    return fromTemplateOptions(response);
  }

  /** 커뮤니티 삭제/폐쇄 */
  async deleteCommunity(cmntySn: number, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteCommunityOperation, { path: { cmntySn }, query: { version }, config });
  }

  // ─── 멤버십 ────────────────────────────────────────────────────────

  /** 회원·가입 신청 목록. status 를 생략하면 전체. */
  async getMembers(
    cmntySn: number,
    params: { status?: CommunityMemberStatus; page?: number; size?: number } = {},
    config?: AxiosRequestConfig,
  ): Promise<PageResponse<CommunityMember>> {
    const query: MemberListQuery = {
      ...(params.status === undefined ? {} : { status: params.status }),
      ...(params.page === undefined ? {} : { page: params.page }),
      ...(params.size === undefined ? {} : { size: params.size }),
    };
    const response = await this.executeGenerated(getMembersOperation, { path: { cmntySn }, query, config });
    return copyPageResponse(response, '커뮤니티 회원', fromCommunityMember);
  }

  /** 가입 신청 승인 — 신청(REQUESTED) 행만 회원이 된다. */
  async approveMember(cmntySn: number, userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(approveMemberOperation, { path: { cmntySn, userId }, config });
  }

  /** 가입 신청 반려 — 신청 행을 지운다(사용자는 다시 신청할 수 있다). 회원 행은 대상이 아니다. */
  async rejectMember(cmntySn: number, userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(rejectMemberOperation, { path: { cmntySn, userId }, config });
  }

  /** 강제 탈퇴 — 회원(APPROVED) 행만 탈퇴(WITHDRAWN)가 된다. 행은 남고 사용자는 다시 신청할 수 있다. */
  async withdrawMember(cmntySn: number, userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(withdrawMemberOperation, { path: { cmntySn, userId }, config });
  }

  async getCommunityPortlet(config?: AxiosRequestConfig): Promise<Community[]> {
    const response = await this.executeGenerated(getCommunityPortletOperation, { config });
    return response.map(fromCommunity);
  }
}

export const communityAdminService = new CommunityAdminService();
