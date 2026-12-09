import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BulkUserDepartmentDialog, BulkUserStatusDialog } from '../UserBulkActionDialogs';
import type { UserManage } from '@/types/foundation/user';
import type { FlattenedDept } from '../departments/treeUtils';

/**
 * 부서 일괄 이동 대화상자의 빈 목록 문구.
 *
 * [2026-11-07 화면 용어 원장 검토] 대화상자가 조회 중 여부만 받아, 부서 조회가 실패해도 '이동할 수 있는 부서가 없습니다' 라고
 * 말했다(server-error 의 mustNotImply: 데이터 없음). 실패는 실패로 말하고 다시 불러올 길을 준다.
 */
const USERS = [{ userId: 'kim01', userNm: '김하나', esntlId: 'E-1' }] as UserManage[];

function renderDialog(overrides: Partial<React.ComponentProps<typeof BulkUserDepartmentDialog>> = {}) {
  const onRetry = vi.fn();
  render(
    <BulkUserDepartmentDialog
      isOpen
      users={USERS}
      isSaving={false}
      onClose={vi.fn()}
      footer={null}
      departments={[]}
      isLoading={false}
      isError={false}
      onRetry={onRetry}
      departmentId=""
      onDepartmentChange={vi.fn()}
      {...overrides}
    />,
  );
  return { onRetry };
}

describe('부서 일괄 이동 — 빈 목록', () => {
  it('부서 조회가 실패하면 부서가 없다고 말하지 않고 실패를 알리며 다시 불러올 수 있다', () => {
    const { onRetry } = renderDialog({ isError: true });

    expect(screen.getByRole('alert')).toHaveTextContent('부서 목록을 불러오지 못했습니다.');
    expect(screen.queryByText('이동할 수 있는 부서가 없습니다.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '부서 목록 다시 불러오기' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('조회가 끝났는데 부서가 없으면 그대로 말한다', () => {
    renderDialog();

    expect(screen.getByText('이동할 수 있는 부서가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('불러오는 중에는 부서가 없다고 말하지 않는다', () => {
    renderDialog({ isLoading: true });

    expect(screen.getByText('부서 목록을 불러오는 중입니다...')).toBeInTheDocument();
    expect(screen.queryByText('이동할 수 있는 부서가 없습니다.')).not.toBeInTheDocument();
  });
});

const DEPARTMENTS = [
  { ognzId: 'D-100', ognzNm: '기획부', parentId: null, depth: 0, index: 0 },
  { ognzId: 'D-200', ognzNm: '개발부', parentId: null, depth: 0, index: 1 },
] as FlattenedDept[];

describe('부서 일괄 이동 — 부서 코드 대비', () => {
  it('고른 행의 부서 코드는 투명도로 흐리지 않고 단추 글자색을 그대로 받는다', () => {
    renderDialog({ departments: DEPARTMENTS, departmentId: 'D-100' });

    const selected = screen.getByText('D-100');
    expect(screen.getByRole('radio', { name: /기획부/ })).toHaveAttribute('aria-checked', 'true');
    expect(selected.className).not.toMatch(/(?:^|\s)opacity-/);
    expect(selected).not.toHaveClass('text-muted-foreground');

    const other = screen.getByText('D-200');
    expect(other.className).not.toMatch(/(?:^|\s)opacity-/);
    expect(other).toHaveClass('text-muted-foreground');
  });
});

describe('일괄 작업 대화상자 — 저장 중 닫기', () => {
  it('부서 이동을 실행하는 동안 Esc·닫기 단추로 창을 닫지 않는다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderDialog({ isSaving: true, onClose, departments: DEPARTMENTS, departmentId: 'D-100' });

    expect(screen.getByRole('button', { name: '닫기' })).toBeDisabled();
    // 저장 중에는 단추가 모두 잠겨 있다 — 초점은 창 제목(tabIndex -1)에 둔다.
    screen.getByRole('heading', { name: '부서 일괄 이동' }).focus();
    await user.keyboard('{Escape}');

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '부서 일괄 이동' })).toBeVisible();
  });

  it('부서 이동을 실행하지 않을 때는 Esc 로 닫는다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderDialog({ onClose });

    const close = screen.getByRole('button', { name: '닫기' });
    expect(close).toBeEnabled();
    close.focus();
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('상태를 적용하는 동안 Esc·닫기 단추로 창을 닫지 않는다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <BulkUserStatusDialog
        isOpen
        users={USERS}
        isSaving
        onClose={onClose}
        footer={null}
        status="P"
        onStatusChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '닫기' })).toBeDisabled();
    screen.getByRole('heading', { name: '사용자 상태 일괄 변경' }).focus();
    await user.keyboard('{Escape}');

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '사용자 상태 일괄 변경' })).toBeVisible();
  });
});
