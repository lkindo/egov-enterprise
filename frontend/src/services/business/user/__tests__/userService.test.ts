import { expect, it } from 'vitest';
import { userService } from '../userService';

it('프로필 화면에서 사용하는 내 정보 조회가 MSW 응답을 읽는다', async () => {
  await expect(userService.getMe()).resolves.toMatchObject({
    userId: 'admin',
    userNm: '관리자',
    role: 'ROLE_ADMIN',
  });
});
