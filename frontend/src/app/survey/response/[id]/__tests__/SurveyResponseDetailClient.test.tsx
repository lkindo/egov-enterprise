import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import SurveyResponseDetailClient from '../SurveyResponseDetailClient';

const mocks = vi.hoisted(() => ({ getDetail: vi.fn(), returnToList: vi.fn() }));

vi.mock('@/lib/api/survey', () => ({ getQustnrRespondInfoDetail: (...args: unknown[]) => mocks.getDetail(...args) }));
vi.mock('@/lib/navigation/use-return-to-list', () => ({ useReturnToList: () => mocks.returnToList }));

const DETAIL = {
  srvyRspnsSn: 31,
  srvySn: 202,
  srvyQstnSn: 1,
  srvyTmpltSn: 1,
  srvyArtclSn: 1,
  rspdntAnsCn: '만족합니다',
  rspnsNm: '홍길동',
  etcAnsCn: '',
  frstRgtrId: 'hong',
  crtDt: '2026-12-01T09:30:15',
};

// 화면이 실제로 쓰는 조회 기본값(재시도 규칙)으로 그린다.
function renderDetail() {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <SurveyResponseDetailClient srvyRspnsSn={31} />
    </QueryClientProvider>,
  );
}

describe('설문 응답 상세', () => {
  beforeEach(() => {
    mocks.getDetail.mockReset();
    mocks.returnToList.mockReset();
  });

  it('응답 일시를 서버 원문(ISO)이 아니라 표준 표기로 보인다', async () => {
    mocks.getDetail.mockResolvedValue(DETAIL);
    renderDetail();

    expect(await screen.findByText('2026-12-01 09:30:15')).toBeInTheDocument();
    expect(screen.queryByText('2026-12-01T09:30:15')).toBeNull();
  });

  // '기타' 답은 응답 내용 칸이 비어 있다. 비었다고 알리면 기타 답이 있는데도 답이 없는 응답처럼 보인다.
  it("'기타' 답은 답변 내용에 고른 항목을 보이고, 항목을 확인하지 못하면 답이 없다고 하지 않는다", async () => {
    mocks.getDetail.mockResolvedValue({ ...DETAIL, rspdntAnsCn: '', artclCn: '기타 비용', etcAnsCn: '가격이 비쌉니다' });
    const first = renderDetail();

    expect(await screen.findByText('기타 비용')).toBeInTheDocument();
    expect(screen.getByText('가격이 비쌉니다')).toBeInTheDocument();
    expect(screen.queryByText('응답 내용이 등록되지 않았습니다.')).toBeNull();
    first.unmount();

    mocks.getDetail.mockResolvedValue({ ...DETAIL, rspdntAnsCn: '', artclCn: '', etcAnsCn: '가격이 비쌉니다' });
    const second = renderDetail();

    expect(await screen.findByText('선택 항목을 확인할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('응답 내용이 등록되지 않았습니다.')).toBeNull();
    second.unmount();

    // 항목 이름이 공백뿐이면 빈칸으로 두지 않는다 — 목록과 같은 판정이다.
    mocks.getDetail.mockResolvedValue({ ...DETAIL, rspdntAnsCn: '', artclCn: '   ', etcAnsCn: '가격이 비쌉니다' });
    renderDetail();

    expect(await screen.findByText('선택 항목을 확인할 수 없습니다.')).toBeInTheDocument();
  });

  it('없는 응답(404)은 다시 보내지 않고 바로 알리며, 다시 시도는 그 조회를 다시 부른다', async () => {
    mocks.getDetail.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }));
    mocks.getDetail.mockResolvedValue(DETAIL);
    const user = userEvent.setup();
    renderDetail();

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(mocks.getDetail).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();

    await user.click(retry);

    expect(await screen.findByText('홍길동')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(mocks.getDetail).toHaveBeenCalledTimes(2);
  });
});
