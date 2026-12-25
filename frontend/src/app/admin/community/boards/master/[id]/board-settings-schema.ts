import { z } from 'zod';
import { SERVER_MAX_FILE_SIZE_MB, SERVER_MAX_FILES_PER_REQUEST, formatMegabytes } from '@/lib/attachments/server-upload-limits';
import type { BoardMenuLinks, MenuExposure } from '@/lib/board/board-menu-links';
import type { BoardMasterDetail } from '@/services/foundation/system/BoardAdminService';
import { BoardMasterUpdateRequestSchema } from '@/types/generated-zod';
import { generatedRange, pinCountSchema } from '../board-pin-count';
import { helpCenterAvailable } from '../board-usage';
import { BOARD_SETTING_TEXT, type PrivatePostPolicy, type SettingValueText } from './board-setting-values';

export type FieldKey = 'bbsTtl' | 'bbsExpln' | 'useYn' | 'ansYn' | 'stsfdgYn' | 'fileAtchPsbltyYn' | 'atchPsbltyFileQty' | 'atchPsbltyFileSz'
  | 'rsvtPstgPsbltyYn' | 'upendFixPsbltyYn' | 'upendFixUplmtNocs' | 'upendFixBscDayCnt' | 'prvtPstPlcyCd' | 'rcmdtnUseYn' | 'hstryMngYn';
export type Draft = Partial<Record<FieldKey, string | number>>;

/** 지금 유효한 상단 고정 수(서버 값). 상한을 낮출 때만 읽는다. */
export type ActivePins =
  | { state: 'ready'; count: number }
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'no-permission' };

/** 영향 문장이 쓰는 이 게시판의 사정. */
export interface ImpactContext {
  /** 커뮤니티 귀속 게시판인가 — 입구가 커뮤니티 화면이고 통합 검색에 나오지 않는다. */
  communityBound: boolean;
  /** 이름을 바꿔도 화면이 정해 그대로인 곳(업무 홈 카드 제목·지식 허브 탭 이름). */
  fixedNames: readonly string[];
  activePins: ActivePins;
}

export const PRIVATE_POST_POLICIES = BoardMasterUpdateRequestSchema.shape.prvtPstPlcyCd.unwrap().options;
export const toPrivatePostPolicy = (value: unknown): PrivatePostPolicy =>
  (PRIVATE_POST_POLICIES as readonly unknown[]).includes(value) ? value as PrivatePostPolicy : 'NONE';

const shown = (text: SettingValueText) => (value: unknown) => text(value) ?? '—';
/** 설정 값을 줄였는가 — 0 이하는 '상한 없음·전역 상한' 이므로 0 에서 양수로 바꾸는 것도 줄이는 것이다. */
const narrowed = (next: unknown, current: unknown) => {
  const after = Number(next);
  const before = Number(current);
  return after > 0 && (!(before > 0) || after < before);
};

