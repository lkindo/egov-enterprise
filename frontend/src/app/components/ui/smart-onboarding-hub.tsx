'use client';

import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { X,
  ChevronLeft, 
  Sparkles, 
  Command, 
  Layout, 
  CheckCircle2, 
  Activity, 
  ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { ONBOARDING_OPEN_EVENT } from '@/lib/navigation/onboarding-bridge';

interface TourStep {
  title: string;
  description: string;
  icon: React.ReactNode;
}

const TOUR_SEEN_KEY = 'egov_smart_tour_v1';
const seenListeners = new Set<() => void>();
function subscribeSeen(listener: () => void) {
  seenListeners.add(listener);
  return () => { seenListeners.delete(listener); };
}
function readSeen(): boolean {
  try { return window.localStorage.getItem(TOUR_SEEN_KEY) !== null; } catch { return true; }
}
function markSeen() {
  try { window.localStorage.setItem(TOUR_SEEN_KEY, 'true'); } catch { /* 저장소가 없으면 이번 화면에서만 닫힌다. */ }
  seenListeners.forEach((listener) => listener());
}

/**
 * 사용 안내(온보딩).
 *
 * [2026-10-01] 저절로 모달로 열지 않는다 — 종전에는 첫 방문 2초 뒤 모달이 열려 하던 일의 포커스를 가져갔다.
 * 처음 온 사용자에게는 포커스를 가져가지 않는 안내 배너만 보이고, 안내는 배너나 계정 메뉴의 '사용 안내' 로 연다.
 * 문구는 모든 프로필에 있는 기능만 말한다(축소 프로필에 없는 '고객지원' 을 안내하지 않는다).
 */
export function SmartOnboardingHub() {
  const t = useTranslations('shell');
  const [isOpen, setIsOpen] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pathname = usePathname();
  // 서버 렌더·하이드레이션에서는 본 것으로 간주해 배너를 그리지 않는다.
  const hasSeenTour = useSyncExternalStore(subscribeSeen, readSeen, () => true);
  // E2E 테스트 환경과 인증 화면에서는 배너를 두지 않는다.
  // [2026-11-08] 주소의 `?e2e=true` 로 숨기던 운영 코드 우회를 걷었다 — 누구나 붙일 수 있는 시험 전용 분기였다. E2E 인증 상태는
  //   본 표시(egov_smart_tour_v1)를 이미 저장하고(frontend/e2e/fixtures/auth-state.mjs), 투어는 사용자가 열 때만 뜬다.
  const suppressed = process.env.NEXT_PUBLIC_APP_ENV === 'test'
    || (pathname || '').startsWith('/login');

  const openTour = () => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCurrentStep(0);
    setIsOpen(true);
  };

  useEffect(() => {
    const open = () => {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setCurrentStep(0);
      setIsOpen(true);
    };
    window.addEventListener(ONBOARDING_OPEN_EVENT, open);
    return () => window.removeEventListener(ONBOARDING_OPEN_EVENT, open);
  }, []);

  const handleComplete = () => {
    markSeen();
    setIsOpen(false);
  };

  const nextStep = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(prev => prev + 1);
    } else {
      handleComplete();
    }
  };

  const prevStep = () => {
    if (currentStep > 0) {
      setCurrentStep(prev => prev - 1);
    }
  };

  const steps: TourStep[] = [
    {
      title: t('onboardingTour1Title'),
      description: t('onboardingTour1Desc'),
      icon: <Sparkles className="text-primary animate-pulse" size={40} />
    },
    {
      title: t('onboardingTour2Title'),
      description: t('onboardingTour2Desc'),
      icon: <Command className="text-hub-purple" size={40} />
    },
    {
      title: t('onboardingTour3Title'),
      description: t('onboardingTour3Desc'),
      icon: <Activity className="text-destructive-emphasis" size={40} />
    },
    {
      title: t('onboardingTour4Title'),
      description: t('onboardingTour4Desc'),
      icon: <Layout className="text-hub-indigo" size={40} />
    },
    {
      title: t('onboardingTour5Title'),
      description: t('onboardingTour5Desc'),
      icon: <CheckCircle2 className="text-success-emphasis" size={40} />
    }
  ];

  if (!isOpen) {
    if (hasSeenTour || suppressed) return null;
    return (
      <section
        aria-label={t('userGuide')}
        className="fixed bottom-4 right-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-4 shadow-lg"
      >
        <p className="text-sm font-semibold text-foreground">{t('onboardingBannerTitle')}</p>
        <p className="mt-1 text-sm text-muted-foreground">{t('onboardingBannerDesc')}</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={markSeen}>{t('onboardingLater')}</Button>
          <Button type="button" size="sm" onClick={openTour}>{t('onboardingOpenGuide')}</Button>
        </div>
      </section>
    );
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleComplete();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-modal="true"
        aria-labelledby="smart-onboarding-title"
        aria-describedby="smart-onboarding-description"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          previousFocusRef.current?.focus();
          previousFocusRef.current = null;
        }}
        className="max-w-4xl sm:max-w-4xl w-full bg-surface-inverse text-surface-inverse-foreground border border-surface-inverse-border rounded-lg shadow-[0_50px_100px_-20px_rgba(0,0,0,0.5)] max-h-[90dvh] overflow-y-auto p-0 flex flex-col md:flex-row md:min-h-[500px] gap-0"
      >
        {/* Progress Strip */}
        <div className="absolute top-0 left-0 w-full h-1 flex px-10 pt-4 gap-2 z-20">
          {steps.map((_, idx) => (
            <div key={idx} className={cn("h-1 rounded-lg flex-1 transition-all duration-700", idx <= currentStep ? "bg-primary shadow-[0_0_10px_rgba(59,130,246,0.5)]" : "bg-surface-inverse-border")} />
          ))}
        </div>

        {/* Left Side: Visual Preview */}
        <div className="flex-1 bg-surface-inverse p-12 flex items-center justify-center relative overflow-hidden group">
          <div className="absolute inset-0 bg-gradient-to-br from-primary/10 via-transparent to-hub-purple/10 opacity-30" />
          <div className="relative z-10 w-full aspect-video rounded-lg border border-surface-inverse-border bg-surface-inverse shadow-2xl flex items-center justify-center overflow-hidden">
            <div className="absolute inset-0 opacity-20 group-hover:opacity-40 transition-opacity" style={{ backgroundImage: 'radial-gradient(circle, hsl(var(--primary)) 1px, transparent 1px)', backgroundSize: '20px 20px' }} />
            <div className="flex flex-col items-center gap-6 animate-in slide-in-from-bottom-4 duration-1000">
              <div className="p-6 bg-surface-inverse-foreground/5 rounded-lg border border-surface-inverse-border shadow-inner">
                {steps[currentStep]?.icon}
              </div>
            </div>
          </div>
          <div className="absolute bottom-10 left-10 flex items-center gap-3">
            <div className="w-2 h-2 rounded-full bg-primary animate-ping" />
            <span className="text-xs font-bold text-surface-inverse-muted">{t('onboardingSpotlight')}</span>
          </div>
        </div>

        {/* Right Side: Content & Actions */}
        <div className="flex-1 p-12 flex flex-col justify-between">
          <button
            onClick={handleComplete}
            aria-label={t('onboardingClose')}
            data-testid="onboarding-close"
            className="absolute top-8 right-8 p-3 hover:bg-surface-inverse-foreground/5 rounded-lg transition-colors group"
          >
            <X size={20} className="text-surface-inverse-muted group-hover:text-surface-inverse-foreground transition-colors" />
          </button>

          <div className="space-y-10 py-10">
            <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-700">
              <div className="flex items-center gap-2">
                <div className="h-px w-8 bg-primary" />
                <span className="text-xs font-bold text-surface-inverse-muted">{t('userGuide')}</span>
              </div>
              <DialogTitle id="smart-onboarding-title" className="text-3xl font-bold tracking-tighter text-surface-inverse-foreground leading-[1.1]">
                {steps[currentStep]?.title}
              </DialogTitle>
              <DialogDescription id="smart-onboarding-description" className="text-base text-surface-inverse-muted font-medium leading-relaxed">
                {steps[currentStep]?.description}
              </DialogDescription>
            </div>

            {/* 체크 아이콘은 고정 남색 면의 전경색을 쓴다 — 모드 따라 바뀌는 *-emphasis 는 라이트에서 어두운 값이라 이 면 위에서 묻힌다. */}
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <CheckCircle2 size={16} className="text-surface-inverse-foreground" />
                <span className="text-sm font-bold text-surface-inverse-foreground">{t('onboardingHighlight1')}</span>
              </div>
              <div className="flex items-center gap-3">
                <CheckCircle2 size={16} className="text-surface-inverse-foreground" />
                <span className="text-sm font-bold text-surface-inverse-foreground">{t('onboardingHighlight2')}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-10 border-t border-surface-inverse-border">
            {/* 창 면은 모드와 무관하게 남색(surface-inverse)이다 — ghost 의 hover:bg-muted 를 그대로 두면 라이트에서 연회색 칸 위
                흰 글자가 된다. 닫기 단추와 같은 반투명 전경색 면으로 덮는다. */}
            <Button variant="ghost" onClick={prevStep} className={cn("rounded-lg font-bold px-6 text-surface-inverse-muted hover:bg-surface-inverse-foreground/5 hover:text-surface-inverse-foreground transition-all", currentStep === 0 && "invisible")}>
              <ChevronLeft size={20} /> {t('onboardingPrev')}
            </Button>

            <div className="flex gap-3">
              {currentStep < steps.length - 1 ? (
                <Button onClick={nextStep} className="rounded-lg font-bold px-10 bg-primary text-primary-foreground shadow-[0_15px_30px_-5px_rgba(59,130,246,0.3)] hover:scale-[1.05] active:scale-95 transition-all gap-3">
                  {currentStep === 0 ? t('onboardingStartTour') : t('onboardingNextFeature')} <ArrowRight size={18} />
                </Button>
              ) : (
                // 기본 변형의 호버 면(primary 계열)을 덮는다 — 남겨 두면 호버 때 초록이 파랑으로 바뀌고 다크에서 글자 대비가 4.5:1 아래다.
                <Button onClick={handleComplete} className="rounded-lg font-bold px-12 bg-success text-success-foreground hover:bg-success/90 shadow-[0_15px_30px_-5px_rgba(16,185,129,0.3)] hover:scale-[1.05] active:scale-95 transition-all gap-3">
                  {t('onboardingFinish')} <CheckCircle2 size={18} />
                </Button>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
