'use client';

import React, { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';

export type LazyChunkStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface LazyChunkState<P> {
  status: LazyChunkStatus;
  Component: ComponentType<P> | null;
  retry: () => void;
}

/**
 * Dynamically loads a client component only after `enabled` becomes true,
 * catching rejected chunk imports locally so callers can render an inline
 * retry UI instead of crashing the root error boundary.
 */
export function useLazyComponent<P extends object>(
  enabled: boolean,
  loader: () => Promise<ComponentType<P>>,
): LazyChunkState<P> {
  const loaderRef = useRef(loader);
  useEffect(() => {
    loaderRef.current = loader;
  }, [loader]);

  const [state, setState] = useState<{
    Component: ComponentType<P> | null;
    failedAttempt: number | null;
  }>({
    Component: null,
    failedAttempt: null,
  });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);

  useEffect(() => {
    if (!enabled || state.Component || state.failedAttempt === attempt) return;

    let active = true;

    Promise.resolve()
      .then(() => loaderRef.current())
      .then((loaded) => {
        if (!active) return;
        setState({ Component: loaded, failedAttempt: null });
      })
      .catch(() => {
        if (!active) return;
        setState((prev) => (prev.Component ? prev : { Component: null, failedAttempt: attempt }));
      });

    return () => {
      active = false;
    };
  }, [enabled, attempt, state.Component, state.failedAttempt]);

  const status: LazyChunkStatus = state.Component
    ? 'ready'
    : !enabled
      ? 'idle'
      : state.failedAttempt === attempt
        ? 'error'
        : 'loading';

  return { status, Component: state.Component, retry };
}

interface LazyChunkAlertProps {
  message: string;
  onRetry: () => void;
  onClose?: () => void;
  closeLabel?: string;
  autoFocusRetry?: boolean;
  className?: string;
}

export function LazyChunkAlert({
  message,
  onRetry,
  onClose,
  closeLabel,
  autoFocusRetry = false,
  className,
}: LazyChunkAlertProps) {
  const tCommon = useTranslations('common');
  const retryButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (autoFocusRetry) {
      retryButtonRef.current?.focus();
    }
  }, [autoFocusRetry]);

  return (
    <div
      role="alert"
      className={
        className ??
        'flex flex-col gap-3 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-md'
      }
    >
      <p className="font-medium text-destructive-emphasis">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={retryButtonRef} type="button" size="sm" variant="outline" onClick={onRetry}>
          {tCommon('retry')}
        </Button>
        {onClose && (
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {closeLabel ?? tCommon('close')}
          </Button>
        )}
      </div>
    </div>
  );
}

interface LocalChunkErrorBoundaryProps {
  children: ReactNode;
  message: string;
  resetKey?: unknown;
  onRetry?: () => void;
  onClose?: () => void;
  closeLabel?: string;
  autoFocusRetry?: boolean;
  className?: string;
}

interface LocalChunkErrorBoundaryState {
  hasError: boolean;
}

/**
 * Scopes chunk render failures to a header overlay or gate instead of letting
 * exceptions bubble up to the root `StandardErrorBoundary` and unmount `<main>`.
 */
export class LocalChunkErrorBoundary extends React.Component<
  LocalChunkErrorBoundaryProps,
  LocalChunkErrorBoundaryState
> {
  constructor(props: LocalChunkErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): LocalChunkErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: LocalChunkErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
    this.props.onRetry?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <LazyChunkAlert
          message={this.props.message}
          onRetry={this.handleRetry}
          onClose={this.props.onClose}
          closeLabel={this.props.closeLabel}
          autoFocusRetry={this.props.autoFocusRetry}
          className={this.props.className}
        />
      );
    }

    return this.props.children;
  }
}
