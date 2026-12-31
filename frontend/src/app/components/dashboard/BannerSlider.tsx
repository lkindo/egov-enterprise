'use client';

import { useState, useEffect } from 'react';
import { useTranslations } from 'use-intl';
import { ArrowRight, ChevronLeft, ChevronRight, ExternalLink, Pause, Play } from 'lucide-react';
import { contentLang } from '@/i18n/content-lang';
import { bannerService } from '@/services/business/user/BannerService';
import { isCanceledRequest, isSessionExpiredRejection, logErrorSafely } from '@/lib/safe-error-log';
import { PublicBanner } from '@/types/foundation/banner';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import { AttachmentImage } from '@/app/components/ui/attachment-image';

/**
 * 사이트 안 경로 — '/' 로 시작하되 '//'·'/\' 가 아니다(브라우저는 둘 다 다른 사이트 주소로 읽는다). 공백·제어 문자·
 * 역슬래시는 어디에도 받지 않는다 — 브라우저가 지우거나 '/' 로 바꿔 읽어 '//다른 사이트' 가 될 수 있다.
 */
const SITE_PATH = /^\/(?![/\\])[^\s\\\p{Cc}]*$/u;

type BannerLink = { kind: 'internal' | 'external'; href: string };

/**
 * 배너 '자세히 보기' 의 대상(2026-10-26 ADR-0042). linkUrl 은 관리자 자유입력값이라 아는 모양만 링크로 그린다 —
 * javascript:/data: 같은 다른 스킴은 저장형 XSS 가 되므로 그리지 않는다.
 * - 사이트 안 경로(/pages/… 등): 같은 창으로 옮긴다. 종전에는 http(s) 만 그려 안내 페이지로 보내는 배너를 만들 수 없었다.
 * - http(s) 바깥 주소: 종전처럼 새 창.
 */
function bannerLink(linkUrl?: string | null): BannerLink | null {
  if (!linkUrl) return null;
  const trimmed = linkUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return { kind: 'external', href: trimmed };
  return SITE_PATH.test(trimmed) ? { kind: 'internal', href: trimmed } : null;
}

