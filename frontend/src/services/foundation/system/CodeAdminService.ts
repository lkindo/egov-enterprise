import { ApiService } from '@/services/core/ApiService';
import { copyPageResponse } from '@/services/core/page-response';
import { PageResponse, SearchParams, CmmnClCode, CmmnCode, CmmnDetailCode } from '@/types/foundation/system';
import type { AxiosRequestConfig } from 'axios';
import type { components, operations } from '@/types/generated-api';
import {
    createAdministCodeOperation,
    createClCodeOperation,
    createCmmnCodeOperation,
    createDetailCodeOperation,
    deleteAdministCodeOperation,
    deleteDetailCodeOperation,
    getAdministCodeDetailOperation,
    getAdministCodeListOperation,
    getChangeHistoryOperation,
    getClCodeListOperation,
    getClCodeOperation,
    getCmmnCodeListOperation,
    getCmmnCodeOperation,
    getDetailCodeListOperation,
    getDetailCodeOperation,
    getInstitutionCodeListOperation,
    getInstitutionCodeRecptnListOperation,
    processInstitutionCodeRecptnOperation,
    updateAdministCodeOperation,
    updateClCodeOperation,
    updateCmmnCodeHierarchyOperation,
    updateCmmnCodeOperation,
    updateDetailCodeOperation,
} from '@/types/generated-operations';

/** 공통코드 변경 이력 한 건(2026-09-27 DIP B5 F11). 서버 응답 타입을 그대로 쓴다. */
export type CommonCodeChange = components['schemas']['CommonCodeChangeDto'];

/** 변경 이력 조회 대상 — 그룹(그 그룹과 상세 코드) 또는 분류 자신. 둘을 함께 주면 서버가 400 으로 거부한다. */
export type CommonCodeChangeScope = { cdId: string; clsfCd?: never } | { clsfCd: string; cdId?: never };

export interface AdministCode {
    admdstCd: string;
    admdstZoneNm: string;
    admdstSeCd: string;
    upAdmdstCd: string;
    useYn: string;
    /** 낙관적 잠금 버전(V2_155). 목록에서 받은 값을 수정 요청에 그대로 돌려보낸다(다르면 409). */
    version?: number;
}

export interface InstitutionCode {
    instCd: string;
    allInstNm: string;
    lwtrkInstNm?: string;
    instAbbrNm?: string;
    odr?: string;
    ord?: string;
    instCycl?: string;
    topInstCd?: string;
    upInstCd?: string;
    rprsInstCd?: string;
    instTypeLclsf?: string;
    instTypeMclsf?: string;
    instTypeSclsf?: string;
    telno?: string;
    faxNo?: string;
    crtYmd?: string;
    ablYmd?: string;
    ablYn?: string;
}

export interface InstitutionCodeRecptn {
    /** 수신 한 건의 화면용 식별자 — 표의 PK(발생일자·기관코드·작업일련번호)를 잇는다. 작업일련번호만으로는 기관 사이에 겹친다. */
    receptionKey: string;
    ocrnYmd: string;
    instCd: string;
    jobSn: number;
    chgSeCd: string;
    procSe: string;
    etcCd: string;
    allInstNm: string;
    lwtrkInstNm: string;
    telno: string;
    faxNo: string;
    crtYmd: string;
    ablYmd: string;
    ablYn: string;
    crtDt: string;
    frstRgtrId: string;
}

/** 공통코드 계층 일괄 저장 항목 (백엔드 CmmnCodeHierarchyDto 와 1:1) */
export type CmmnCodeHierarchyItem = components['schemas']['CmmnCodeHierarchyDto'];

type CodeSearchQuery = NonNullable<operations['getClCodeList']['parameters']['query']>;

/** 목록 인자를 BaseSearchDto 의 생성 query 로 옮긴다. `page`(1부터)·`size` 는 서버 이름·기준 그대로다(ADR-0036). */
function toCodeSearchQuery(params?: SearchParams): CodeSearchQuery {
    if (!params) return {};
    const { searchWrd, ...query } = params;
    const generatedQuery = query as CodeSearchQuery;

    if (generatedQuery.searchKeyword === undefined && searchWrd !== undefined) {
        generatedQuery.searchKeyword = searchWrd;
    }
    return generatedQuery;
}

