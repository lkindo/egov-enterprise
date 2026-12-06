'use client';

import { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { AlertCircle, RotateCcw } from 'lucide-react';
import { ErrorReference } from '@/app/components/ui/error-reference';
import { globalErrorCopy } from '@/i18n/global-error-copy';
import { DEFAULT_LOCALE, readBrowserLocale } from '@/i18n/locales';

const noSubscribe = () => () => {};

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useSyncExternalStore(noSubscribe, readBrowserLocale, () => DEFAULT_LOCALE);
  const copy = globalErrorCopy(locale);

  return (
    <html lang={locale}>
      {/* palette-frozen: bg-slate-950 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
      <body className="min-h-screen bg-slate-950 flex items-center justify-center p-6 text-white font-sans">
        {/* palette-frozen: bg-slate-900 border-rose-500/20 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
        <div className="max-w-md w-full bg-slate-900 border-2 border-rose-500/20 p-10 rounded-2xl shadow-2xl space-y-6 text-center">
          {/* palette-frozen: bg-rose-500/10 text-rose-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
          <div className="w-16 h-16 bg-rose-500/10 rounded-full flex items-center justify-center mx-auto text-rose-500">
            <AlertCircle size={32} />
          </div>
          <div className="space-y-2">
            {/* palette-frozen: text-rose-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
            <h1 className="text-2xl font-black tracking-tighter text-rose-500">{copy.title}</h1>
            <p className="text-sm text-surface-inverse-muted font-bold leading-relaxed">
              {copy.description}
            </p>
          </div>
          {/* palette-frozen: bg-slate-950 border-slate-800 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
          <div className="bg-slate-950 p-4 rounded-lg text-left text-xs font-mono text-surface-inverse-muted overflow-x-auto border border-slate-800">
            <p className="font-bold text-surface-inverse-muted">{copy.hiddenNotice}</p>
            <ErrorReference digest={error.digest} label={copy.referenceLabel} className="mt-2 text-surface-inverse-muted" />
          </div>
          <Button
            onClick={() => reset()}
            // palette-frozen: bg-rose-600 bg-rose-700 -- 동결 부채(WCAG AA 대비 보정): 시맨틱 토큰 이행 전
            className="w-full h-12 bg-rose-600 text-white hover:bg-rose-700 rounded-xl font-bold tracking-widest uppercase transition-all flex items-center justify-center gap-2"
          >
            <RotateCcw size={16} /> {copy.retry}
          </Button>
        </div>
      </body>
    </html>
  );
}
