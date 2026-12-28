// @vitest-environment node
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Header } from '../header';

vi.mock('next-themes', () => ({ useTheme: () => ({ setTheme: vi.fn(), resolvedTheme: 'light' }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user1', name: '사용자1', groups: [], permissions: [], authorizationVersion: 'v1' }, logout: vi.fn() }) }));
vi.mock('@/contexts/LayoutContext', () => ({ useLayout: () => ({ isSidebarOpen: false, toggleSidebar: vi.fn(), activeMenuNo: 1, setActiveMenuNo: vi.fn() }) }));
vi.mock('@/lib/hooks/use-notifications', () => ({ useNotifications: () => ({ notifications: [], unreadCount: 0, error: null, markAsRead: vi.fn(), markAllAsRead: vi.fn(), refresh: vi.fn() }) }));

/** 로그인한 사람이 새로고침하면 서버가 이 머리글을 그린다. 서버에는 document 가 없다. */
it('로그인한 사람의 머리글을 서버에서도 그린다', () => {
  expect(typeof document).toBe('undefined');
  expect(renderToString(<QueryClientProvider client={new QueryClient()}><Header initialMenus={[]} /></QueryClientProvider>)).toContain('<header');
});
