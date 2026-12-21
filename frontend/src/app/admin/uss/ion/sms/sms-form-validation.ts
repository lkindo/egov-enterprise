import { z } from 'zod';
import { SmsDtoSchema, SmsRecptnDtoSchema } from '@/types/generated-zod';

/**
 * 문자 발송 폼 스키마 — 문자 기능 소유. 문자 발송 관리 화면이 쓰며 기능과 함께 투영되도록 문자 디렉터리에 둔다.
 */

// 화면은 수신 번호 하나를 입력받고 API 경계에서 recipients[] 로 승격한다. 서버 응답/검색 필드와
// recipients 자체를 폼 상태에 섞지 않도록 생성 요청의 두 본문 필드만 선택한다.
export const smsRecipientNumberSchema = z.string()
  .trim()
  .min(1, '수신 번호를 입력해 주세요.')
  .max(13, '하이픈을 포함한 수신 번호는 최대 13자까지 입력할 수 있습니다.')
  .regex(/^[0-9-]+$/, '수신 번호는 숫자와 하이픈만 입력해 주세요.')
  .transform(value => value.replace(/-/g, ''))
  .pipe(SmsRecptnDtoSchema.shape.rcptnTelno.unwrap());

// 작성 화면의 입력 한도와 발송 업체가 단문·장문을 나누는 바이트 기준은 별개다.
export const SMS_COMPOSE_MAX_LENGTH = 80;

export const smsSchema = SmsDtoSchema.pick({ sndngTelno: true, sndngCn: true }).extend({
  sndngTelno: z.string()
    .trim()
    .min(1, '발신 번호를 입력해 주세요.')
    .max(13, '발신 번호는 최대 13자까지 입력할 수 있습니다.')
    .regex(/^[0-9-]+$/, '발신 번호는 숫자와 하이픈만 입력해 주세요.')
    .pipe(SmsDtoSchema.shape.sndngTelno),
  rcptnTelno: smsRecipientNumberSchema,
  sndngCn: z.string()
    .trim()
    .min(1, '메시지 내용을 입력해 주세요.')
    .max(SMS_COMPOSE_MAX_LENGTH, `메시지 내용은 최대 ${SMS_COMPOSE_MAX_LENGTH}자까지 입력할 수 있습니다.`)
    .pipe(SmsDtoSchema.shape.sndngCn),
});
