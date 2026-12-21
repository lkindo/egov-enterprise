import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadCurrentPage, reopenForAnotherAccount } from '../page-reload';

/**
 * 다른 계정으로 지금 자리를 다시 열 때는 자리를 가리키는 구조 키만 넘긴다. 검색어 같은 자유 입력은 이전 계정이 친 것이라
 * 새 계정의 첫 요청에 실리면 안 된다. 같은 사람이 권한을 잃어 다시 받을 때는 주소를 그대로 둔다(라우트 게이트가 다시 판정한다).
 */
describe('page-reload', () => {
  const originalLocation = window.location;
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  function stubLocation(pathname: string, search: string) {
    const replace = vi.fn();
    const reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, pathname, search, replace, reload },
    });
    return { replace, reload };
  }

  it('다른 계정으로 다시 열 때 이전 계정의 검색어를 버리고 게시판·글·탭·쪽만 남긴다', () => {
    const { replace, reload } = stubLocation(
      '/admin/community/boards/select-board-list',
      '?bbsId=BBSMSTR_000000000001&searchWrd=%ED%99%8D%EA%B8%B8%EB%8F%99&searchCnd=1&page=3&tab=all',
    );
    reopenForAnotherAccount(() => {});
    expect(replace).toHaveBeenCalledWith('/admin/community/boards/select-board-list?bbsId=BBSMSTR_000000000001&tab=all&page=3');
    expect(reload).not.toHaveBeenCalled();
  });

  it('다른 계정으로 옮기기 전에 앱 화면을 내린다 — 화면이 등록한 나가기 확인이 옮기기를 붙잡지 못한다', () => {
    const { replace } = stubLocation('/admin/security/authority', '');
    const order: string[] = [];
    replace.mockImplementation(() => { order.push('replace'); });
    reopenForAnotherAccount(() => { order.push('takeDownApp'); });
    expect(order).toEqual(['takeDownApp', 'replace']);
  });

  it('같은 사람이 다시 받을 때는 주소를 바꾸지 않는다', () => {
    const { replace, reload } = stubLocation('/admin/security/authority', '?tab=users&searchWrd=x');
    reloadCurrentPage();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });
});