export function BannerSlider() {
  const t = useTranslations('home');
  const [banners, setBanners] = useState<PublicBanner[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  // 키보드 포커스로 멈춘 회전은 사용자가 제어 버튼으로 다시 시작할 때까지 멈춘다.
  const [rotationStopped, setRotationStopped] = useState(false);
  const [hovered, setHovered] = useState(false);
  const rotating = banners.length > 1 && !rotationStopped && !hovered;

  useEffect(() => {
    const controller = new AbortController();
    const fetchBanners = async () => {
      try {
        const data = await bannerService.getReflectedBanners({ signal: controller.signal });
        if (controller.signal.aborted) return;
        setBanners(data || []);
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        // [2026-09-16] 취소는 실패가 아니다 — 인증 상태가 바뀌어 이전 요청 결과를 버린 것이다.
        //   콘솔 오류로 남기면 e2e 오류 감지기가 진짜 오류와 섞어 세고, 재시도로 통과해도 flaky 가 된다.
        //   [2026-11-16] 세션이 끝나 로그인 화면으로 넘어가는 중의 거절도 같다(isSessionExpiredRejection).
        if (!isCanceledRequest(error) && !isSessionExpiredRejection(error)) {
          const err = error as { response?: { status?: number } };
          if (err.response?.status !== 403) {
            logErrorSafely('>>> [BannerSlider] Failed to fetch banners:', error);
          }
        }
        setBanners([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void fetchBanners();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!rotating) return;
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % banners.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [rotating, banners.length]);

  const prevSlide = () => {
    setCurrentIndex((prev) => (prev === 0 ? banners.length - 1 : prev - 1));
  };

  const nextSlide = () => {
    setCurrentIndex((prev) => (prev + 1) % banners.length);
  };

  if (loading) {
    return <div className="w-full h-48 md:h-64 bg-muted animate-pulse rounded-lg" />;
  }

  if (banners.length === 0) {
    return null;
  }

  const currentBanner = banners[currentIndex];
  // 순번이 목록 밖이면 배너가 없을 때처럼 그리지 않는다.
  if (!currentBanner) {
    return null;
  }
  // 현재 이미지 정책은 외부 호스트를 허용하지 않는다. 파일명과 무관하게 유효한 첨부만
  // 인증된 blob으로 읽고, 첨부가 없거나 ID가 잘못되면 공통 빈 이미지 상태를 표시한다.
  const attachmentId = typeof currentBanner.atchFileSn === 'number'
    && Number.isInteger(currentBanner.atchFileSn) && currentBanner.atchFileSn > 0
    ? currentBanner.atchFileSn : null;
  const link = bannerLink(currentBanner.linkUrl);

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label={t('bannerRegionLabel')}
      className="relative group w-full h-48 md:h-64 overflow-hidden rounded-lg bg-surface-inverse shadow-lg"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(event) => {
        if (event.target.matches(':focus-visible')) setRotationStopped(true);
      }}
    >
      {banners.length > 1 && (
        <button
          type="button"
          onClick={() => setRotationStopped((stopped) => !stopped)}
          aria-label={rotationStopped ? t('bannerAutoStart') : t('bannerAutoStop')}
          className="absolute bottom-2 right-4 z-10 rounded-md bg-black/30 p-1.5 text-white transition-colors hover:bg-black/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white"
        >
          {rotationStopped ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
        </button>
      )}

      <div className="absolute inset-0" style={{ opacity: 0.8 }}>
        <AttachmentImage
          atchFileSn={attachmentId}
          alt={currentBanner.bnrNm}
          className="h-full w-full object-cover"
        />
      </div>

      <div
        aria-live={rotating ? 'off' : 'polite'}
        className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/60 to-transparent flex flex-col justify-center px-8 md:px-16 text-white"
      >
        <h2 lang={contentLang(currentBanner.bnrNm)} className="text-2xl md:text-3xl font-bold mb-2 animate-in slide-in-from-left duration-500">
          {currentBanner.bnrNm}
        </h2>
        <p lang={contentLang(currentBanner.bnrExpln ?? '')} className="text-sm md:text-base text-white mb-6 max-w-md animate-in slide-in-from-left delay-100 duration-500">
          {currentBanner.bnrExpln}
        </p>
        {/* linkUrl 은 관리자 자유입력값 — 사이트 안 경로와 http(s) 만 링크로 그린다(bannerLink). */}
        {link?.kind === 'internal' && (
          <Link
            href={link.href}
            className="flex items-center gap-2 w-fit px-4 py-2 bg-card text-foreground rounded-lg font-bold hover:bg-primary hover:text-primary-foreground transition-all text-sm"
          >
            <span className="sr-only" lang={contentLang(currentBanner.bnrNm)}>{`${currentBanner.bnrNm} ${t('viewDetails')}`}</span>
            <span aria-hidden="true">{t('viewDetails')}</span> <ArrowRight size={14} aria-hidden="true" />
          </Link>
        )}
        {link?.kind === 'external' && (
          <a
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 w-fit px-4 py-2 bg-card text-foreground rounded-lg font-bold hover:bg-primary hover:text-primary-foreground transition-all text-sm"
          >
            <span className="sr-only" lang={contentLang(currentBanner.bnrNm)}>{`${currentBanner.bnrNm} ${t('viewDetails')} ${t('opensInNewWindow')}`}</span>
            <span aria-hidden="true">{t('viewDetails')}</span> <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </div>

      {banners.length > 1 && (
        <>
          {/* 평소에는 숨기되 키보드 포커스가 오면 보인다 — 보이지 않는 곳에 포커스가 가면 안 된다(WCAG 2.4.7). */}
          <button
            type="button"
            onClick={prevSlide}
            aria-label={t('prevSlide')}
            className="absolute left-4 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-black/30 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity hover:bg-black/50"
          >
            <ChevronLeft size={24} />
          </button>
          <button
            type="button"
            onClick={nextSlide}
            aria-label={t('nextSlide')}
            className="absolute right-4 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-black/30 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity hover:bg-black/50"
          >
            <ChevronRight size={24} />
          </button>

          {/* 점은 8px 로 보이되 누르는 영역은 24px 다(WCAG 2.5.8). 종전에는 누르는 영역도 8px 이었고
              점 중심 간격이 16px 라 간격 예외도 성립하지 않았다. 시각 위치는 종전과 같다. */}
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex">
            {banners.map((banner, idx) => (
              <button
                key={`banner-dot-${banner.bnrSn || idx}`}
                type="button"
                onClick={() => setCurrentIndex(idx)}
                aria-label={t('goToSlide', { index: idx + 1 })}
                aria-current={idx === currentIndex ? 'true' : undefined}
                className="flex h-6 min-w-6 items-center justify-center rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2 w-2 rounded-full transition-all",
                    idx === currentIndex ? "bg-surface-inverse-foreground w-6" : "bg-white/40"
                  )}
                />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
