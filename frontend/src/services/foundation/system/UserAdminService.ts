import type { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { copyPageResponse } from '@/services/core/page-response';
import { saveBlob } from '@/lib/save-blob';
import type { PageResponse, SearchParams } from '@/types/foundation/system';
import type { UserManage, UserSearchParams } from '@/types/foundation/user';
import type { components, operations } from '@/types/generated-api';
import {
  checkIdDplctOperation,
  checkUserBulkFileOperation,
  deleteUserOperation,
  deleteUsersOperation,
  getDepartmentRecipientsOperation,
  getUserOperation,
  getUsersOperation,
  insertUserOperation,
  registerUsersInBulkOperation,
  userBulkTemplateOperation,
  moveUsersToDeptOperation,
  updatePasswordByAdminOperation,
  unlockUserOperation,
  forceLogoutOperation,
  updateUserOperation,
  updateUsersStatusOperation,
  type GeneratedOperationRequest,
} from '@/types/generated-operations';

type UserListQuery = NonNullable<operations['getUsers']['parameters']['query']>;
type UserProfileUpdate = components['schemas']['UserProfileUpdateRequest'];
/** 일괄 상태 변경이 받는 계정 상태 코드(P 정상 · A 승인 대기 · D 비활성). 서버가 이 어휘 밖을 400 으로 거부한다. */
export type UserStatusCode = components['schemas']['BulkStatusRequest']['status'];
type UserResponse = Omit<
  components['schemas']['UserDto'],
  'pswd'
>;
/** 사용자 일괄 등록 파일의 행 검사 결과. */
export type UserBulkCheckRow = components['schemas']['UserBulkCheckRow'];
type UserBulkItem = Pick<components['schemas']['UserDto'], 'userId' | 'userNm' | 'ognzId' | 'emplNo' | 'ofcpsNm' | 'emlAddr' | 'mblTelno' | 'officeTelno'> & { pswd: string };
/** 관리자 사용자 목록의 한 행(2026-10-19) — 휴대전화·이메일은 가린 값이며 원문은 상세(UserDto)에서만 온다. */
type UserListItemResponse = components['schemas']['UserListItemDto'];

/** 목록 인자를 생성 query 로 옮긴다. `page`(1부터)·`size` 는 서버 이름·기준 그대로다(ADR-0036). */
function toUserListQuery(params?: UserSearchParams | SearchParams): UserListQuery {
  if (!params) return {};
  const normalizedParams = params as UserSearchParams & SearchParams;
  const { searchWrd, ...query } = normalizedParams;
  const generatedQuery = query as UserListQuery;

  if (generatedQuery.searchKeyword === undefined && typeof searchWrd === 'string') {
    generatedQuery.searchKeyword = searchWrd;
  }
  return generatedQuery;
}

function toUserManage(item: UserResponse & Pick<UserListItemResponse, 'lastLoginAt'>): UserManage {
  if (
    typeof item.userId !== 'string'
    || typeof item.userNm !== 'string'
  ) {
    throw new Error('사용자 응답이 필수 공개 계약과 일치하지 않습니다.');
  }

  const result: UserManage = {
    userId: item.userId,
    userNm: item.userNm,
  };
  const optionalFields = [
    'userSttsCd',
    'emlAddr',
    'groupId',
    'esntlId',
    'mblTelno',
    'areaNo',
    'middleTelno',
    'endTelno',
    'faxNo',
    'zip',
    'homeAddr',
    'daddr',
    'ognzId',
    'emplNo',
    'gndrCd',
    'brthYmd',
    // [2026-09-20] 목록 projection(UserRepositoryImpl 10필드)이 실제로 내려주는데 여기 whitelist 에
    //   없어 버려지던 세 필드. 서버가 보낸 값을 화면이 못 쓰는 상태였고, 그래서 사용자 목록이
    //   이름·ID 두 열만 그릴 수 있었다. 값을 합성하는 것이 아니라 오던 것을 보존하는 것이다.
    'ofcpsNm',
    'officeTelno',
    'crtDt',
    // [2026-09-26 DIP B5 F4] 서버(UserDto)가 목록·상세에 싣는 로그인 잠금 여부. whitelist 에 없어 버려져,
    //   상세의 '로그인 잠금 해제' 버튼(B4g)이 잠긴 계정에서도 보이지 않았다 — 화면 테스트는 서비스를 목으로
    //   막아 lckYn 을 직접 넣었으므로 이 손실을 보지 못했다.
    'lckYn',
    // [2026-10-01 결정 18] 상세 조회만 싣는 비밀번호 변경 필요·추가 인증 사용 여부.
    'passwordChangeRequired',
    'mfaEnabled',
    // 목록 행만 싣는 마지막 로그인 시각.
    'lastLoginAt',
    // [V2_156] 상세 조회만 싣는 프로필 편집 버전 — 수정 폼이 연 때의 값을 돌려보낸다.
    'version',
  ] as const;
  for (const field of optionalFields) {
    const value = item[field];
    if (value !== undefined) Object.assign(result, { [field]: value });
  }
  return result;
}

function toUserProfileUpdate(data: UserProfileUpdate): UserProfileUpdate {
  // [V2_156] 프로필 편집 버전은 필수다 — 연 때의 값이 아니면 서버가 409 로 거부한다(빠뜨리면 400).
  const result: UserProfileUpdate = { userNm: data.userNm, version: data.version };
  const optionalFields = [
    'emplNo',
    'areaNo',
    'middleTelno',
    'endTelno',
    'faxNo',
    'homeAddr',
    'daddr',
    'zip',
    'officeTelno',
    'mblTelno',
    'emlAddr',
    'ofcpsNm',
    'groupId',
    'ognzId',
    'pstinstCd',
  ] as const satisfies readonly (keyof UserProfileUpdate)[];
  for (const field of optionalFields) {
    const value = data[field];
    if (value !== undefined) Object.assign(result, { [field]: value });
  }
  return result;
}

/** 비밀번호 해시가 한 사람에 수백 ms 걸려 기본 제한 시간(15초)으로는 모자랄 수 있다. */
const BULK_TIMEOUT_MS = 60_000;

/** 사용자 관리 서비스 (Admin) */
class UserAdminService extends ApiService {
  /** 일괄 등록 서식을 파일로 저장한다. */
  async downloadBulkTemplate(): Promise<void> {
    saveBlob(await this.executeGenerated(userBulkTemplateOperation, { config: { suppressErrorToast: true } }) as Blob, '사용자_등록_서식.xlsx');
  }

  /** 파일을 저장하지 않고 행마다 등록할 수 있는지 검사한다. 실패는 부르는 화면이 보인다. */
  async checkBulkFile(file: File): Promise<UserBulkCheckRow[]> {
    return this.executeGeneratedMultipart(checkUserBulkFileOperation, {
      body: { file }, config: { suppressErrorToast: true, timeout: BULK_TIMEOUT_MS },
    }) as Promise<UserBulkCheckRow[]>;
  }

  /** 검사한 사용자를 등록한다. 모두 등록되거나 하나도 등록되지 않으며 등록한 수를 돌려준다. */
  async registerInBulk(users: UserBulkItem[]): Promise<number> {
    return this.executeGenerated(registerUsersInBulkOperation, {
      // 배열 안의 UserDto 는 응답 전용 필드까지 필수인 타입으로 생성된다. 그 필드는 보내지 않으며, 실행 때의 요청 검증이 막는다.
      body: { users: users as GeneratedOperationRequest<'registerUsersInBulk'>['users'] }, config: { suppressErrorToast: true, timeout: BULK_TIMEOUT_MS },
    }) as Promise<number>;
  }

  /** 사용자 목록 조회 (페이징) */
  async getUserList(params?: UserSearchParams | SearchParams, config?: AxiosRequestConfig): Promise<PageResponse<UserManage>> {
    const response = await this.executeGenerated(getUsersOperation, {
      query: toUserListQuery(params),
      config,
    });
    return copyPageResponse<UserListItemResponse, UserManage>(response, '사용자', toUserManage);
  }

  /**
   * 부서 소속 수신자(2026-09-27 DIP B5 F5) — 한 부서의 사용 중 계정인 직속 인원. 식별자·성명·부서명·부재만 온다(연락처 없음).
   * 최대 200명이며 넘으면 `truncated` 가 참이다.
   */
  async getDepartmentRecipients(ognzId: string, config?: AxiosRequestConfig) {
    return this.executeGenerated(getDepartmentRecipientsOperation, { path: { ognzId }, config });
  }

  /** 사용자 상세 조회 */
  async getUser(userId: string, config?: AxiosRequestConfig): Promise<UserManage> {
    const response = await this.executeGenerated(getUserOperation, { path: { userId }, config });
    const user = toUserManage(response);
    // 권한 그룹은 상세의 '권한 그룹' 칸이 읽는다. 같은 응답의 권한 목록·인가 버전은 화면이 쓰지 않아 싣지 않고,
    // 목록 행에는 그룹도 싣지 않는다(UserManage.groups 는 상세 전용이다).
    return Array.isArray(response.groups) ? { ...user, groups: response.groups } : user;
  }

  /** 사용자 등록 */
  async createUser(data: Partial<UserManage>, config?: AxiosRequestConfig): Promise<void> {
    await this.executeGenerated(insertUserOperation, {
      body: data as components['schemas']['UserDto'],
      config,
    });
  }

  /** 등록된 계정만 확인한다. 기존 기록과 동시 등록은 저장할 때 서버가 판정한다. */
  async isLoginIdRegistered(userId: string): Promise<boolean> {
    return this.executeGenerated(checkIdDplctOperation, { query: { userId } });
  }

  /** 사용자 정보 수정 */
  async updateUser(userId: string, data: UserProfileUpdate, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateUserOperation, {
      path: { userId },
      body: toUserProfileUpdate(data),
      config,
    });
  }

  /** 사용자 삭제 */
  async deleteUser(userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteUserOperation, { path: { userId }, config });
  }

  /** 사용자 다중 삭제 */
  async deleteUsers(userIds: string[], config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteUsersOperation, { body: userIds, config });
  }

  /** 비밀번호 변경 */
  async updatePassword(userId: string, data: { newPassword: string }, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updatePasswordByAdminOperation, {
      path: { userId },
      body: data,
      config,
    });
  }

  /** 계정 잠금 해제(DIP B4 P7). 비밀번호와 세션은 바꾸지 않는다. */
  /** [V2_153] 대상의 모든 로그인 세션을 지금 끊는다 — 발급된 토큰은 다음 요청부터 거부된다. 계정 상태·비밀번호는 그대로다. */
  async forceLogout(userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(forceLogoutOperation, { path: { userId }, config });
  }

  async unlockUser(userId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(unlockUserOperation, { path: { userId }, config });
  }

  /** 사용자 상태 일괄 변경 */
  async updateUsersStatus(userIds: string[], status: UserStatusCode, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateUsersStatusOperation, { body: { userIds, status }, config });
  }

  /** 사용자 부서 일괄 이동 */
  async moveUsersToDept(userIds: string[], ognzId: string, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(moveUsersToDeptOperation, { body: { userIds, ognzId }, config });
  }
}

export const userAdminService = new UserAdminService();
