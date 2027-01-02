import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  askHelpChat: vi.fn(),
  canOpenPage: vi.fn(),
  user: { id: 'USR_1', name: '사용자', authorizationVersion: 'v1' } as { id: string; name: string; authorizationVersion?: string },
  pathname: '/help',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock('@/lib/auth/page-access', () => ({
  canOpenPage: (...args: unknown[]) => mocks.canOpenPage(...args),
}));

vi.mock('@/services/business/user/help/HelpUserService', () => ({
  helpUserService: {
    askHelpChat: (...args: unknown[]) => mocks.askHelpChat(...args),
  },
}));

import { HelpChatPanel as Panel } from '../HelpChatPanel';

/** 결재 허브의 집중 모드가 단축키를 멈출지 정하는 판정과 같은 식이다. */
const hasOpenDialog = () => document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null;

const HelpChatPanel = (props: Partial<Parameters<typeof Panel>[0]>) => (
  <Panel isOpen side="right" onSideChange={vi.fn()} onClose={vi.fn()} {...props} />
);

describe('HelpChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = { id: 'USR_1', name: '사용자', authorizationVersion: 'v1' };
    mocks.pathname = '/help';
    mocks.canOpenPage.mockImplementation((_user: unknown, route: string) => route === '/my-info');
  });

  it('빈 질문은 검증 오류를 표시하고 API를 호출하지 않는다', async () => {
    const user = userEvent.setup();
    render(<HelpChatPanel onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '질문 전송' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('질문: 질문을 입력해 주세요.');
    expect(alert.textContent).not.toContain('question:');
    expect(mocks.askHelpChat).not.toHaveBeenCalled();
  });

  it('추천 질문 클릭 시 답변과 권한 게이트된 출처 링크를 렌더링한다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM',
      answer: '내 정보에서 비밀번호를 변경합니다.',
      citations: [
        { sourceType: 'MANUAL', title: '비밀번호 변경', section: '내 정보', route: '/my-info', excerpt: '발췌' },
        { sourceType: 'MANUAL', title: '관리자 정책', section: '운영', route: '/admin/system/login-policy', excerpt: '발췌' },
      ],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '비밀번호 변경 방법' }));

    expect(await screen.findByText('내 정보에서 비밀번호를 변경합니다.')).toBeInTheDocument();
    expect(mocks.askHelpChat).toHaveBeenCalledWith(
      {
        question: '비밀번호 변경 방법',
        currentRoute: '/help',
        history: undefined,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(screen.getByRole('link', { name: '비밀번호 변경' })).toHaveAttribute('href', '/my-info');
    expect(screen.queryByRole('link', { name: '관리자 정책' })).toBeNull();
    expect(screen.getByText('관리자 정책')).toBeInTheDocument();
  });

  it('매뉴얼 제목은 근거로 쓴 절을 새 창으로 열고, 관련 화면은 열 수 있을 때만 따로 연다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM',
      answer: '답변',
      citations: [
        { sourceType: 'MANUAL', title: '비밀번호 변경', section: '5. 변경', route: '/my-info', documentPath: '/help/manuals/core-user-login#section-5', excerpt: '발췌' },
        { sourceType: 'MANUAL', title: '로그인 정책', section: '1. 개요', route: '/admin/system/login-policy', documentPath: '/help/manuals/core-admin-policy#section-1', excerpt: '발췌' },
        { sourceType: 'FAQ', title: '바깥 주소', section: '', documentPath: '//evil.example.com', excerpt: '발췌' },
      ],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '비밀번호 변경 방법' }));

    const manual = await screen.findByRole('link', { name: '비밀번호 변경 (새 창)' });
    expect(manual).toHaveAttribute('href', '/help/manuals/core-user-login#section-5');
    expect(manual).toHaveAttribute('target', '_blank');
    const related = screen.getByRole('link', { name: '화면 열기 (비밀번호 변경)' });
    expect(related).toHaveAttribute('href', '/my-info');
    expect(related).not.toHaveAttribute('target');
    expect(screen.getByRole('link', { name: '로그인 정책 (새 창)' })).toHaveAttribute('href', '/help/manuals/core-admin-policy#section-1');
    expect(screen.queryByRole('link', { name: '화면 열기 (로그인 정책)' })).toBeNull();
    expect(screen.queryByRole('link', { name: /바깥 주소/ })).toBeNull();
  });

  it('답변의 제목·굵게·목록 기호를 글자로 보이지 않고 서식으로 그리며, 질문은 적은 그대로 둔다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM',
      answer: '### 순서\n\n1. **내 정보**를 엽니다.\n2. `새 비밀번호`를 적습니다.\n\n- 1~4자, 5~6자는 **안 됩니다**.\n\n첫째 줄\n둘째 줄',
      citations: [],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel />);
    await user.type(screen.getByLabelText('매뉴얼 질문'), '**굵게** # 질문');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));

    expect((await screen.findByText('내 정보')).tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '내 정보를 엽니다.', '새 비밀번호를 적습니다.', '1~4자, 5~6자는 안 됩니다.',
    ]);
    const answer = screen.getByText('순서').parentElement;
    expect(answer?.textContent).not.toMatch(/[#*`]/);
    expect(answer).toHaveClass('whitespace-pre-line');
    expect(answer?.textContent).toContain('첫째 줄\n둘째 줄');
    expect(screen.getByText('**굵게** # 질문')).toBeInTheDocument();
  });

  it('괄호나 따옴표로 끝난 굵은 글씨에 조사가 바로 붙어도 별표를 보이지 않는다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM',
      answer: '1. **1단계(내용 작성)**에서 제목을 적습니다.\n2. 창에서**"저장"**을 누르고 **목록**으로 갑니다.\n\n`**별표**`는 그대로, 2 ** 3 과 12**-**34 도 그대로입니다.',
      citations: [],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel />);
    await user.click(screen.getByRole('button', { name: '비밀번호 변경 방법' }));

    expect((await screen.findByText('1단계(내용 작성)')).tagName).toBe('STRONG');
    expect(screen.getByText('"저장"').tagName).toBe('STRONG');
    expect(screen.getByText('목록').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '1단계(내용 작성)에서 제목을 적습니다.', '창에서"저장"을 누르고 목록으로 갑니다.',
    ]);
    expect(screen.getByText('**별표**').tagName).toBe('CODE');
    expect(screen.getByText('**별표**').parentElement?.textContent).toBe('**별표**는 그대로, 2 ** 3 과 12**-**34 도 그대로입니다.');
  });

  it('답변에 든 링크·사진·태그는 글자로만 보이고 이동은 근거 문서에 맡긴다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM',
      answer: '[로그인 정책](/admin/system/login-policy)을 봅니다.\n\n![설정 화면](https://evil.example.com/a.png) 아래를 누릅니다.\n\n<img src=x onerror=alert(1)>',
      citations: [],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel />);
    await user.click(screen.getByRole('button', { name: '비밀번호 변경 방법' }));

    expect(await screen.findByText('로그인 정책을 봅니다.')).toBeInTheDocument();
    expect(screen.getByText('설정 화면 아래를 누릅니다.')).toBeInTheDocument();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('AI 답이 잘렸으면 일부만 안내한다고 보인다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'LLM', answer: '내 정보를 엽니다.', provider: 'example/model', notice: '답이 길어 일부만 안내합니다.', citations: [],
    });
    const user = userEvent.setup();
    render(<HelpChatPanel />);
    await user.click(screen.getByRole('button', { name: '비밀번호 변경 방법' }));

    expect(await screen.findByText('답이 길어 일부만 안내합니다.')).toBeInTheDocument();
    expect(screen.getByText('응답 모델: example/model')).toBeInTheDocument();
  });

  it('RETRIEVAL_ONLY/OUT_OF_SCOPE 안내 배지를 보이고 전송 실패 시 입력값을 보존한다', async () => {
    mocks.askHelpChat
      .mockResolvedValueOnce({
        mode: 'RETRIEVAL_ONLY',
        answer: '발췌 결과입니다.',
        notice: 'AI 모델이 설정되지 않아 관련 매뉴얼·정책 발췌 결과를 안내합니다.',
        citations: [],
      })
      .mockRejectedValueOnce(new Error('서버 오류'));

    const user = userEvent.setup();
    render(<HelpChatPanel onClose={vi.fn()} />);

    const input = screen.getByLabelText('매뉴얼 질문');
    await user.type(input, '도움말 센터');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    const notice = await screen.findByText('AI 모델이 설정되지 않아 관련 매뉴얼·정책 발췌 결과를 안내합니다.');
    expect(notice).toHaveClass('whitespace-normal', 'shrink');
    expect(notice).not.toHaveClass('whitespace-nowrap');

    await user.type(input, '두 번째 질문');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(input).toHaveValue('두 번째 질문');
  });

  it('Escape 키로 닫히고 사용자 전환 시 대화 이력을 초기화한다', async () => {
    mocks.askHelpChat.mockResolvedValue({
      mode: 'OUT_OF_SCOPE',
      answer: '관련 내용을 찾지 못했습니다.',
      notice: '검색 결과 없음',
      citations: [],
    });
    const onClose = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<HelpChatPanel onClose={onClose} />);

    await user.type(screen.getByLabelText('매뉴얼 질문'), '질문하나');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    expect(await screen.findByText('관련 내용을 찾지 못했습니다.')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);

    mocks.user = { id: 'USR_2', name: '다른 사용자' };
    rerender(<HelpChatPanel onClose={onClose} />);
    await waitFor(() => expect(screen.queryByText('관련 내용을 찾지 못했습니다.')).toBeNull());
  });

  it('계정 전환 중 도착한 이전 사용자의 지연 응답을 폐기한다', async () => {
    let resolveStale!: (value: unknown) => void;
    let capturedSignal: AbortSignal | undefined;
    mocks.askHelpChat.mockImplementation((_body: unknown, config?: { signal?: AbortSignal }) => {
      capturedSignal = config?.signal;
      return new Promise((resolve) => {
        resolveStale = resolve;
      });
    });
    const user = userEvent.setup();
    const { rerender } = render(<HelpChatPanel onClose={vi.fn()} />);

    await user.type(screen.getByLabelText('매뉴얼 질문'), '계정 전환 전 질문');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    expect(await screen.findByText('답변을 찾고 있습니다…')).toBeInTheDocument();

    mocks.user = { id: 'USR_2', name: '다른 사용자' };
    rerender(<HelpChatPanel onClose={vi.fn()} />);
    expect(capturedSignal?.aborted).toBe(true);

    resolveStale({ mode: 'LLM', answer: '이전 계정의 민감 응답', citations: [] });
    await waitFor(() => expect(screen.queryByText('답변을 찾고 있습니다…')).toBeNull());
    expect(screen.queryByText('이전 계정의 민감 응답')).toBeNull();
  });

  it('같은 사용자의 권한 버전이 바뀌면 진행 중 요청을 중단하고 대화 이력을 비운다', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveStale!: (value: unknown) => void;
    mocks.askHelpChat.mockImplementation((_body: unknown, config?: { signal?: AbortSignal }) => {
      capturedSignal = config?.signal;
      return new Promise((resolve) => {
        resolveStale = resolve;
      });
    });
    const user = userEvent.setup();
    const { rerender } = render(<HelpChatPanel onClose={vi.fn()} />);

    await user.type(screen.getByLabelText('매뉴얼 질문'), '권한 변경 전 질문');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    expect(await screen.findByText('답변을 찾고 있습니다…')).toBeInTheDocument();

    mocks.user = { id: 'USR_1', name: '사용자', authorizationVersion: 'v2' };
    rerender(<HelpChatPanel onClose={vi.fn()} />);
    expect(capturedSignal?.aborted).toBe(true);

    resolveStale({ mode: 'LLM', answer: '이전 권한의 응답', citations: [] });
    await waitFor(() => expect(screen.queryByText('권한 변경 전 질문')).toBeNull());
    expect(screen.queryByText('이전 권한의 응답')).toBeNull();
  });

  it('숨어 있는 동안 받은 답변을 다시 열었을 때 보이고 입력창에 초점을 준다', async () => {
    let resolveReply!: (value: unknown) => void;
    let signal: AbortSignal | undefined;
    mocks.askHelpChat.mockImplementation((_body: unknown, config?: { signal?: AbortSignal }) => {
      signal = config?.signal;
      return new Promise((resolve) => { resolveReply = resolve; });
    });
    const user = userEvent.setup();
    const screenWith = (isOpen: boolean) => <><input aria-label="업무 입력" /><HelpChatPanel isOpen={isOpen} /></>;
    const { rerender } = render(screenWith(true));
    await user.type(screen.getByLabelText('매뉴얼 질문'), '기다리는 질문');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));

    await user.click(screen.getByLabelText('업무 입력'));
    rerender(screenWith(false));
    expect(hasOpenDialog()).toBe(false);
    expect(signal?.aborted).toBe(false);
    resolveReply({ mode: 'LLM', answer: '숨은 동안 온 답변', citations: [] });
    expect(await screen.findByText('숨은 동안 온 답변')).toBeInTheDocument();
    expect(screen.getByLabelText('업무 입력')).toHaveFocus();

    rerender(screenWith(true));
    expect(hasOpenDialog()).toBe(true);
    expect(screen.getByLabelText('매뉴얼 질문')).toHaveFocus();
    expect(screen.getByText('기다리는 질문')).toBeInTheDocument();
  });

  it.each([
    ['right', '왼쪽으로 옮기기', 'left'],
    ['left', '오른쪽으로 옮기기', 'right'],
  ] as const)('%s 에 있으면 %s 단추로 반대쪽을 고른다', async (side, name, next) => {
    const onSideChange = vi.fn();
    const user = userEvent.setup();
    render(<HelpChatPanel side={side} onSideChange={onSideChange} />);

    await user.click(screen.getByRole('button', { name }));

    expect(onSideChange).toHaveBeenCalledExactlyOnceWith(next);
  });

  it('응답 대기 중 입력창은 disabled 대신 readOnly+aria-busy 상태를 유지해 Escape 닫기가 동작한다', async () => {
    mocks.askHelpChat.mockImplementation(() => new Promise(() => {}));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<HelpChatPanel onClose={onClose} />);

    const input = screen.getByLabelText('매뉴얼 질문');
    await user.type(input, '대기 중 포커스 확인');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));

    expect(await screen.findByText('답변을 찾고 있습니다…')).toBeInTheDocument();
    expect(input).not.toBeDisabled();
    expect(input).toHaveAttribute('readonly');
    expect(input).toHaveAttribute('aria-busy', 'true');
    expect(input).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('응답 대기 중 다른 입력창으로 이동한 포커스를 응답 도착 후 탈취하지 않는다', async () => {
    let resolveReply!: (value: unknown) => void;
    mocks.askHelpChat.mockImplementation(() => new Promise((resolve) => {
      resolveReply = resolve;
    }));
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="외부 업무 입력" />
        <HelpChatPanel onClose={vi.fn()} />
      </>,
    );

    await user.type(screen.getByLabelText('매뉴얼 질문'), '지연 응답 테스트');
    await user.click(screen.getByRole('button', { name: '질문 전송' }));
    expect(await screen.findByText('답변을 찾고 있습니다…')).toBeInTheDocument();

    const externalInput = screen.getByLabelText('외부 업무 입력');
    await user.click(externalInput);
    expect(externalInput).toHaveFocus();

    resolveReply({ mode: 'LLM', answer: '완료된 답변입니다.', citations: [] });
    expect(await screen.findByText('완료된 답변입니다.')).toBeInTheDocument();
    expect(externalInput).toHaveFocus();
  });
});
