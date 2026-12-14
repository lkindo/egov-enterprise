import { AxiosError } from 'axios';
import { describe, expect, it } from 'vitest';
import { failureMessage, userFacingErrorMessage } from '../safe-error-log';

/**
 * 사용자에게 보여 줄 오류 문장의 단일 규칙.
 *
 * 오류 패널·Server Action·토스트가 이 함수 하나를 쓴다. axios 의 transport 원문은 사용자 문장이 아니고
 * (콘텐츠 가이드 §5, ADR-0002), 서버가 준 문구만 그대로 보여 준다.
 */
describe('userFacingErrorMessage', () => {
  it('서버 문구가 없는 axios 오류는 transport 원문을 버린다', () => {
    expect(userFacingErrorMessage(new AxiosError('Network Error', 'ERR_NETWORK'))).toBeUndefined();
    expect(userFacingErrorMessage(new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED'))).toBeUndefined();
  });

  it('직렬화돼 평범한 객체가 된 axios 오류도 원문을 버린다', () => {
    expect(userFacingErrorMessage({ isAxiosError: true, message: 'Request failed with status code 500' })).toBeUndefined();
  });

  it('서버가 준 문구는 axios 오류든 평범한 객체든 그대로 쓴다', () => {
    const axiosError = new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 400, data: { message: '제목을 입력해주세요.' } } as never);
    expect(userFacingErrorMessage(axiosError)).toBe('제목을 입력해주세요.');
    expect(userFacingErrorMessage({ response: { data: { message: ' 권한이 없습니다. ' } } })).toBe('권한이 없습니다.');
  });

  it('axios 가 아닌 오류와 문자열은 그대로 쓰고, 비어 있거나 형태가 다르면 undefined 다', () => {
    expect(userFacingErrorMessage(new Error('알림을 불러오지 못했습니다.'))).toBe('알림을 불러오지 못했습니다.');
    expect(userFacingErrorMessage('목록을 불러오지 못했습니다.')).toBe('목록을 불러오지 못했습니다.');
    expect(userFacingErrorMessage('   ')).toBeUndefined();
    expect(userFacingErrorMessage(null)).toBeUndefined();
    expect(userFacingErrorMessage(42)).toBeUndefined();
  });

  it('문자열이나 Error 로 넘어온 axios 전송 오류 문구는 사용자 문장으로 쓰지 않는다', () => {
    for (const text of ['Request failed with status code 500', 'Network Error', 'timeout of 10000ms exceeded', 'canceled']) {
      expect(userFacingErrorMessage(text)).toBeUndefined();
      expect(userFacingErrorMessage(new Error(text))).toBeUndefined();
    }
    expect(userFacingErrorMessage('권한이 없습니다.')).toBe('권한이 없습니다.');
  });

  it('Server Action 전송 실패의 fetch·Next·React 원문은 사용자 문장으로 쓰지 않아 과업별 기본 문구가 쓰인다', () => {
    for (const text of [
      'Failed to fetch',
      'Load failed',
      'NetworkError when attempting to fetch resource.',
      'An unexpected response was received from the server.',
      'Connection closed.',
      'Minified React error #412; visit https://react.dev/errors/412 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.',
      'An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details.',
    ]) {
      expect(userFacingErrorMessage(new Error(text))).toBeUndefined();
      expect(failureMessage(new TypeError(text), '상태 변경 중 오류가 발생했습니다.')).toBe('상태 변경 중 오류가 발생했습니다.');
    }
    expect(userFacingErrorMessage(new Error('연결이 끊긴 사용자는 다시 로그인해 주세요.'))).toBe('연결이 끊긴 사용자는 다시 로그인해 주세요.');
    // 전송 문구로 시작할 뿐인 사용자 문장(파일 이름 등)은 버리지 않는다.
    for (const text of [
      'Load failed.pdf 크기가 10MB를 초과합니다.',
      'Failed to fetch.csv 형식이 올바르지 않습니다.',
      'Connection closed.txt 파일은 지원하지 않습니다.',
    ]) {
      expect(userFacingErrorMessage(new Error(text))).toBe(text);
    }
  });
});
