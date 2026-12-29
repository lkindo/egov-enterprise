import { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { saveBlob } from '@/lib/save-blob';
import type { components } from '@/types/generated-api';
import {
  checkDeptBulkFileOperation,
  deleteDeptOperation,
  deptBulkTemplateOperation,
  getDeptOperation,
  getDeptTreeOperation,
  insertDeptOperation,
  registerDeptsInBulkOperation,
  type GeneratedOperationRequest,
  updateDeptOperation,
  updateDeptHierarchyOperation,
} from '@/types/generated-operations';

/** 부서 일괄 등록 파일의 행 검사 결과. */
export type DeptBulkCheckRow = components['schemas']['DeptBulkCheckRow'];

export interface Department {
  ognzId: string;
  ognzNm: string;
  ognzExpln?: string;
  /** 상위 부서 ID. 없으면 최상위(루트). [V2_26] */
  upOgnzId?: string;
  /** 동일 상위 내 정렬 순서. [V2_26] */
  sortOrdr?: number;
  /** 낙관적 잠금 버전(V2_155). 조직도에서 받은 값을 수정 요청에 그대로 돌려보낸다(다르면 409). */
  version?: number;
}

/** 부서(조직) 관리 API 클라이언트 — /api/v1/admin/system/departments */
class DeptAdminService extends ApiService {
  /** 일괄 등록 서식을 파일로 저장한다. */
  async downloadBulkTemplate(): Promise<void> {
    saveBlob(await this.executeGenerated(deptBulkTemplateOperation, { config: { suppressErrorToast: true } }) as Blob, '부서_등록_서식.xlsx');
  }

  /** 파일을 저장하지 않고 행마다 등록할 수 있는지 검사한다. 실패는 부르는 화면이 보인다. */
  async checkBulkFile(file: File): Promise<DeptBulkCheckRow[]> {
    return this.executeGeneratedMultipart(checkDeptBulkFileOperation, {
      body: { file }, config: { suppressErrorToast: true, timeout: 60_000 },
    }) as Promise<DeptBulkCheckRow[]>;
  }

  /** 검사한 부서를 모두 등록하고 새로 만든 수를 돌려준다. 하나라도 어긋나면 아무것도 저장하지 않는다. */
  async registerInBulk(depts: components['schemas']['DeptBulkRegisterItem'][]): Promise<number> {
    return this.executeGenerated(registerDeptsInBulkOperation, {
      body: { depts }, config: { suppressErrorToast: true, timeout: 60_000 },
    }) as Promise<number>;
  }

  /**
   * 조직도(트리) 전용 전량 조회 — `/tree` 엔드포인트를 사용한다.
   * 페이징 파라미터 없이 서버가 Pageable.unpaged() 로 전량을 반환하므로,
   * size=1000 같은 임의값에 의존하지 않아도 된다(D-11).
   */
  async getDeptTree(keyword?: string, config?: AxiosRequestConfig): Promise<Department[]> {
    return this.executeGenerated(getDeptTreeOperation, {
      query: keyword ? { keyword } : {},
      config,
    }) as Promise<Department[]>;
  }

  /** 부서 상세 조회 */
  async getDept(deptId: string, config?: AxiosRequestConfig): Promise<Department> {
    return this.executeGenerated(getDeptOperation, { path: { deptId }, config }) as Promise<Department>;
  }

  /** 부서 등록. ognzId 는 서버가 채번하며 생성된 ID 를 반환한다. */
  async createDept(data: Partial<Department>, config?: AxiosRequestConfig): Promise<string> {
    return this.executeGenerated(insertDeptOperation, {
      body: data as GeneratedOperationRequest<'insertDept'>,
      config,
    });
  }

  /** 부서 정보 수정 */
  async updateDept(deptId: string, data: Partial<Department>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateDeptOperation, {
      path: { deptId },
      body: data as GeneratedOperationRequest<'updateDept'>,
      config,
    });
  }

  /**
   * 조직 계층 일괄 저장 — 조직도 편집(드래그앤드롭) 결과의 상위/순서를 반영한다.
   * 각 항목은 ognzId 와 조직도에서 받은 version 이 필수이며 upOgnzId 가 없으면 최상위로 처리된다. 버전이 낡았으면 409 다. [V2_26]
   */
  async updateDeptHierarchy(items: Array<Pick<Department, 'ognzId'> & { upOgnzId?: string; sortOrdr?: number; version: number }>, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateDeptHierarchyOperation, {
      body: items,
      config: { ...config, timeout: 60000 },
    });
  }

  /**
   * 부서 삭제. 조직도에서 받은 version 을 함께 보낸다 — 그사이 다른 관리자가 그 부서를 바꿨으면 409 로 막혀, 바뀐 부서를
   * 다시 보지 않고 지우지 않는다. 소속 사용자·하위 부서가 있어도 409 다.
   */
  async deleteDept(deptId: string, version: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteDeptOperation, { path: { deptId }, query: { version }, config });
  }
}

export const deptAdminService = new DeptAdminService();