export const FIELDS: readonly {
  key: FieldKey;
  label: string;
  format: (value: unknown) => string;
  impact?: (next: unknown, current: unknown, context: ImpactContext) => string | null;
}[] = [
  {
    key: 'bbsTtl', label: '게시판 명칭', format: shown(BOARD_SETTING_TEXT.bbsTtl),
    impact: (_next, _current, { fixedNames }) => [
      '게시판 관리 목록과 이용 화면에 새 이름이 보입니다. 연결된 메뉴 이름은 바뀌지 않습니다 — 메뉴 관리에서 따로 바꿉니다.',
      fixedNames.length > 0 ? `${fixedNames.join('과 ')}도 화면이 정해 그대로입니다.` : null,
    ].filter(Boolean).join(' '),
  },
  { key: 'bbsExpln', label: '게시판 소개', format: shown(BOARD_SETTING_TEXT.bbsExpln) },
  {
    key: 'useYn', label: '게시판 사용', format: shown(BOARD_SETTING_TEXT.useYn),
    impact: (value, _current, { communityBound }) => {
      if (value === 'N') return '이용자에게 읽기·쓰기 모두 닫힙니다. 운영자는 글을 정리할 수 있습니다.';
      return communityBound
        ? '귀속 커뮤니티의 승인 회원과 관리자에게 열립니다. 입구는 커뮤니티 화면이고, 통합 검색에는 나오지 않습니다.'
        : '이용자에게 열립니다. 메뉴가 비활성이거나 관리자 전용이어도 게시글 권한이 있는 로그인 사용자는 주소·통합 검색·게시판 선택지로 이 게시판을 엽니다.';
    },
  },
  { key: 'ansYn', label: '댓글 받기', format: shown(BOARD_SETTING_TEXT.ansYn), impact: (value) => (value === 'N' ? '새 댓글만 막습니다. 이미 달린 댓글은 그대로 보입니다.' : null) },
  { key: 'stsfdgYn', label: '만족도 평가 받기', format: shown(BOARD_SETTING_TEXT.stsfdgYn), impact: (value) => (value === 'N' ? '새 평가만 막습니다. 이미 남긴 평가는 그대로 보입니다.' : null) },
  {
    key: 'fileAtchPsbltyYn', label: '파일 첨부 허용', format: shown(BOARD_SETTING_TEXT.fileAtchPsbltyYn),
    impact: (value) => (value === 'N' ? '새 첨부만 막습니다. 이미 붙은 파일은 그대로입니다. 본문 이미지·영상도 새로 넣을 수 없습니다.' : null),
  },
  {
    key: 'atchPsbltyFileQty', label: '첨부 파일 수', format: shown(BOARD_SETTING_TEXT.atchPsbltyFileQty),
    impact: (next, current) => (narrowed(next, current)
      ? '새로 붙이는 파일부터 이 상한을 적용합니다. 이미 상한을 넘은 글은 그대로 두지만, 그 글에 파일(본문 이미지·영상 포함)을 더하려면 먼저 상한 안으로 줄여야 합니다.'
      : null),
  },
  {
    key: 'atchPsbltyFileSz', label: '파일당 크기', format: shown(BOARD_SETTING_TEXT.atchPsbltyFileSz),
    impact: (next, current) => (narrowed(next, current)
      ? '새로 올리는 파일부터 이 크기를 적용합니다. 이미 붙은 파일은 이 크기보다 커도 그대로 둡니다.'
      : null),
  },
  {
    key: 'rsvtPstgPsbltyYn', label: '예약 게시', format: shown(BOARD_SETTING_TEXT.rsvtPstgPsbltyYn),
    impact: (value) => (value === 'N'
      ? '새 미래 시작일만 막습니다. 이미 예약된 글은 시작일에 공개됩니다.'
      : '새 글에 오늘보다 뒤의 시작일을 받습니다. 그 글은 시작일까지 작성자와 게시판 관리자에게만 보입니다.'),
  },
  {
    key: 'upendFixPsbltyYn', label: '상단 고정 허용', format: shown(BOARD_SETTING_TEXT.upendFixPsbltyYn),
    impact: (value) => (value === 'N'
      ? '새 고정만 막습니다. 고정 중인 글은 고정 종료일까지 위에 남고 해제할 수 있습니다.'
      : '운영 화면 게시물 탭에서 글을 상단에 고정할 수 있습니다(게시글 상단 고정 권한 필요).'),
  },
  {
    key: 'upendFixUplmtNocs', label: '상단 고정 상한', format: shown(BOARD_SETTING_TEXT.upendFixUplmtNocs),
    impact: (next, current, { activePins }) => {
      const base = '새 고정이 이 상한을 따릅니다. 줄여도 이미 고정된 글은 풀리지 않습니다.';
      const limit = Number(next);
      if (!(limit < Number(current))) return base;
      switch (activePins.state) {
        case 'ready': {
          const count = activePins.count.toLocaleString('ko-KR');
          return activePins.count >= limit
            ? `${base} 지금 유효한 고정 ${count}건 — 고정이 ${limit.toLocaleString('ko-KR')}건보다 적어질 때까지 새 고정을 받지 않습니다.`
            : `${base} 지금 유효한 고정 ${count}건.`;
        }
        case 'loading': return `${base} 지금 유효한 고정 수를 확인하는 중…`;
        case 'failed': return `${base} 지금 유효한 고정 수를 불러오지 못했습니다.`;
        case 'no-permission': return `${base} 지금 유효한 고정 수는 게시글 조회 대행 권한(BOARD_READ_ALL)이 있어야 보입니다.`;
      }
    },
  },
  {
    key: 'upendFixBscDayCnt', label: '상단 고정 기본 일수', format: shown(BOARD_SETTING_TEXT.upendFixBscDayCnt),
    impact: () => '고정 종료일을 비우고 고정할 때의 기간입니다. 이미 고정된 글의 종료일은 바뀌지 않습니다.',
  },
  {
    key: 'prvtPstPlcyCd', label: '비밀글 정책', format: shown(BOARD_SETTING_TEXT.prvtPstPlcyCd),
    impact: (value) => {
      const policy = toPrivatePostPolicy(value);
      if (policy === 'REQUIRED') return '앞으로 저장하는 글(새 글과 고친 글)은 늘 비밀글이 됩니다. 이미 있는 글은 고칠 때까지 그대로입니다.';
      if (policy === 'OPTIONAL') return '작성 화면에 비밀글 선택이 생깁니다. 이미 있는 비밀글은 계속 보호됩니다.';
      return '작성 화면에 비밀글 선택이 없습니다. 이미 있는 비밀글은 계속 보호됩니다.';
    },
  },
  {
    key: 'rcmdtnUseYn', label: '추천 받기', format: shown(BOARD_SETTING_TEXT.rcmdtnUseYn),
    impact: (value) => (value === 'N' ? '새 추천만 막습니다. 쌓인 추천 수는 그대로이고, 각자 자기 추천은 거둘 수 있습니다.' : null),
  },
  {
    key: 'hstryMngYn', label: '수정 이력 남기기', format: shown(BOARD_SETTING_TEXT.hstryMngYn),
    impact: (value) => (value === 'Y'
      ? '앞으로 글을 고칠 때마다 고치기 전 제목과 본문이 남습니다. 작성자가 지우려고 고친 내용도 남습니다.'
      : '앞으로 고치는 글은 남기지 않습니다. 이미 남은 이력은 그대로이고, 작성자가 하나씩 지울 수 있습니다.'),
  },
];

