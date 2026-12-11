import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangePasswordForm } from '../ChangePasswordForm';
import { PASSWORD_MAX_LENGTH } from '@/lib/validations/password-policy';

/**
 * 🔑 본인 비밀번호 변경 폼 계약.
 *
 * [2026-09-08] 서버(`PUT /api/v1/users/me/password`)와 `userService.changePassword` 는 갖춰져
 * 있었는데 호출부가 0 이었다(operation-consumer-census 축 2 실측). 2026-09-05 결정이 관리자
 * 초기화만 열면서 "로그인 화면에 비밀번호 찾기는 두지 않는다" 를 명시했는데, 조사해 보니
 * **본인이 자기 비밀번호를 바꾸는 경로도 없었다** — 정책이 아니라 누락이었다.
 *
 * 검증 축:
 *   1) 현재 비밀번호를 함께 보낸다(서버 계약이자 세션 탈취 방어).
 *   2) 확인 불일치·같은 비밀번호·길이 위반은 transport 전에 막는다.
 *   3) 실패해도 입력을 잃지 않는다 — 비밀번호를 세 칸이나 다시 치게 만들지 않는다.
 */
const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

function renderForm(onSubmit = vi.fn().mockResolvedValue(undefined)) {
  const onCancel = vi.fn();
  render(<ChangePasswordForm onSubmit={onSubmit} onCancel={onCancel} />);
  return { onSubmit, onCancel };
}

function fill(fields: { old?: string; next?: string; confirm?: string }) {
  if (fields.old !== undefined) {
    fireEvent.change(screen.getByLabelText('현재 비밀번호'), { target: { value: fields.old } });
  }
  if (fields.next !== undefined) {
    fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: fields.next } });
  }
  if (fields.confirm !== undefined) {
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), { target: { value: fields.confirm } });
  }
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경' }));

