import type { Note } from '@/services/business/user/NoteService';

export type NoteTab = 'received' | 'sent';

export interface NoteDetailTarget {
  note: Note;
  type: NoteTab;
  relationSn: number;
}

export interface NoteComposeFormData {
  rcverId: string;
  rcverNm: string;
  noteSj: string;
  noteCn: string;
}

export interface NoteRecipient {
  esntlId: string;
  name: string;
}

export const INITIAL_NOTE_COMPOSE_FORM: NoteComposeFormData = {
  rcverId: '',
  rcverNm: '',
  noteSj: '',
  noteCn: '',
};

export const NOTE_FORM_LABELS = {
  rcverId: '받는 사람',
  noteSj: '제목',
  noteCn: '내용',
};

/** 이름을 찾지 못한 사용자(탈퇴 등). 내부 식별자를 이름 자리에 두지 않는다(DIP V3). */
export const UNKNOWN_USER = '알 수 없는 사용자';

export function noteFilesKey(files: File[]): string {
  return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');
}

/** 보낸 쪽지의 수신자 요약 — 첫 사람 이름과 나머지 인원수. */
export function recipientSummary(recipients: Note['recipients']): string {
  if (!recipients?.length) return '-';
  const first = recipients[0]?.rcverNm || UNKNOWN_USER;
  return recipients.length === 1 ? first : `${first} 외 ${recipients.length - 1}명`;
}

/**
 * 전달 제목·본문(2026-09-26 DIP B5 F4). 원 쪽지를 본문 아래에 인용하고 받는 사람은 새로 고른다.
 * 받은 쪽지는 보낸 사람을, 보낸 쪽지는 받은 사람을 싣는다 — 이름을 모르면 식별자 대신 그 사실을 말한다.
 * 인용 때문에 4000자를 넘으면 잘라 내지 않고 발송 검증이 알린다(말없이 자르면 원문이 바뀐다).
 */
export function forwardedSubject(note: Note): string {
  const subject = note.noteSj ?? '';
  return subject.startsWith('Fwd: ') ? subject : `Fwd: ${subject}`;
}

export function forwardedBody(note: Note, tab: NoteTab): string {
  const lines = ['', '', '---------- 전달한 쪽지 ----------'];
  if (tab === 'received') {
    lines.push(`보낸 사람: ${note.trnsmiterNm || UNKNOWN_USER}`);
  } else {
    const names = (note.recipients ?? []).map((recipient) => recipient.rcverNm || UNKNOWN_USER);
    lines.push(`받는 사람: ${names.length ? names.join(', ') : '-'}`);
  }
  if (note.crtDt) lines.push(`날짜: ${note.crtDt}`);
  lines.push(`제목: ${note.noteSj ?? ''}`, '', note.noteCn ?? '');
  return lines.join('\n');
}
