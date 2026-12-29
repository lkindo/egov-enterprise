import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';
import type { ManagedDocumentBoxDetail } from '@/services/business/docbox/documentService';
import { DocumentBoxRemoveButton } from './DocumentBoxRemoveButton';
import { BoxUsage, targetIdOf, targetLabels, targetName } from './document-text';

/** 수정 권한이 없는 사람이 읽기만 하는 문서함 정보. */
export function DocumentBoxInfoDialog({ box, onClose }: { box: ManagedDocumentBoxDetail; onClose: () => void }) {
  const labels = targetLabels(box.targets.map((target) => ({ name: targetName(target), targetId: targetIdOf(target) })));
  return (
    <StandardModal isOpen onClose={onClose} title="문서함 정보" maxWidth="lg" footer={(
      <>
        <DocumentBoxRemoveButton box={box} onRemoved={onClose} />
        <Button type="button" variant="ghost" onClick={onClose}>닫기</Button>
      </>
    )}>
      <dl className="space-y-3 text-left text-sm">
        <div><dt className="text-muted-foreground">문서함 이름</dt><dd className="font-medium wrap-anywhere">{box.docBoxNm}</dd></div>
        <div><dt className="text-muted-foreground">안내글</dt><dd className="whitespace-pre-wrap wrap-anywhere">{box.docBoxExpln || '없음'}</dd></div>
        <div><dt className="text-muted-foreground">쓰는 양</dt><dd><BoxUsage used={box.usedSz} limit={box.limSz} /></dd></div>
        <div>
          <dt className="text-muted-foreground">{`볼 대상 (${box.targets.length}곳)`}</dt>
          <dd><ul aria-label="볼 대상 목록" className="mt-1 space-y-1">
            {box.targets.map((target, index) => <li key={`${target.trgtSeCd}-${targetIdOf(target)}`} className="wrap-anywhere">{`${labels[index]} · ${target.writes ? '읽고 올리기' : '읽기'}`}</li>)}
          </ul></dd>
        </div>
        <div><dt className="text-muted-foreground">사용 여부</dt><dd>{box.useYn === 'Y' ? '사용' : '사용 안 함'}</dd></div>
      </dl>
    </StandardModal>
  );
}