describe('ChangePasswordForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('현재 비밀번호와 새 비밀번호를 함께 보낸다', async () => {
    const { onSubmit } = renderForm();
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    submit();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith('Current1!', 'NewPassw0rd!');
  });

  it('확인 입력이 다르면 transport 전에 막는다', async () => {
    const { onSubmit } = renderForm();
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'Different1!' });
    submit();

    expect(await screen.findByText('새 비밀번호와 확인 입력이 일치하지 않습니다.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('새 비밀번호가 현재와 같으면 막는다 — 바꾸지 않은 변경을 성공으로 보이게 하지 않는다', async () => {
    const { onSubmit } = renderForm();
    fill({ old: 'Same0000!', next: 'Same0000!', confirm: 'Same0000!' });
    submit();

    expect(await screen.findByText('새 비밀번호가 현재 비밀번호와 같습니다.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('서버 공용 규칙(8~64자)을 화면이 먼저 막는다', async () => {
    const { onSubmit } = renderForm();
    fill({ old: 'Current1!', next: 'short', confirm: 'short' });
    submit();

    expect(await screen.findByText('비밀번호는 8~64자여야 합니다.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('길이만 맞고 영문·숫자·특수문자 조합이 없으면 막는다 — 종전에는 통과시켰다 (DIP S5)', async () => {
    const { onSubmit } = renderForm();
    fill({ old: 'Current1!', next: 'abcdefgh', confirm: 'abcdefgh' });
    submit();

    expect((await screen.findAllByText('비밀번호는 영문·숫자·특수문자를 각각 1자 이상 포함해야 하며 공백은 쓸 수 없습니다.')).length).toBeGreaterThan(0);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('현재 비밀번호가 비면 막는다', async () => {
    const { onSubmit } = renderForm();
    fill({ next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    submit();

    expect(await screen.findByText('현재 비밀번호를 입력해 주세요.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('서버 필드 오류는 그 자리에 붙이고 입력을 보존한다', async () => {
    const onSubmit = vi.fn().mockRejectedValue({
      response: { data: { errors: [{ field: 'oldPassword', message: '현재 비밀번호가 일치하지 않습니다.' }] } },
    });
    renderForm(onSubmit);
    fill({ old: 'Wrong1234!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    submit();

    expect(await screen.findByText('현재 비밀번호가 일치하지 않습니다.')).toBeInTheDocument();
    // 세 칸을 다시 치게 만들지 않는다.
    expect(screen.getByLabelText('현재 비밀번호')).toHaveValue('Wrong1234!');
    expect(screen.getByLabelText('새 비밀번호')).toHaveValue('NewPassw0rd!');
  });

  it('필드 오류가 아닌 실패는 안내로 드러내고 입력을 보존한다', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('서버 오류'));
    renderForm(onSubmit);
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    submit();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('서버 오류'), 'error'));
    expect(screen.getByLabelText('새 비밀번호')).toHaveValue('NewPassw0rd!');
  });

  it('제출 중에는 중복 제출을 막는다', async () => {
    let resolve: () => void = () => undefined;
    const onSubmit = vi.fn().mockReturnValue(new Promise<void>((next) => { resolve = next; }));
    renderForm(onSubmit);
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });

    submit();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const button = screen.getByRole('button', { name: '변경 중…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');

    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    resolve();
    await waitFor(() => expect(screen.getByRole('button', { name: '비밀번호 변경' })).toBeEnabled());
  });

  it('비밀번호 입력은 자동완성 힌트를 표준대로 준다', () => {
    renderForm();
    expect(screen.getByLabelText('현재 비밀번호')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('새 비밀번호')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('현재 비밀번호')).toHaveAttribute('type', 'password');
  });

  // [2026-11-07 화면 용어 원장 검토] 규칙이 8~20자에서 8~64자로 바뀐 뒤(2026-09-25) 두 칸만 20자로 남아,
  //   21자 이상 비밀번호가 두 칸에서 똑같이 잘려 일치 검사를 통과하고 앞 20자만 저장됐다. 로그인 칸은
  //   길이를 자르지 않으므로 원래 비밀번호로는 다시 로그인할 수 없었다.
  it('새 비밀번호 두 칸은 안내한 정책 최대 길이까지 받는다', () => {
    renderForm();
    expect(screen.getByLabelText('새 비밀번호')).toHaveAttribute('maxLength', String(PASSWORD_MAX_LENGTH));
    expect(screen.getByLabelText('새 비밀번호 확인')).toHaveAttribute('maxLength', String(PASSWORD_MAX_LENGTH));
    expect(within(rulesList()).getByText(`8~${PASSWORD_MAX_LENGTH}자`)).toBeInTheDocument();
  });

  // 규칙 목록에는 이름이 없다 — 새 비밀번호 칸이 설명으로 가리키는 첫 요소로 찾는다.
  const rulesList = () => document.getElementById(screen.getByLabelText('새 비밀번호').getAttribute('aria-describedby')!.split(' ')[0]!)!;
  const ruleStates = () => within(rulesList()).getAllByRole('listitem')
    .map((item) => item.querySelector(':scope > span:not([aria-hidden])')?.textContent);

  it('새 비밀번호를 치는 동안 규칙마다 충족 여부를 글자로 말한다', () => {
    renderForm();
    expect(ruleStates()).toEqual([
      '8~64자 미충족',
      '영문 포함 미충족',
      '숫자 포함 미충족',
      '특수문자 포함 미충족',
      '공백·한글 없이 영문·숫자·특수문자만 미충족',
    ]);

    fill({ next: 'abc 1' });
    expect(ruleStates()).toEqual([
      '8~64자 미충족',
      '영문 포함 충족',
      '숫자 포함 충족',
      '특수문자 포함 미충족',
      '공백·한글 없이 영문·숫자·특수문자만 미충족',
    ]);

    fill({ next: 'NewPassw0rd!' });
    expect(ruleStates().every((state) => state?.endsWith(' 충족'))).toBe(true);
  });

  // 색만으로 말하지 않는다 — 충족은 체크, 미충족은 빈 원이고 둘 다 장식이라 읽히지 않는다.
  it('충족 여부를 아이콘 모양으로도 가른다', () => {
    renderForm();
    fill({ next: 'abcdefgh' });
    const items = within(rulesList()).getAllByRole('listitem');
    expect(within(items[0]!).getByTestId('icon-check')).toHaveAttribute('aria-hidden', 'true');
    expect(within(items[2]!).getByTestId('icon-circle')).toHaveAttribute('aria-hidden', 'true');
    expect(within(items[2]!).queryByTestId('icon-check')).not.toBeInTheDocument();
  });

  it('충족 개수는 값이 있을 때만 상태로 알리고, 빈 칸에서는 비워 둔다', () => {
    renderForm();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    fill({ next: 'abc' });
    expect(screen.getByRole('status')).toHaveTextContent('비밀번호 규칙 5개 중 2개를 충족했습니다.');

    fill({ next: '' });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('새 비밀번호 칸은 규칙 목록을 설명으로 잇고, 검증 오류가 나면 둘을 함께 잇는다', async () => {
    renderForm();
    const field = screen.getByLabelText('새 비밀번호');
    const rules = rulesList();
    const rulesId = rules.id;
    expect(rules.tagName).toBe('UL');
    expect(field).toHaveAttribute('aria-describedby', rulesId);
    expect(field).toHaveAccessibleDescription(/8~64자 미충족.*영문 포함 미충족/);
    // 브라우저는 설명으로 가리킨 요소에 이름이 있으면 내용 대신 그 이름을 읽는다(jsdom 의 설명 계산은 이를 따르지 않아 속성으로 지킨다).
    expect(rules).not.toHaveAttribute('aria-label');
    expect(rules).not.toHaveAttribute('aria-labelledby');

    fill({ old: 'Current1!', next: 'short', confirm: 'short' });
    submit();
    const message = await screen.findByText('비밀번호는 8~64자여야 합니다.');
    expect(field.getAttribute('aria-describedby')?.split(' ')).toEqual([rulesId, message.id]);
  });

  it.each([
    ['현재 비밀번호', '현재 비밀번호 표시', '현재 비밀번호 숨기기'],
    ['새 비밀번호', '새 비밀번호 표시', '새 비밀번호 숨기기'],
    ['새 비밀번호 확인', '새 비밀번호 확인 표시', '새 비밀번호 확인 숨기기'],
  ])('%s 칸은 제 단추로만 드러나고 다시 가려진다', (label, show, hide) => {
    renderForm();
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    const others = ['현재 비밀번호', '새 비밀번호', '새 비밀번호 확인'].filter((name) => name !== label);

    fireEvent.click(screen.getByRole('button', { name: show }));
    expect(screen.getByLabelText(label)).toHaveAttribute('type', 'text');
    for (const other of others) expect(screen.getByLabelText(other)).toHaveAttribute('type', 'password');
    // 드러내도 값과 폼 제출은 그대로다 — 단추는 제출 단추가 아니다.
    expect(screen.getByLabelText(label)).toHaveValue(label === '현재 비밀번호' ? 'Current1!' : 'NewPassw0rd!');
    expect(screen.getByRole('button', { name: hide })).toHaveAttribute('type', 'button');

    fireEvent.click(screen.getByRole('button', { name: hide }));
    expect(screen.getByLabelText(label)).toHaveAttribute('type', 'password');
  });

  it('제출 중에는 보기 단추도 잠근다', async () => {
    let resolve: () => void = () => undefined;
    const onSubmit = vi.fn().mockReturnValue(new Promise<void>((next) => { resolve = next; }));
    renderForm(onSubmit);
    fill({ old: 'Current1!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    submit();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '새 비밀번호 표시' })).toBeDisabled();
    resolve();
    await waitFor(() => expect(screen.getByRole('button', { name: '새 비밀번호 표시' })).toBeEnabled());
  });

  // 제출 중에는 숨기기 단추가 잠긴다 — 드러낸 채 제출한 칸이 응답을 기다리는 동안과 서버가 거부한 뒤에 평문으로 남으면 안 된다.
  it('드러낸 채 제출하면 세 칸을 다시 가리고, 실패한 뒤에도 값은 남고 가려진 채다', async () => {
    let reject: (reason: unknown) => void = () => undefined;
    const onSubmit = vi.fn().mockReturnValue(new Promise<void>((_, fail) => { reject = fail; }));
    renderForm(onSubmit);
    fill({ old: 'Wrong1234!', next: 'NewPassw0rd!', confirm: 'NewPassw0rd!' });
    fireEvent.click(screen.getByRole('button', { name: '현재 비밀번호 표시' }));
    fireEvent.click(screen.getByRole('button', { name: '새 비밀번호 표시' }));
    expect(screen.getByLabelText('현재 비밀번호')).toHaveAttribute('type', 'text');

    submit();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const fields = ['현재 비밀번호', '새 비밀번호', '새 비밀번호 확인'];
    for (const label of fields) expect(screen.getByLabelText(label)).toHaveAttribute('type', 'password');

    reject({ response: { data: { errors: [{ field: 'oldPassword', message: '현재 비밀번호가 일치하지 않습니다.' }] } } });
    expect(await screen.findByText('현재 비밀번호가 일치하지 않습니다.')).toBeInTheDocument();
    for (const label of fields) expect(screen.getByLabelText(label)).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('현재 비밀번호')).toHaveValue('Wrong1234!');
    expect(screen.getByLabelText('새 비밀번호')).toHaveValue('NewPassw0rd!');
    expect(screen.getByRole('button', { name: '현재 비밀번호 표시' })).toBeEnabled();
  });
});
