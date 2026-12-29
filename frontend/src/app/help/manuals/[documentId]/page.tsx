import { cache } from 'react';
import type { Metadata } from 'next';
import { BookOpen } from 'lucide-react';
import { SITE_IDENTITY } from '@/config/site-identity';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { Card, CardContent } from '@/components/ui/card';
import { HubHeader } from '@/components/ui/hub/HubHeader';
import { helpUserService, type HelpManualDocument } from '@/services/business/user/help/HelpUserService';
import { SCREEN_REGISTRY } from '@/types/generated-screen-registry';
import { ManualInline, ManualMarkdown } from './ManualMarkdown';
import { ManualPrintButton } from './ManualPrintButton';
import { ManualScreenLinks } from './ManualScreenLinks';
import { ManualSectionFocus } from './ManualSectionFocus';

const CONTENTS_ID = 'manual-contents';
const ANCHOR_CLASS = 'scroll-mt-[calc(var(--app-header-height)+1rem)]';

const screenLabel = (route: string) => SCREEN_REGISTRY.find((screen) => screen.route === route)?.label ?? route;

/** 제목과 본문이 같은 요청에서 한 번만 읽는다. */
const loadManual = cache(async (documentId: string): Promise<HelpManualDocument | 'missing' | 'error'> => {
  try {
    return await helpUserService.getManualDocument(documentId);
  } catch (error) {
    return (error as { response?: { status?: number } })?.response?.status === 404 ? 'missing' : 'error';
  }
});

const titleOf = (manual: HelpManualDocument | string) => (typeof manual === 'string' ? '매뉴얼' : manual.title);

type ManualPageProps = { params: Promise<{ documentId: string }> };

/** 창 제목은 PDF 로 저장할 때 파일 이름이 된다. */
export async function generateMetadata({ params }: ManualPageProps): Promise<Metadata> {
  return { title: `${titleOf(await loadManual((await params).documentId))} | ${SITE_IDENTITY.frameworkName}` };
}

/** 챗봇이 근거로 쓰는 매뉴얼 한 편. 근거 링크의 # 뒤가 절의 위치다. */
export default async function ManualPage({ params }: ManualPageProps) {
  const manual = await loadManual((await params).documentId);
  const loaded = typeof manual === 'string' ? null : manual;
  const title = titleOf(manual);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageBreadcrumbSlot items={[{ label: '도움말', href: '/help' }, { label: title }]} currentLabel={title} />
      {loaded ? (
        <div data-print-page="">
          <HubHeader headingLevel={1} title={title} icon={BookOpen} actions={<ManualPrintButton documentId={loaded.documentId} shots={loaded.shots} />} />
          <ManualSectionFocus contentsId={CONTENTS_ID} />
          <ManualScreenLinks screens={loaded.routes.map((route) => ({ route, label: screenLabel(route) }))} />
          <Card>
            <CardContent className="px-6">
              <nav id={CONTENTS_ID} aria-label="목차" className="mb-6 rounded-md bg-muted/40 px-4 py-3 text-sm">
                <ul className="space-y-1">
                  {loaded.sections.filter((section) => section.level === 2).map((section) => (
                    <li key={section.anchor}>
                      <a href={`#${section.anchor}`} className="text-primary underline-offset-2 hover:underline"><ManualInline markdown={section.heading} /></a>
                    </li>
                  ))}
                </ul>
              </nav>
              <article>
                {loaded.sections.map((section) => (
                  <section key={section.anchor} aria-labelledby={section.anchor}>
                    {section.level === 2 ? (
                      <h2 id={section.anchor} tabIndex={-1} className={`mt-8 mb-3 text-lg font-bold ${ANCHOR_CLASS}`}><ManualInline markdown={section.heading} /></h2>
                    ) : (
                      <h3 id={section.anchor} tabIndex={-1} className={`mt-6 mb-2 font-semibold ${ANCHOR_CLASS}`}><ManualInline markdown={section.heading} /></h3>
                    )}
                    <ManualMarkdown
                      markdown={section.body}
                      label={section.heading.replace(/[`*]/g, '')}
                      documentId={loaded.documentId}
                      shots={loaded.shots}
                    />
                  </section>
                ))}
              </article>
            </CardContent>
          </Card>
        </div>
      ) : (
        <>
          <HubHeader headingLevel={1} title={title} icon={BookOpen} />
          <p role="status" className="text-muted-foreground">
            {manual === 'missing' ? '매뉴얼을 찾을 수 없거나 볼 권한이 없습니다.' : '매뉴얼을 불러오지 못했습니다.'}
          </p>
        </>
      )}
    </div>
  );
}
