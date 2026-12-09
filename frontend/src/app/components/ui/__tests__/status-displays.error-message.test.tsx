import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ErrorStateDisplay } from '../status-displays';

// 음성 입력 사용자는 보이는 글자로 단추를 부른다 — 접근 이름이 보이는 글자로 시작해야 한다(WCAG 2.5.3).
describe('ErrorStateDisplay 다시 시도 단추', () => {
  it('접근 이름이 보이는 글자 "다시 시도"로 시작하고, 누르면 onRetry 를 부른다', () => {
    const onRetry = vi.fn();
    render(<ErrorStateDisplay error={new Error('실패')} onRetry={onRetry} />);

    const retry = screen.getByTestId('error-state-retry');
    expect(retry).not.toHaveAttribute('aria-label');
    expect(retry).toHaveAccessibleName('다시 시도 데이터 불러오기');
    expect(screen.getByRole('button', { name: '다시 시도 데이터 불러오기' })).toBe(retry);

    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

/**
 * 오류 상태의 상세 문구에는 사용자에게 보여 줄 문장만 싣는다.
 *
 * 서버 문구가 없는 axios 오류의 message 는 transport 원문(`Network Error`,
 * `Request failed with status code 500`)이다. 그 문장은 사용자가 무엇을 해야 하는지 말하지 않고
 * 콘텐츠 가이드 §5 가 금지한다. 원문 대신 이 컴포넌트의 기본 안내가 말하게 한다.
 */
describe('ErrorStateDisplay 상세 문구', () => {
  it('서버 문구가 없는 axios 오류는 원문을 보여 주지 않는다', () => {
    const error = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
    render(<ErrorStateDisplay error={error} />);

    expect(screen.queryByText('Network Error')).toBeNull();
    expect(screen.getByText('데이터를 불러오지 못했습니다')).toBeInTheDocument();
  });

  it('서버가 준 문구는 그대로 보여 준다', () => {
    const error = Object.assign(new Error('Request failed with status code 400'), {
      isAxiosError: true,
      response: { status: 400, data: { message: '조회 기간을 확인해 주세요.' } },
    });
    render(<ErrorStateDisplay error={error} />);

    expect(screen.getByText('조회 기간을 확인해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText('Request failed with status code 400')).toBeNull();
  });

  it('axios 가 아닌 오류와 문자열 사유는 그대로 보여 준다', () => {
    const { rerender } = render(<ErrorStateDisplay error={new Error('알림을 불러오지 못했습니다.')} />);
    expect(screen.getByText('알림을 불러오지 못했습니다.')).toBeInTheDocument();

    rerender(<ErrorStateDisplay error="목록을 불러오지 못했습니다." />);
    expect(screen.getByText('목록을 불러오지 못했습니다.')).toBeInTheDocument();
  });
});

/**
 * 403 은 기다리거나 다시 시도해도 풀리지 않는다 — 화면 용어 원장 permission-denied 는 '일시적 오류' 암시를 금지한다.
 * 권한 안내를 보이고 재시도 단추를 두지 않는다. 그 밖의 상태(500 등)는 일시 오류 안내와 재시도를 유지한다.
 */
describe('ErrorStateDisplay 상태별 안내', () => {
  it('403 이면 권한 안내를 보이고 일시 오류 안내와 다시 시도 단추를 두지 않는다', () => {
    const error = Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { status: 403, data: { message: '접근 권한이 없습니다.' } },
    });
    const onRetry = vi.fn();
    render(<ErrorStateDisplay error={error} onRetry={onRetry} />);

    expect(screen.getByRole('alert')).toHaveTextContent('조회할 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.');
    expect(screen.queryByText(/일시적인 오류로/)).toBeNull();
    expect(screen.queryByTestId('error-state-retry')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('상태가 평탄화된 서버 액션 오류(status 403)도 권한 안내로 본다', () => {
    render(<ErrorStateDisplay error={{ status: 403, message: '접근 권한이 없습니다.' }} />);

    expect(screen.getByRole('alert')).toHaveTextContent('조회할 권한이 없습니다.');
    expect(screen.queryByTestId('error-state-retry')).toBeNull();
  });

  it('500 이면 일시 오류 안내와 다시 시도 단추를 그대로 둔다', () => {
    const error = Object.assign(new Error('Request failed with status code 500'), {
      isAxiosError: true,
      response: { status: 500, data: {} },
    });
    const onRetry = vi.fn();
    render(<ErrorStateDisplay error={error} onRetry={onRetry} />);

    expect(screen.getByRole('alert')).toHaveTextContent('일시적인 오류로 데이터를 불러오지 못했습니다.');
    expect(screen.queryByText(/조회할 권한이 없습니다/)).toBeNull();
    fireEvent.click(screen.getByTestId('error-state-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