export const DESIGNATION_PURPOSES: Readonly<Record<string, string>> = {
  NOTICE: '공지사항(업무 홈 공지 카드)',
  FAQ: helpCenterAvailable ? '자주 묻는 질문(공개 FAQ·도움말)' : '자주 묻는 질문(지식 허브)',
  TASK: '업무게시판(업무 홈 카드)',
  QNA: helpCenterAvailable ? '질의응답(도움말 1:1 문의·지식 허브)' : '질의응답(지식 허브)',
  WIKI: '위키(지식 허브 위키 탭)',
};

export const DESIGNATED_BOARD_NOT_PURGEABLE = 'B007';
export const MENU_RETURN_LABEL = '게시판 설정으로 돌아가기';

const PIN_LIMIT_GENERATED = BoardMasterUpdateRequestSchema.shape.upendFixUplmtNocs.unwrap();
const PIN_DAYS_GENERATED = BoardMasterUpdateRequestSchema.shape.upendFixBscDayCnt.unwrap();
export const PIN_LIMIT_RANGE = generatedRange(PIN_LIMIT_GENERATED);
export const PIN_DAYS_RANGE = generatedRange(PIN_DAYS_GENERATED);

export const settingsSchema = BoardMasterUpdateRequestSchema.pick({ bbsTtl: true, bbsExpln: true }).extend({
  bbsTtl: BoardMasterUpdateRequestSchema.shape.bbsTtl.trim().min(1, '게시판 명칭을 입력해 주세요.'),
  bbsExpln: BoardMasterUpdateRequestSchema.shape.bbsExpln.unwrap().trim().optional(),
  atchPsbltyFileQty: z.number({ message: '첨부 파일 수를 숫자로 입력해 주세요.' })
    .int('첨부 파일 수는 정수여야 합니다.')
    .min(0, '첨부 파일 수는 0 이상이어야 합니다.')
    .max(SERVER_MAX_FILES_PER_REQUEST, `서버는 한 번에 ${SERVER_MAX_FILES_PER_REQUEST}개까지 받습니다.`),
  // 0 은 게시판 상한 없음(서버 전역 상한만 적용)이다.
  atchPsbltyFileSzMb: z.number({ message: '파일당 크기를 숫자로 입력해 주세요.' })
    .min(0, '파일당 크기는 0 이상이어야 합니다.')
    .max(SERVER_MAX_FILE_SIZE_MB, `서버는 파일 하나당 ${formatMegabytes(SERVER_MAX_FILE_SIZE_MB)} 까지 받습니다.`),
  upendFixUplmtNocs: pinCountSchema({ subject: '상단 고정 상한은', object: '상단 고정 상한을' }, '건', PIN_LIMIT_GENERATED),
  upendFixBscDayCnt: pinCountSchema({ subject: '상단 고정 기본 일수는', object: '상단 고정 기본 일수를' }, '일', PIN_DAYS_GENERATED),
});

