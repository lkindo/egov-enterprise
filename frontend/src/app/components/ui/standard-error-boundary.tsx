'use client';

import { Component, ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { AlertTriangle, RefreshCcw, Home } from 'lucide-react';
import { hardNavigateToInternalRoute } from '@/lib/navigation/internal-route';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

function StandardErrorFallback({ stack }: { stack?: string }) {
  const t = useTranslations('error');
  const tCommon = useTranslations('common');
  return (
    <div className="flex flex-col items-center justify-center min-h-[400px] p-6 text-center border-2 border-dashed rounded-lg bg-destructive/5 border-destructive/20">
      <div className="p-4 bg-destructive/10 text-destructive-emphasis rounded-lg mb-4">
        <AlertTriangle size={48} />
      </div>
      <h2 className="text-2xl font-bold text-foreground mb-2">{t('title')}</h2>
      <p className="text-muted-foreground max-w-md mb-8">
        {t('boundaryDescriptionLine1')} <br />
        {t('boundaryDescriptionLine2')}
      </p>
      <div className="flex gap-3">
        <button
          onClick={() => window.location.reload()}
          className="flex items-center gap-2 px-6 py-2.5 bg-primary text-primary-foreground rounded-md font-semibold hover:bg-primary/90 transition-colors"
        >
          <RefreshCcw size={18} />
          {tCommon('retry')}
        </button>
        <button
          onClick={() => hardNavigateToInternalRoute('/')}
          className="flex items-center gap-2 px-6 py-2.5 border rounded-md font-semibold hover:bg-accent transition-colors"
        >
          <Home size={18} />
          {t('goToMain')}
        </button>
      </div>
      {process.env.NODE_ENV === 'development' && (
        <pre className="mt-8 p-4 bg-muted text-destructive-emphasis text-sm text-left overflow-auto max-w-full rounded-lg">
          {stack}
        </pre>
      )}
    </div>
  );
}

export class StandardErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public render() {
    if (this.state.hasError) {
      return <StandardErrorFallback stack={this.state.error?.stack} />;
    }

    return this.props.children;
  }
}
