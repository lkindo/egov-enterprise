import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

/**
 * 정책 열람 화면의 제목.
 *
 * [2026-11-08] 정책 PK 는 대문자(`PRIVACY`·`COPYRIGHT`)인데 대체 제목 표는 소문자 키라, 그 PK 로 열고 조회에 실패하면
 * (권한 벽·미등록·오류) 늘 일반 제목 '약관 및 정책' 이 나왔다. 지금은 이 화면으로 가는 링크가 없다(바닥글 링크는 걷었다).
 * 대소문자를 가리지 않고 찾는다. 받은 정책 제목이 있으면 그것이 먼저다.
 */
const mocks = vi.hoisted(() => ({ getPublicPolicy: vi.fn(), getPublicPolicyRevisions: vi.fn() }));

vi.mock('@/services/business/user/help/HelpUserService', () => ({
  helpUserService: { getPublicPolicy: mocks.getPublicPolicy, getPublicPolicyRevisions: mocks.getPublicPolicyRevisions },
}));

const { default: PolicyViewPage } = await import('../[type]/page');

async function renderPolicy(type: string) {
  const element = await PolicyViewPage({ params: Promise.resolve({ type }) });
  render(element as ReactElement);
}

const forbidden = () => Object.assign(new Error('forbidden'), { response: { status: 403 } });

beforeEach(() => {
  mocks.getPublicPolicyRevisions.mockReset().mockResolvedValue([]);
});

describe('정책 열람 — 제목', () => {
  it.each([
    ['PRIVACY', '개인정보 처리 방침'],
    ['COPYRIGHT', '저작권 정책'],
    ['privacy', '개인정보 처리 방침'],
  ])('정책 PK(%s)로 열면 권한 벽에서도 그 정책 이름을 제목으로 보인다', async (type, title) => {
    mocks.getPublicPolicy.mockRejectedValueOnce(forbidden());
    await renderPolicy(type);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title);
  });

  it('모르는 정책 유형은 일반 제목을 보인다', async () => {
    mocks.getPublicPolicy.mockRejectedValueOnce(forbidden());
    await renderPolicy('UNKNOWN');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('약관 및 정책');
  });

  it('받은 정책 제목이 있으면 그것을 보인다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce({ plcyTypeCd: 'PRIVACY', plcyTtl: '개인정보 처리방침(2026 개정)', plcyCn: '<p>본문</p>' });
    await renderPolicy('PRIVACY');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('개인정보 처리방침(2026 개정)');
  });

  it('공개 정책 본문에서 style·position:fixed·form·script 를 제거한다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce({
      plcyTypeCd: 'PRIVACY',
      plcyTtl: '개인정보 처리방침',
      plcyCn: '<p>안전한 약관</p><style>body{display:none}</style><a href="https://example.com" style="position:fixed;inset:0;z-index:9999">링크</a><form><input name="pw"></form><script>alert(1)</script>',
    });
    await renderPolicy('PRIVACY');
    expect(screen.getByText('안전한 약관')).toBeInTheDocument();
    expect(document.querySelector('style')).toBeNull();
    expect(document.querySelector('form')).toBeNull();
    expect(document.querySelector('input[name="pw"]')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByRole('link', { name: '링크' })).not.toHaveAttribute('style');
  });
});

describe('정책 열람 — 이전 방침', () => {
  const current = { plcyTypeCd: 'PRIVACY', plcyTtl: '개인정보 처리방침', plcyCn: '<p>지금 본문</p>' };

  it('이전 판을 게시 기간과 함께 보이고 본문을 살균한다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce(current);
    mocks.getPublicPolicyRevisions.mockResolvedValueOnce([
      { plcyRvsnSn: 2, plcyTtl: '개인정보 처리방침(2판)', plcyCn: '<p>2판 본문</p><script>alert(1)</script>',
        rvsnDt: '2026-03-02T09:00:00', replacedDt: '2026-06-30T18:10:00' },
      { plcyRvsnSn: 1, plcyTtl: '개인정보 처리방침(1판)', plcyCn: '<p>1판 본문</p>',
        rvsnDt: '2026-01-05T10:00:00', replacedDt: '2026-03-02T09:00:00' },
    ]);
    await renderPolicy('PRIVACY');
    expect(mocks.getPublicPolicyRevisions).toHaveBeenCalledWith('PRIVACY');
    expect(screen.getByRole('heading', { level: 2, name: '이전 방침' })).toBeInTheDocument();
    expect(screen.getByText('2026-03-02 ~ 2026-06-30 게시 · 개인정보 처리방침(2판)')).toBeInTheDocument();
    expect(screen.getByText('2026-01-05 ~ 2026-03-02 게시 · 개인정보 처리방침(1판)')).toBeInTheDocument();
    expect(screen.getByText('2판 본문')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });

  it('게시 시작을 모르는 옮겨 온 첫 판은 날짜를 꾸미지 않고 끝난 날만 말한다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce(current);
    mocks.getPublicPolicyRevisions.mockResolvedValueOnce([
      { plcyRvsnSn: 1, plcyTtl: '개인정보 처리방침(옮겨 온 판)', plcyCn: '<p>옛 본문</p>', rvsnDt: null, replacedDt: '2026-03-02T09:00:00' },
    ]);
    await renderPolicy('PRIVACY');
    expect(screen.getByText('2026-03-02까지 게시 · 개인정보 처리방침(옮겨 온 판)')).toBeInTheDocument();
  });

  it('이전 판이 없으면 영역을 그리지 않는다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce(current);
    mocks.getPublicPolicyRevisions.mockResolvedValueOnce([]);
    await renderPolicy('PRIVACY');
    expect(screen.queryByRole('heading', { level: 2, name: '이전 방침' })).toBeNull();
    expect(screen.queryByText('이전 방침을 불러오지 못했습니다.')).toBeNull();
  });

  it('이전 판을 읽지 못하면 없다고 하지 않고 못 읽었다고 말한다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce(current);
    mocks.getPublicPolicyRevisions.mockRejectedValueOnce(forbidden());
    await renderPolicy('PRIVACY');
    expect(screen.getByRole('status')).toHaveTextContent('이전 방침을 불러오지 못했습니다.');
    expect(screen.getByText('지금 본문')).toBeInTheDocument();
  });

  it('목록이 아닌 응답은 이전 판이 없다고 하지 않고 못 읽었다고 말한다', async () => {
    mocks.getPublicPolicy.mockResolvedValueOnce(current);
    mocks.getPublicPolicyRevisions.mockResolvedValueOnce(null);
    await renderPolicy('PRIVACY');
    expect(screen.getByRole('status')).toHaveTextContent('이전 방침을 불러오지 못했습니다.');
  });

  it('지금 정책을 읽지 못하면 이전 판을 묻지 않는다', async () => {
    mocks.getPublicPolicy.mockRejectedValueOnce(forbidden());
    await renderPolicy('PRIVACY');
    expect(mocks.getPublicPolicyRevisions).not.toHaveBeenCalled();
  });
});
