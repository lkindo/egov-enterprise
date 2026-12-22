import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VisualAuditTimeline, type AuditLog } from '../visual-audit-timeline';

/**
 * 최근 감사 이력은 저장된 판정만 그린다.
 *
 * 관리자 홈은 서비스·메서드 이름의 키워드로 동작과 중요도를 추측해 넘겼고, 타임라인은 그 값을
 * 영문 대문자 등급(HIGH·MEDIUM·LOW)으로, 맞지 않는 기록을 '수정'으로 그렸다. 추측이 운영 판정처럼
 * 보이면 안 되므로(term-operational-status) 값이 없으면 그리지 않는다.
 */
describe('VisualAuditTimeline 라벨', () => {
  const withoutJudgement: AuditLog = {
    id: 'log-1',
    entityName: 'UserService.updateUser',
    performedBy: '시스템',
    timestamp: '2026-09-15',
    ipAddress: '-',
    changes: [{ field: '이름', before: '가', after: '나' }],
  };

  it('동작·중요도가 없으면 추측한 동사나 등급을 그리지 않는다', () => {
    const { container } = render(<VisualAuditTimeline logs={[withoutJudgement]} />);

    expect(screen.getByText('UserService.updateUser')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/HIGH|MEDIUM|LOW|중요도/);
    expect(screen.queryByText('수정')).toBeNull();
    // 첫 기록은 펼쳐져 있다 — 변경 목록 머리글은 없는 엔진을 말하지 않는다.
    expect(screen.getByText('변경 내용')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/AI 기반|감지 엔진/);
  });

  it('저장된 동작과 중요도는 한국어로 그린다', () => {
    render(<VisualAuditTimeline logs={[{ ...withoutJudgement, id: 'log-2', action: 'DELETE', severity: 'high' }]} />);

    expect(screen.getByText('삭제')).toBeInTheDocument();
    expect(screen.getByText('중요도 높음')).toBeInTheDocument();
  });
});

describe('VisualAuditTimeline 펼침', () => {
  const failedRequest = (id: string, entityName: string): AuditLog => ({
    id, entityName, performedBy: '시스템', timestamp: '2026-09-15', ipAddress: '-',
  });

  it('펼칠 변경 내용이 없는 기록은 단추·펼침 상태 없이 정적 항목으로 그린다', () => {
    render(<VisualAuditTimeline logs={[failedRequest('log-1', 'StatisticsService.getSummary'), failedRequest('log-2', 'BoardService.getBoardPosts')]} />);

    expect(screen.getByText('StatisticsService.getSummary')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('[aria-expanded]')).toBeNull();
    expect(screen.queryByText('변경 내용')).toBeNull();
  });

  it('처음에는 변경 내용이 있는 첫 기록을 펼친다', () => {
    const withChanges: AuditLog = { ...failedRequest('log-2', 'UserService.updateUser'), changes: [{ field: '이름', before: '가', after: '나' }] };
    render(<VisualAuditTimeline logs={[failedRequest('log-1', 'StatisticsService.getSummary'), withChanges]} />);

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('변경 내용')).toBeInTheDocument();
  });

  it('처음 펼칠 기록은 마운트 때 한 번만 찾는다 — 검색어를 입력해 다시 그려도 기록을 다시 훑지 않는다', () => {
    const withChanges: AuditLog = { ...failedRequest('log-2', 'UserService.updateUser'), changes: [{ field: '이름', before: '가', after: '나' }] };
    const logs = [failedRequest('log-1', 'StatisticsService.getSummary'), withChanges];
    const find = vi.spyOn(logs, 'find');
    render(<VisualAuditTimeline logs={logs} />);

    fireEvent.change(screen.getByRole('textbox', { name: '시스템 로그 검색' }), { target: { value: 'User' } });

    expect(screen.queryByText('StatisticsService.getSummary')).toBeNull();
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('Space 로 펼침을 바꾸고 기본 동작(스크롤)은 막는다', () => {
    const withChanges: AuditLog = { ...failedRequest('log-1', 'UserService.updateUser'), changes: [{ field: '이름', before: '가', after: '나' }] };
    render(<VisualAuditTimeline logs={[withChanges]} />);
    const card = screen.getByRole('button');

    // fireEvent 는 preventDefault 가 불리면 false 를 돌려준다.
    expect(fireEvent.keyDown(card, { key: ' ' })).toBe(false);
    expect(card).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('변경 내용')).toBeNull();
    expect(fireEvent.keyDown(card, { key: 'Enter' })).toBe(false);
    expect(card).toHaveAttribute('aria-expanded', 'true');
  });

  it('좁은 화면에서 긴 서비스·메서드 이름은 카드 밖으로 잘리지 않고 줄을 바꾼다', () => {
    render(<VisualAuditTimeline logs={[failedRequest('log-1', 'StatisticsService.getSummary')]} />);

    const name = screen.getByText('StatisticsService.getSummary');
    expect(name).toHaveClass('break-all');
    // 이름을 담은 flex 자식이 내용 폭 아래로 줄어들 수 있어야 줄바꿈이 일어난다.
    expect(name.parentElement).toHaveClass('min-w-0');
    expect(name.parentElement?.parentElement).toHaveClass('min-w-0');
  });

  it('제목과 건수는 둘레 상자가 말한다 — 타임라인은 제목 머리글·건수 바닥글 없이 검색 칸 이름에만 제목을 쓴다', () => {
    render(<VisualAuditTimeline title="실패 요청 기록" logs={[failedRequest('log-1', 'StatisticsService.getSummary'), failedRequest('log-2', 'BoardService.getBoardPosts')]} />);

    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByText(/최근 \d+건/)).toBeNull();
    expect(screen.getByRole('textbox', { name: '실패 요청 기록 검색' })).toBeInTheDocument();
  });

  it('펼침 제어는 네이티브 button 이고 변경 내용 패널은 버튼 밖에 있어 클릭해도 접히지 않으며 비연결 label을 쓰지 않는다', () => {
    const withChanges: AuditLog = { ...failedRequest('log-1', 'UserService.updateUser'), changes: [{ field: '이름', before: '가', after: '나' }] };
    const { container } = render(<VisualAuditTimeline logs={[withChanges]} />);

    const toggle = screen.getByRole('button');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle).toHaveAttribute('type', 'button');
    const detailId = toggle.getAttribute('aria-controls');
    expect(detailId).toBeTruthy();
    const detail = container.querySelector(`#${detailId}`);
    expect(detail).not.toBeNull();
    expect(toggle.contains(detail)).toBe(false);
    expect(container.querySelector('label')).toBeNull();

    fireEvent.click(screen.getByText('변경 내용'));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });
});
