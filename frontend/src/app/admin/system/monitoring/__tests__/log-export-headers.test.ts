import { describe, expect, it } from 'vitest';
import { LOGIN_LOG_EXPORT_HEADERS } from '../log-export-headers';

describe('monitoring log export contracts', () => {
  it('exports only generated LoginLogDto fields, including failure details', () => {
    expect(LOGIN_LOG_EXPORT_HEADERS).toEqual([
      { label: '로그인 일련번호', key: 'lgnSn' },
      { label: '로그인ID', key: 'loginId' },
      { label: '접속 방법', key: 'loginMthd' },
      { label: '접속IP', key: 'loginIp' },
      { label: '오류여부', key: 'errOccrrAt' },
      { label: '오류코드', key: 'errorCode' },
      { label: '일시', key: 'creatDt' },
    ]);
  });
});