export const settingsLabels = {
  bbsTtl: '게시판 명칭',
  bbsExpln: '게시판 소개',
  atchPsbltyFileQty: '첨부 파일 수',
  atchPsbltyFileSzMb: '파일당 크기(MB)',
  upendFixUplmtNocs: '상단 고정 상한',
  upendFixBscDayCnt: '상단 고정 기본 일수',
};

export function baselineOf(detail: BoardMasterDetail): Record<FieldKey, string | number> {
  return {
    bbsTtl: detail.bbsTtl,
    bbsExpln: detail.bbsExpln ?? '',
    useYn: detail.useYn,
    ansYn: detail.ansYn ?? 'Y',
    stsfdgYn: detail.stsfdgYn ?? 'Y',
    fileAtchPsbltyYn: detail.fileAtchPsbltyYn,
    atchPsbltyFileQty: detail.atchPsbltyFileQty,
    atchPsbltyFileSz: detail.atchPsbltyFileSz ?? 0,
    rsvtPstgPsbltyYn: detail.rsvtPstgPsbltyYn === 'Y' ? 'Y' : 'N',
    upendFixPsbltyYn: detail.upendFixPsbltyYn === 'Y' ? 'Y' : 'N',
    upendFixUplmtNocs: detail.upendFixUplmtNocs,
    upendFixBscDayCnt: detail.upendFixBscDayCnt,
    prvtPstPlcyCd: toPrivatePostPolicy(detail.prvtPstPlcyCd),
    rcmdtnUseYn: detail.rcmdtnUseYn === 'N' ? 'N' : 'Y',
    hstryMngYn: detail.hstryMngYn === 'Y' ? 'Y' : 'N',
  };
}

export function menuExposureText(exposure: MenuExposure): string {
  switch (exposure.kind) {
    case 'inactive': return '비활성 메뉴';
    case 'hidden': return '활성 · 어느 그룹에도 보이지 않음';
    case 'admin-only': return `활성 · 관리자 그룹만: ${exposure.groups.join(', ')}`;
    case 'general': return `활성 · 일반 그룹 표시: ${exposure.groups.join(', ')}`;
    case 'no-permission': return '활성 · 보이는 그룹은 확인 권한 없음';
    case 'unknown': return '활성 · 보이는 그룹은 확인 불가';
  }
}

export function menuLinksUnavailable(links: BoardMenuLinks | null): string | null {
  if (links === null) return '연결 메뉴를 확인하는 중…';
  if (links.status === 'no-permission') return '메뉴 원장을 볼 권한(MENU_READ)이 없어 연결 메뉴를 확인할 수 없습니다.';
  if (links.status === 'unknown') return '메뉴 원장을 불러오지 못해 연결 메뉴를 확인할 수 없습니다. 메뉴·접근 탭에서 다시 확인하세요.';
  return null;
}
