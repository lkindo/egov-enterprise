'use client';

import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { PagePagination } from '@/components/common/PagePagination';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { fileService } from '@/services/foundation/file/FileService';

const SIZE = 10;

function bytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function MyAttachments() {
  const t = useTranslations('shell');
  const { user } = useAuth();
  const confirm = useConfirm();
  const { toast } = useToast();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const canDelete = canPermission(user, 'FILE_DELETE');
  const scope = ['my-attachment-usage', user?.id, user?.authorizationVersion] as const;
  const keyForPage = (number: number) => [...scope, number] as const;
  const query = useQuery({
    queryKey: keyForPage(page),
    queryFn: ({ signal }) => fileService.getMyAttachmentUsage(page, SIZE, { signal }),
    enabled: canPermission(user, 'FILE_READ'),
    retry: false, throwOnError: false, placeholderData: undefined, gcTime: 0, staleTime: 0,
  });
  const data = query.data;
  const recovering = useQueryPageClamp({
    query,
    page, size: SIZE, keyForPage, onPageChange: setPage,
  });

  async function remove(id: string, name: string) {
    if (!canDelete || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (!await confirm({
        title: t('usageDeleteName', { name }), message: t('usageConfirm', { name }),
        confirmText: t('usageDelete'), variant: 'destructive',
      })) return;
      try {
        await fileService.reclaimUnusedFile(id);
        toast(t('usageDeleted'), 'success');
      } catch {
        toast(t('usageDeleteError'), 'error');
      }
      await client.invalidateQueries({ queryKey: scope });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (query.isError) return (
    <div role="alert" className="space-y-3">
      <p>{t('usageLoadError')}</p>
      <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}>{t('usageRetry')}</Button>
    </div>
  );
  if (!data || recovering) return <p role="status">{t('loadingEllipsis')}</p>;
  return (
    <section className="space-y-4 text-sm" aria-label={t('attachmentUsage')}>
      <p role="status" className="font-semibold tabular-nums">
        {data.limitBytes > 0
          ? t('usageSummary', { used: bytes(data.usedBytes), limit: bytes(data.limitBytes) })
          : t('usageNoLimit', { used: bytes(data.usedBytes) })}
      </p>
      <p className="text-muted-foreground">{t('usageHint')}</p>
      {data.total === 0 && <p>{t('usageEmpty')}</p>}
      <ul className="divide-y">
        {data.list.map(({ detailId, originalName, sizeBytes }, index) => {
          const name = originalName || t('usageUnnamed');
          return (
            <li className="flex items-center gap-3 py-2" key={detailId ?? index}>
              <span className="min-w-0 flex-1 break-all"><bdi>{detailId ? name : t('usageLinked')}</bdi></span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{bytes(sizeBytes)}</span>
              {detailId && canDelete && (
                <Button variant="outline" size="sm" disabled={busy || query.isFetching}
                  aria-label={t('usageDeleteName', { name })} onClick={() => void remove(detailId, name)}>
                  {t('usageDelete')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <PagePagination page={page} size={SIZE} total={data.total} onPageChange={setPage} />
    </section>
  );
}
