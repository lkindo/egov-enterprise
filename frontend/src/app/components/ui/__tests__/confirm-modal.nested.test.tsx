import { act, fireEvent, render, screen } from '@testing-library/react';
import { memo } from 'react';
import { describe, expect, it, vi } from 'vitest';

// 전역 테스트 설정이 확인 대화상자를 대역으로 바꾼다 — 이 파일은 실제 구현을 본다.
vi.unmock('@/app/components/ui/confirm-modal');

import { ConfirmProvider, useConfirm } from '../confirm-modal';
import { advanceAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';

/**
 * [2026-09-26 DIP C8] 확인이 열린 채 다른 확인을 부르면 앞의 Promise 가 교체되어 영원히 끝나지 않았다 —
 * 그 흐름의 잠금(ref)과 비활성 버튼이 풀리지 않았다. 새 확인이 열리면 앞의 확인은 취소(false)로 끝난다.
 */
const results: Array<{ label: string; value: boolean }> = [];

function Harness() {
  const confirm = useConfirm();
  const ask = (label: string) => {
    void confirm({ title: `${label} 확인`, message: `${label} 할까요?`, confirmText: '확인' })
      .then((value) => results.push({ label, value }));
  };
  return (
    <>
      <button type="button" onClick={() => ask('첫째')}>첫째 묻기</button>
      <button type="button" onClick={() => ask('둘째')}>둘째 묻기</button>
    </>
  );
}

describe('ConfirmProvider 중첩 확인', () => {
  it('새 확인이 열리면 앞의 확인은 취소로 끝나고, 나중 확인은 사용자의 답으로 끝난다', async () => {
    results.length = 0;
    render(<ConfirmProvider><Harness /></ConfirmProvider>);

    fireEvent.click(screen.getByRole('button', { name: '첫째 묻기' }));
    expect(await screen.findByText('첫째 할까요?')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '둘째 묻기', hidden: true })); });
    expect(results).toEqual([{ label: '첫째', value: false }]);
    expect(await screen.findByText('둘째 할까요?')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '확인' })); });
    expect(results).toEqual([{ label: '첫째', value: false }, { label: '둘째', value: true }]);
  });

  it('하나만 열리면 종전처럼 답을 돌려준다', async () => {
    results.length = 0;
    render(<ConfirmProvider><Harness /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: '첫째 묻기' }));
    await screen.findByText('첫째 할까요?');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '취소' })); });
    expect(results).toEqual([{ label: '첫째', value: false }]);
  });

  it('확인 상태가 바뀌어도 같은 confirm을 쓰는 memo 소비자를 다시 렌더하지 않는다', async () => {
    const rendered = vi.fn();
    const settled: Array<{ label: string; value: boolean }> = [];
    const Consumer = memo(function Consumer() {
      const confirm = useConfirm();
      rendered();
      const ask = (label: string) => {
        void confirm({ title: `${label} 확인`, message: `${label} 할까요?` })
          .then(value => settled.push({ label, value }));
      };
      return <>
        <button type="button" onClick={() => ask('첫째')}>첫째 묻기</button>
        <button type="button" onClick={() => ask('둘째')}>둘째 묻기</button>
      </>;
    });
    render(<ConfirmProvider><Consumer /></ConfirmProvider>);
    const initialRenders = rendered.mock.calls.length;
    expect(initialRenders).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '첫째 묻기' }));
    expect(await screen.findByText('첫째 할까요?')).toBeInTheDocument();
    expect(rendered).toHaveBeenCalledTimes(initialRenders);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '둘째 묻기', hidden: true })); });
    expect(await screen.findByText('둘째 할까요?')).toBeInTheDocument();
    expect(settled).toEqual([{ label: '첫째', value: false }]);
    expect(rendered).toHaveBeenCalledTimes(initialRenders);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '확인' })); });
    expect(settled).toEqual([{ label: '첫째', value: false }, { label: '둘째', value: true }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(rendered).toHaveBeenCalledTimes(initialRenders);
  });

  it('AbortSignal 이 중단되면 열린 확인창을 즉시 닫고 문구를 제거하며 false 로 끝낸다', async () => {
    const controller = new AbortController();
    let settled: boolean | undefined;
    function AbortHarness() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({
              title: '주소록 삭제',
              message: "소유자 'user-a'의 '비밀 주소록' 을 삭제합니다.",
              confirmText: '삭제',
              signal: controller.signal,
            }).then((value) => { settled = value; });
          }}
        >
          중단 가능 확인
        </button>
      );
    }

    render(<ConfirmProvider><AbortHarness /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: '중단 가능 확인' }));
    expect(await screen.findByText(/user-a/)).toBeInTheDocument();

    await act(async () => { controller.abort(); });

    expect(settled).toBe(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/user-a/)).not.toBeInTheDocument();
  });

  it('ConfirmProvider 언마운트 시 대기 중이던 confirm Promise 를 false 로 종료한다', async () => {
    let settled: boolean | undefined;
    function PendingHarness() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({ title: '대기 확인', message: '계속할까요?' }).then((value) => { settled = value; });
          }}
        >
          대기 묻기
        </button>
      );
    }

    const view = render(<ConfirmProvider><PendingHarness /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: '대기 묻기' }));
    expect(await screen.findByText('계속할까요?')).toBeInTheDocument();

    view.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(settled).toBe(false);
  });

  it('인증 epoch 가 전진하면 열린 확인창을 즉시 닫고 문구를 지우며 false 로 종료한다', async () => {
    let settled: boolean | undefined;
    function EpochHarness() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({ title: '전환 확인', message: '이전 계정 비밀 문구' }).then((value) => { settled = value; });
          }}
        >
          전환 묻기
        </button>
      );
    }

    render(<ConfirmProvider><EpochHarness /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: '전환 묻기' }));
    expect(await screen.findByText('이전 계정 비밀 문구')).toBeInTheDocument();

    await act(async () => { advanceAuthorizationRequestEpoch(); });
    expect(settled).toBe(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('이전 계정 비밀 문구')).not.toBeInTheDocument();
  });
});
