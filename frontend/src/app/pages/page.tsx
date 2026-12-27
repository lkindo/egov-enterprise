import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { PublishedPagesClient } from './PublishedPagesClient';

export const metadata: Metadata = {
  title: `안내 페이지 | ${SITE_IDENTITY.frameworkName}`,
};

/**
 * 사용자용 안내 페이지 목록(ADR-0042). 로그인 사용자 누구나 게시 중인 콘텐츠 페이지를 찾아 연다 — 메뉴에 걸리지 않은 페이지도 여기서
 * 닿는다. 머리·검색·쪽 이동·목록은 WorkListPage 기반 PublishedPagesClient 가 맡는다.
 */
export default function PublishedPagesPage() {
  return <PublishedPagesClient />;
}
