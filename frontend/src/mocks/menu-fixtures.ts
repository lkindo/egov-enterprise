import { contractJson } from '@/test-utils/contract-response';
import { getHeadMenuOperation, getMyBookmarksOperation, getMyBookmarkStatusOperation } from '@/types/generated-operations/menu';

// 공용 레이아웃의 배경 메뉴 조회에는 빈 목록을 돌려준다.
export const headMenu = () => contractJson(getHeadMenuOperation, { list: [] });
export const bookmarks = () => contractJson(getMyBookmarksOperation, []);
export const bookmarkStatus = () => contractJson(getMyBookmarkStatusOperation, { bookmarks: [], unavailableCount: 0 });
