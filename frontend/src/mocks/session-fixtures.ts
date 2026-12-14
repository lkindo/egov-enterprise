import { contractJson } from '@/test-utils/contract-response';
import { getMeOperation } from '@/types/generated-operations/user';
import { loginOperation } from '@/types/generated-operations/auth-api-controller';

export const currentUser = () => contractJson(getMeOperation, {
  userId: 'admin',
  userNm: '관리자',
  esntlId: 'USRCNFRM_00000000001',
  role: 'ROLE_ADMIN',
  groups: ['ROLE_ADMIN'], permissions: [], authorizationVersion: 'fixture-authorization-v1',
  emlAddr: 'admin@egov.go.kr'
});
export const login = () => contractJson(loginOperation, {
  accessToken: 'fixture-access-token',
  role: 'ROLE_ADMIN',
  groups: ['ROLE_ADMIN'], permissions: [], authorizationVersion: 'fixture-authorization-v1',
});
