import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { UserManageForm } from '../UserManageForm';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<void>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const EDIT_SEED = { userId: 'user_01', userNm: '보존할 사용자' };

/**
 * 부모(UserOrgHubClient.onUserSubmit)처럼 저장하는 동안 isPending 을 올리고, 필드 오류만 폼에 돌려주며 나머지 실패는
 * 알림으로 끝낸다. unlockDelayMs 는 잠금 해제 커밋이 오류 초점보다 늦는 순서를 만든다.
 */
function SavingHarness({ save, unlockDelayMs = 0 }: { save: () => Promise<void>; unlockDelayMs?: number }) {
  const [pending, setPending] = React.useState(false);
  return (
    <UserManageForm
      mode="edit"
      initialData={EDIT_SEED}
      departments={[]}
      isPending={pending}
      onCancel={vi.fn()}
      onSubmit={async () => {
        setPending(true);
        try {
          await save();
        } catch (error) {
          if (extractFieldErrors(error)) throw error;
        } finally {
          if (unlockDelayMs > 0) setTimeout(() => setPending(false), unlockDelayMs);
          else setPending(false);
        }
      }}
    />
  );
}

describe('UserManageForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('연 때 채운 값과 비교해 바뀐 입력을 알리고, 폼이 사라지면 지운다', async () => {
    const onDirtyChange = vi.fn();
    const { unmount } = render(
      <UserManageForm mode="edit" initialData={EDIT_SEED} departments={[]} onSubmit={vi.fn()} onCancel={vi.fn()} onDirtyChange={onDirtyChange} />,
    );
    // 수정으로 열자마자 바뀐 것으로 보지 않는다.
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);

    const name = screen.getByRole('textbox', { name: /사용자 성함/ });
    fireEvent.change(name, { target: { value: '바꾼 사용자' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.change(name, { target: { value: EDIT_SEED.userNm } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    fireEvent.change(name, { target: { value: '바꾼 사용자' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('부모가 저장하는 동안에만 입력칸을 잠근다', () => {
    const props = { mode: 'edit' as const, initialData: EDIT_SEED, departments: [], onSubmit: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<UserManageForm {...props} />);
    expect(screen.getByRole('textbox', { name: /사용자 성함/ })).toBeEnabled();

    rerender(<UserManageForm {...props} isPending />);
    expect(screen.getByRole('textbox', { name: /사용자 성함/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /이메일 주소/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /연락처/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: /소속 부서/ })).toBeDisabled();
  });

  it('입력칸에서 Enter 로 제출한 저장이 필드 오류 없이 실패하면 잠금이 풀린 뒤 그 입력칸으로 초점을 되돌린다', async () => {
    const user = userEvent.setup();
    const save = deferred();
    // 브라우저는 잠긴 칸의 초점을 body 로 뺀다(focus fixup). jsdom 은 빼지 않고 잠긴 칸은 blur 도 받지 않으므로,
    //   저장 요청 시점(아직 잠기기 전)에 초점을 빼 같은 상태를 만든다.
    const emulateFocusFixup = () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return save.promise;
    };
    render(<SavingHarness save={emulateFocusFixup} />);
    const name = screen.getByRole('textbox', { name: /사용자 성함/ });

    await user.click(name);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(name).toBeDisabled());
    expect(document.body).toHaveFocus();

    await act(async () => save.reject({ response: { status: 500, data: { success: false } } }));

    await waitFor(() => expect(name).toBeEnabled());
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveValue(EDIT_SEED.userNm);
  });

  it('잠금이 풀리기 전에 돌아온 서버 필드 오류도 풀린 뒤 그 칸에 초점을 준다', async () => {
    const save = deferred();
    const message = '이미 사용 중인 사용자명입니다.';
    render(<SavingHarness save={() => save.promise} unlockDelayMs={50} />);
    const name = screen.getByRole('textbox', { name: /사용자 성함/ });

    fireEvent.click(screen.getByRole('button', { name: /정보 수정/ }));
    await waitFor(() => expect(name).toBeDisabled());

    await act(async () => save.reject({ response: { data: { errors: [{ field: 'userNm', message }] } } }));

    expect(await screen.findByText(message)).toBeVisible();
    await waitFor(() => expect(name).toBeEnabled());
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveValue(EDIT_SEED.userNm);
  });
});
