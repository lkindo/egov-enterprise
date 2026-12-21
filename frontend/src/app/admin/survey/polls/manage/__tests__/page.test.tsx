import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SurveyPollsManagePage from '../page';

const { getServerUser } = vi.hoisted(() => ({ getServerUser: vi.fn() }));
vi.mock('@/lib/auth/server-user', () => ({ getServerUser }));

describe('여론조사 관리 안내', () => {
  it.each([
    [[], false],
    [['SURVEY_READ_ALL'], true],
    [['SURVEY_RSP_READ'], true],
  ] as const)('설문 권한 %j에 맞는 관리 화면을 안내한다', async (extra, visible) => {
    getServerUser.mockResolvedValue({
      permissions: ['POLL_READ', 'POLL_READ_ALL', ...extra],
      authorizationVersion: 'v1',
    });
    render(await SurveyPollsManagePage());
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('지원하지 않습니다');
    expect(screen.getByRole('link', { name: '온라인 투표 관리' })).toHaveAttribute('href', '/admin/survey/polls');
    const survey = screen.queryByRole('link', { name: '설문 관리' });
    if (visible) expect(survey).toHaveAttribute('href', '/admin/survey/hub');
    else expect(survey).toBeNull();
  });
});
