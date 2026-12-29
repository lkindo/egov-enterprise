'use client';

import { createPortal } from 'react-dom';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import { SANCTION_STATUS, type InformalSanctionDto } from '@/services/business/user/approval/ApprovalUserService';
import { ApprovalFormTable } from './ApprovalFormTable';

export interface ApprovalPrintData {
  document: InformalSanctionDto;
  files: readonly { name: string; size: string }[];
  printedBy: string;
  printedAt: string;
}

const STATUS_TEXT: Record<string, string> = {
  [SANCTION_STATUS.APPROVED]: '승인 완료', [SANCTION_STATUS.REJECTED]: '반려된 문서', [SANCTION_STATUS.WITHDRAWN]: '회수한 문서',
};

interface SignCell { key: string; title: string; name: string; result: string; at: string; substitute?: string; opinion?: string }

/** 결재란의 칸 — 단계 순서, 한 단계에 여러 사람이면 사람마다. 처리하지 않은 칸에는 시각을 적지 않는다. */
function signCells(document: InformalSanctionDto): SignCell[] {
  const at = (value: string | null | undefined) => toSeoulDisplayDateTime(value, '');
  if (!document.stages?.length) {
    const result = document.aprvYn === SANCTION_STATUS.APPROVED ? '승인' : document.aprvYn === SANCTION_STATUS.REJECTED ? '반려' : '처리 전';
    return [{ key: 'single', title: '결재', name: document.aprvrNm || document.aprvrId || '결재자 미지정', result,
      at: result === '처리 전' ? '' : at(document.atrzDt), opinion: document.rjctRsnCn || undefined }];
  }
  return document.stages.flatMap((stage) => (stage.approvers ?? []).map((person) => {
    const agreement = stage.kind === 'AGREEMENT';
    const result = person.status === 'APPROVED' ? (agreement ? '동의' : '승인') : person.status === 'REJECTED' ? '반려'
      : person.status === 'CANCELLED' ? '중단' : '처리 전';
    return {
      key: `${stage.order}-${person.userId}`, title: `${stage.order}단계 ${agreement ? '합의' : '결재'}`, name: person.userNm || person.userId || '',
      result, at: at(person.decidedAt), substitute: person.substituteId ? person.substituteNm || person.substituteId : undefined,
      opinion: person.opinion || undefined,
    };
  }));
}

/**
 * 인쇄용 결재 문서. body 바로 아래에 두고 화면에서는 보이지 않으며, 인쇄할 때는 이것만 보인다(globals.css 의 data-print-document). 저장된 것만
 * 적는다 — 도장이나 서명 그림은 넣지 않고, 끝나지 않은 문서는 제목 위에 크게 적는다.
 */
export function ApprovalPrintDocument({ data }: { data: ApprovalPrintData }) {
  const { document: sanction, files } = data;
  const cells = signCells(sanction);
  const opinions = cells.filter((cell) => cell.opinion);
  const references = (sanction.references ?? []).map((person) => person.userNm || person.userId).filter(Boolean);
  const facts: readonly (readonly [string, string])[] = [
    ['문서 번호', `${sanction.ifmlAtrzSn ?? '-'} (${sanction.atrzCycl ?? 1}차)`],
    ['기안자', sanction.aplcntNm || sanction.aplcntId || '-'],
    ['기안일', toDisplayYmd(sanction.reqYmd)],
    ['업무 구분', sanction.taskSeNm || sanction.taskSeCd || '-'],
  ];
  return createPortal(
    <article data-print-document="" lang="ko">
      <p data-print-status="">{STATUS_TEXT[sanction.aprvYn ?? ''] ?? '결재 진행 중'}</p>
      <h1>{sanction.docTtl || '제목 없음'}</h1>
      <table>
        <caption>문서 정보</caption>
        <tbody>{facts.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
      </table>
      <h2>결재란</h2>
      <ol data-print-sign="">
        {cells.map((cell) => (
          <li key={cell.key}>
            <span>{cell.title}</span>
            <strong>{cell.name}</strong>
            <span>{cell.result}</span>
            {cell.at && <span>{cell.at}</span>}
            {cell.substitute && <span>대리결재: {cell.substitute}</span>}
          </li>
        ))}
      </ol>
      {(sanction.form?.items ?? []).length > 0 && <>
        <h2>{sanction.form?.name}</h2>
        <table>
          <caption>{sanction.form?.name} 항목</caption>
          <tbody>{(sanction.form?.items ?? []).filter((item) => !item.table).map((item) => (
            <tr key={item.key}><th scope="row">{item.label}</th><td>{item.text}</td></tr>
          ))}</tbody>
        </table>
        {(sanction.form?.items ?? []).map((item) => item.table && <section key={item.key}><h3>{item.label}</h3><ApprovalFormTable table={item.table} label={item.label} /></section>)}
      </>}
      <h2>본문</h2>
      <p data-print-text="">{sanction.docCn || '작성한 본문이 없습니다.'}</p>
      {opinions.length > 0 && <>
        <h2>결재 의견</h2>
        {opinions.map((cell) => <p key={cell.key} data-print-text=""><strong>{cell.substitute ?? cell.name}</strong> {cell.opinion}</p>)}
      </>}
      {references.length > 0 && <><h2>참조자</h2><p>{references.join(', ')}</p></>}
      {files.length > 0 && <>
        <h2>첨부 파일</h2>
        <ul>{files.map((file, index) => <li key={index}>{file.name}{file.size && ` (${file.size})`}</li>)}</ul>
      </>}
      <footer>인쇄한 사람 {data.printedBy} · 인쇄한 시각 {data.printedAt}</footer>
    </article>,
    document.body,
  );
}
