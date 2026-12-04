import * as z from 'zod';
import { Layout, Rocket, Settings2 } from 'lucide-react';
import { BoardMasterDtoSchema } from '@/types/generated-zod';
import { SERVER_MAX_FILES_PER_REQUEST, SERVER_MAX_FILE_SIZE_MB, formatMegabytes } from '@/lib/attachments/server-upload-limits';
import { generatedRange, pinCountSchema } from '../../master/board-pin-count';
import { BYTES_PER_MB } from './board-maker-model';

export const BOARD_MAKER_STEPS = [
  { id: 1, title: '용도·기본정보', description: '용도를 고르고 게시판의 이름과 소개를 입력하세요', icon: Settings2 },
  { id: 2, title: '화면·기능', description: '화면 유형과 댓글·만족도·첨부를 정하세요', icon: Layout },
  { id: 3, title: '최종 확인', description: '만들 설정과 만든 직후의 상태를 확인하세요', icon: Rocket },
];

// 상단 고정 상한·기본 일수의 범위는 생성 스키마(서버 @Min·@Max)에서 온다.
const PIN_LIMIT_GENERATED = BoardMasterDtoSchema.shape.upendFixUplmtNocs.unwrap();
const PIN_DAYS_GENERATED = BoardMasterDtoSchema.shape.upendFixBscDayCnt.unwrap();
export const PIN_LIMIT_RANGE = generatedRange(PIN_LIMIT_GENERATED);
export const PIN_DAYS_RANGE = generatedRange(PIN_DAYS_GENERATED);

export const boardMakerFormSchema = BoardMasterDtoSchema.extend({
  bbsTtl: BoardMasterDtoSchema.shape.bbsTtl
    .trim()
    .min(2, '게시판 명칭을 2자 이상 입력해 주세요.')
    .max(100, '게시판 명칭은 최대 100자까지 입력할 수 있습니다.'),
  bbsExpln: BoardMasterDtoSchema.shape.bbsExpln
    .unwrap()
    .trim()
    .max(4000, '게시판 소개는 최대 4,000자까지 입력할 수 있습니다.'),
  atchPsbltyFileQty: z.number({ message: '첨부 파일 수를 숫자로 입력해 주세요.' })
    .int('첨부 파일 수는 정수여야 합니다.')
    .min(0, '첨부 파일 수는 0 이상이어야 합니다.')
    .max(SERVER_MAX_FILES_PER_REQUEST, `서버는 한 번에 ${SERVER_MAX_FILES_PER_REQUEST}개까지 받습니다.`),
  // 0 은 게시판 상한 없음(서버 전역 상한만 적용)이다.
  atchPsbltyFileSz: z.number({ message: '파일당 크기를 숫자로 입력해 주세요.' })
    .int('첨부 가능 파일 크기는 정수여야 합니다.')
    .min(0, '파일당 크기는 0 이상이어야 합니다.')
    .max(SERVER_MAX_FILE_SIZE_MB * BYTES_PER_MB, `서버는 파일 하나당 ${formatMegabytes(SERVER_MAX_FILE_SIZE_MB)} 까지 받습니다.`),
  tmpltId: BoardMasterDtoSchema.shape.tmpltId,
  upendFixUplmtNocs: pinCountSchema({ subject: '상단 고정 상한은', object: '상단 고정 상한을' }, '건', PIN_LIMIT_GENERATED).optional(),
  upendFixBscDayCnt: pinCountSchema({ subject: '상단 고정 기본 일수는', object: '상단 고정 기본 일수를' }, '일', PIN_DAYS_GENERATED).optional(),
  cmntySn: z.string().optional(),
});

export type BoardMakerFormValues = z.infer<typeof boardMakerFormSchema>;