// 코드 표의 설명 칸은 NULL 을 허용한다(기관이 SQL 로 적재한 레거시 코드에 흔하다). 설명을 필수로 요구하면 한 행 때문에 목록 전체가
//   오류가 되므로, 식별자·이름만 필수로 보고 빈 설명은 빈 문자열로 옮긴다.
function requireClCode(item: components['schemas']['CmmnClCodeDto']): CmmnClCode {
    if (
        typeof item.clsfCd !== 'string'
        || typeof item.clsfCdNm !== 'string'
    ) {
        throw new Error('분류코드 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        clsfCd: item.clsfCd,
        clsfCdNm: item.clsfCdNm,
        clsfCdExpln: item.clsfCdExpln ?? '',
        useYn: item.useYn,
        frstRgtrId: item.frstRgtrId,
        lastMdfrId: item.lastMdfrId,
        ...versionOf(item),
    };
}

/**
 * [2026-10-20] 낙관적 잠금 버전(V2_133)을 그대로 옮긴다. 수정 창은 목록에서 읽은 이 값을 저장에 싣는데, 종전에는 이 변환이
 * 버전을 걸러 분류·그룹·상세 코드 수정이 늘 '버전 없음' 400 이었다.
 */
function versionOf(item: { version?: number | null }): { version?: number } {
    return typeof item.version === 'number' ? { version: item.version } : {};
}

function requireCmmnCode(item: components['schemas']['CmmnCodeDto']): CmmnCode {
    if (
        typeof item.cdId !== 'string'
        || typeof item.cdIdNm !== 'string'
        || typeof item.clsfCd !== 'string'
    ) {
        throw new Error('공통코드 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        cdId: item.cdId,
        cdIdNm: item.cdIdNm,
        cdIdExpln: item.cdIdExpln ?? '',
        clsfCd: item.clsfCd,
        useYn: item.useYn,
        ...(item.clsfCdNm === undefined ? {} : { clsfCdNm: item.clsfCdNm }),
        ...versionOf(item),
        // [2026-10-20] 이 제품이 이 그룹을 읽는 곳 — 종전에는 여기서 걸러져 읽는 그룹도 '읽지 않음'으로 보였다(E2E 가 잡았다).
        ...(Array.isArray(item.usages) ? { usages: item.usages.filter((usage): usage is string => typeof usage === 'string') } : {}),
    };
}

function requireDetailCode(item: components['schemas']['CmmnDetailCodeDto']): CmmnDetailCode {
    if (
        typeof item.cdId !== 'string'
        || typeof item.dtlCd !== 'string'
        || typeof item.dtlCdNm !== 'string'
    ) {
        throw new Error('상세코드 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        cdId: item.cdId,
        dtlCd: item.dtlCd,
        dtlCdNm: item.dtlCdNm,
        dtlCdExpln: item.dtlCdExpln ?? '',
        useYn: item.useYn,
        ...(item.cdIdNm === undefined ? {} : { cdIdNm: item.cdIdNm }),
        ...versionOf(item),
    };
}

function requireAdministCode(item: components['schemas']['AdministCodeDto']): AdministCode {
    // 행정코드 표에서 NOT NULL 은 코드뿐이다 — 구역명·구분·상위 코드가 빈 행(최상위·레거시 적재)도 목록에 담는다.
    if (typeof item.admdstCd !== 'string') {
        throw new Error('행정코드 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        admdstCd: item.admdstCd,
        admdstZoneNm: item.admdstZoneNm ?? '',
        admdstSeCd: item.admdstSeCd ?? '',
        upAdmdstCd: item.upAdmdstCd ?? '',
        // 사용 여부가 비어 있는 이관 행은 서버가 빈 문자열(미지정)로 준다 — 화면이 '미지정'으로 보이고 수정할 때 고르게 한다.
        useYn: item.useYn,
        ...versionOf(item),
    };
}

function toInstitutionCode(
    item: components['schemas']['InstitutionCodeDto'],
): InstitutionCode {
    // 원장 행은 기관이 DB 에 직접 적재하고 기관명 칸은 NULL 을 허용한다 — 필수로 요구하면 이름 없는 행 하나 때문에 목록 전체가
    //   오류가 된다. 키(기관코드)만 필수로 보고 빈 기관명은 빈 문자열로 옮긴다.
    if (typeof item.instCd !== 'string') {
        throw new Error('기관코드 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        ...item,
        instCd: item.instCd,
        allInstNm: item.allInstNm ?? '',
        lwtrkInstNm: item.lwstInstNm,
        upInstCd: item.uprInstCd,
        rprsInstCd: item.reprsInstCd,
    };
}

function toInstitutionReception(
    item: components['schemas']['InstitutionCodeRecptnDto'],
): InstitutionCodeRecptn {
    // 수신 로그에서 NOT NULL 은 키(발생일자·기관코드·작업일련번호)뿐이다. 행은 기관이 DB 에 직접 적재하므로 나머지 칸은 비어
    //   있을 수 있고, 그 칸을 필수로 요구하면 한 행 때문에 수신 이력 전체가 오류가 된다. 빈 칸은 빈 문자열로 옮긴다 — 화면은
    //   빈 변경구분을 '구분 없음', 빈 처리구분을 '대기'로 그린다.
    if (typeof item.ocrnYmd !== 'string' || typeof item.instCd !== 'string' || typeof item.jobSn !== 'number') {
        throw new Error('기관코드 수신 응답이 필수 계약과 일치하지 않습니다.');
    }
    return {
        ...item,
        receptionKey: `${item.ocrnYmd}:${item.instCd}:${item.jobSn}`,
        ocrnYmd: item.ocrnYmd,
        instCd: item.instCd,
        jobSn: item.jobSn,
        chgSeCd: item.chgSeCd ?? '',
        procSe: item.procSe ?? '',
        etcCd: item.etcCd ?? '',
        allInstNm: item.allInstNm ?? '',
        lwtrkInstNm: item.lwstInstNm ?? '',
        telno: item.telno ?? '',
        faxNo: item.faxNo ?? '',
        crtYmd: item.crtYmd ?? '',
        ablYmd: item.ablYmd ?? '',
        ablYn: item.ablYn ?? '',
        crtDt: item.crtDt ?? '',
        frstRgtrId: item.frstRgtrId ?? '',
    };
}

/**
 * 코드 관리 서비스(Admin)
 */
class CodeAdminService extends ApiService {
    // --- 분류코드 (Classification Code) ---
    async getClCodeList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<CmmnClCode>> {
        const response = await this.executeGenerated(getClCodeListOperation, {
            query: toCodeSearchQuery(params),
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(requireClCode) };
    }

    async getClCode(clsfCd: string, config?: AxiosRequestConfig): Promise<CmmnClCode> {
        const response = await this.executeGenerated(getClCodeOperation, { path: { clCode: clsfCd }, config });
        return requireClCode(response);
    }

    async createClCode(data: Partial<CmmnClCode>, config?: AxiosRequestConfig): Promise<void> {
        await this.executeGenerated(createClCodeOperation, {
            body: data as components['schemas']['CmmnClCodeDto'],
            config,
        });
    }

    async updateClCode(clsfCd: string, data: Partial<CmmnClCode>, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(updateClCodeOperation, {
            path: { clCode: clsfCd },
            body: data as components['schemas']['CmmnClCodeDto'],
            config,
        });
    }

    // --- 공통코드 (Common Code) ---
    async getCmmnCodeList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<CmmnCode>> {
        const response = await this.executeGenerated(getCmmnCodeListOperation, {
            query: toCodeSearchQuery(params),
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(requireCmmnCode) };
    }

    /** 공통코드 변경 이력(최신순). page 는 1부터 센다(ADR-0036). */
    async getCodeChangeHistory(
        scope: CommonCodeChangeScope,
        page: number,
        size: number,
        config?: AxiosRequestConfig,
    ): Promise<PageResponse<CommonCodeChange>> {
        const response = await this.executeGenerated(getChangeHistoryOperation, {
            query: { ...scope, page, size },
            config,
        });
        return copyPageResponse(response, '코드');
    }

    async getCmmnCode(cdId: string, config?: AxiosRequestConfig): Promise<CmmnCode> {
        const response = await this.executeGenerated(getCmmnCodeOperation, { path: { codeId: cdId }, config });
        return requireCmmnCode(response);
    }

    async createCmmnCode(data: Partial<CmmnCode>, config?: AxiosRequestConfig): Promise<void> {
        await this.executeGenerated(createCmmnCodeOperation, {
            body: data as components['schemas']['CmmnCodeDto'],
            config,
        });
    }

    async updateCmmnCode(cdId: string, data: Partial<CmmnCode>, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(updateCmmnCodeOperation, {
            path: { codeId: cdId },
            body: data as components['schemas']['CmmnCodeDto'],
            config,
        });
    }

    /**
     * 공통코드 계층 일괄 저장 — 코드 탐색기 편집(드래그앤드롭)의 소속 분류 이동을 반영한다.
     * 각 항목은 cdId·clsfCd 가 모두 필수다(둘 중 하나라도 비면 서버가 400 으로 막는다).
     * tb_com_cd 에 정렬 컬럼이 없어 분류 내 순서는 전송·저장 대상이 아니다.
     */
    async updateCmmnCodeHierarchy(data: CmmnCodeHierarchyItem[], config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(updateCmmnCodeHierarchyOperation, {
            body: data,
            config: { ...config, timeout: 60000 },
        });
    }

    // --- 상세코드 (Detail Code) ---
    async getDetailCodeList(params?: SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<CmmnDetailCode>> {
        const response = await this.executeGenerated(getDetailCodeListOperation, {
            query: toCodeSearchQuery(params),
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(requireDetailCode) };
    }

    async getDetailCode(cdId: string, dtlCd: string, config?: AxiosRequestConfig): Promise<CmmnDetailCode> {
        const response = await this.executeGenerated(getDetailCodeOperation, {
            path: { codeId: cdId, code: dtlCd },
            config,
        });
        return requireDetailCode(response);
    }

    async createDetailCode(data: Partial<CmmnDetailCode>, config?: AxiosRequestConfig): Promise<void> {
        await this.executeGenerated(createDetailCodeOperation, {
            body: data as components['schemas']['CmmnDetailCodeDto'],
            config,
        });
    }

    async updateDetailCode(cdId: string, dtlCd: string, data: Partial<CmmnDetailCode>, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(updateDetailCodeOperation, {
            path: { codeId: cdId, code: dtlCd },
            body: data as components['schemas']['CmmnDetailCodeDto'],
            config,
        });
    }

    async deleteDetailCode(cdId: string, dtlCd: string, version: number, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(deleteDetailCodeOperation, {
            path: { codeId: cdId, code: dtlCd },
            query: { version },
            config,
        });
    }

    // --- 행정코드 (Administrative Code) ---
    async getAdministCodeList(
        params?: SearchParams & { admdstSeCd?: '1' | '2'; useYn?: 'Y' | 'N' },
        config?: AxiosRequestConfig,
    ): Promise<PageResponse<AdministCode>> {
        const { admdstSeCd, useYn, ...searchParams } = params ?? {};
        const response = await this.executeGenerated(getAdministCodeListOperation, {
            query: {
                ...toCodeSearchQuery(searchParams),
                ...(admdstSeCd ? { admdstSeCd } : {}),
                ...(useYn ? { useYn } : {}),
            },
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(requireAdministCode) };
    }

    async getAdministCodeDetail(admdstCd: string, config?: AxiosRequestConfig): Promise<AdministCode> {
        const response = await this.executeGenerated(getAdministCodeDetailOperation, {
            path: { code: admdstCd },
            config,
        });
        return requireAdministCode(response);
    }

    async createAdministCode(data: AdministCode, config?: AxiosRequestConfig): Promise<void> {
        await this.executeGenerated(createAdministCodeOperation, {
            body: data as components['schemas']['AdministCodeDto'],
            config,
        });
    }

    async updateAdministCode(admdstCd: string, data: AdministCode, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(updateAdministCodeOperation, {
            path: { code: admdstCd },
            body: data as components['schemas']['AdministCodeDto'],
            config,
        });
    }

    async deleteAdministCode(admdstCd: string, version: number, config?: AxiosRequestConfig): Promise<void> {
        return this.executeGenerated(deleteAdministCodeOperation, {
            path: { code: admdstCd },
            query: { version },
            config,
        });
    }

    // --- 기관코드 (Institution Code) ---
    async getInstitutionCodeList(
        params?: SearchParams & { ablYn?: '0' | '1' },
        config?: AxiosRequestConfig,
    ): Promise<PageResponse<InstitutionCode>> {
        const { ablYn, ...searchParams } = params ?? {};
        const response = await this.executeGenerated(getInstitutionCodeListOperation, {
            query: {
                ...toCodeSearchQuery(searchParams),
                ...(ablYn ? { ablYn } : {}),
            },
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(toInstitutionCode) };
    }

    /** 기관코드 수신 내역 조회 */
    async getInstitutionCodeRecptnList(
        params?: SearchParams & { procSe?: '0' | '1' },
        config?: AxiosRequestConfig,
    ): Promise<PageResponse<InstitutionCodeRecptn>> {
        const { procSe, ...searchParams } = params ?? {};
        const response = await this.executeGenerated(getInstitutionCodeRecptnListOperation, {
            query: {
                ...toCodeSearchQuery(searchParams),
                ...(procSe ? { procSe } : {}),
            },
            config,
        });
        const page = copyPageResponse(response, '코드');
        return { ...page, list: page.list.map(toInstitutionReception) };
    }

    /** 기관코드 수신 처리 */
    async processInstitutionCodeRecptn(target: { ocrnYmd: string, instCd: string, jobSn: number }, config?: AxiosRequestConfig): Promise<void> {
        // 서버 시그니처는 @Valid @RequestBody InstitutionCodeRecptnDto 다. 종전에는 본문 없이
        // 쿼리 파라미터로만 보내 항상 400(Required request body is missing)이었다.
        // 완료 구분값(procSe)은 보내지 않는다 — 서버가 상수로 고정한다.
        return this.executeGenerated(processInstitutionCodeRecptnOperation, { body: target, config });
    }
}

export const codeAdminService = new CodeAdminService();
