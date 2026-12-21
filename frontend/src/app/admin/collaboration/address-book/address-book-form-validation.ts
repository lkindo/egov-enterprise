import { z } from 'zod';

import {
  AddressBookDtoSchema,
  AddressBookUserDtoSchema,
} from '@/types/generated-zod';
import type { NameCard } from '@/types/business/addressbook';

const addressBookNameSchema = AddressBookDtoSchema.shape.adbkNm
  .trim()
  .min(1, '주소록 명칭을 입력해 주세요.')
  .max(200, '주소록 명칭은 최대 200자까지 입력할 수 있습니다.');

const releaseScopeSchema = AddressBookDtoSchema.shape.rlsScopeCd
  .trim()
  .min(1, '공개 범위 설정을 확인해 주세요.');

/**
 * 백엔드 연락처 길이는 구분자를 제외한 11자리다. 입력 단계에서는 하이픈/공백을 허용하되,
 * generated AddressBookUserDto의 max(11)과 숫자 형식을 적용하기 전에 정규화한다.
 */
const memberPhoneSchema = z.preprocess(
  (value) => typeof value === 'string' ? value.replace(/[-\s]/g, '') : value,
  AddressBookUserDtoSchema.shape.mblTelno
    .unwrap()
    .trim()
    .regex(/^\d*$/, '휴대전화는 숫자와 구분용 하이픈만 입력해 주세요.'),
);

/**
 * 구성원 성명.
 *
 * 종전에는 이 입력 자체가 없었고, 등록 화면이 **주소록 명칭을 구성원 성명으로 복제 저장**했다
 * (`nm: validated.adbkNm`). 그래서 '영업팀 연락처' 라는 주소록을 만들면 구성원 이름도
 * '영업팀 연락처' 가 됐다 — 상세 표의 '성명' 열이 사람 이름이 아니라 주소록 제목이었다.
 */
const memberNameSchema = AddressBookUserDtoSchema.shape.nm
  .unwrap()
  .trim()
  .min(1, '구성원 성명을 입력해 주세요.')
  .max(100, '구성원 성명은 최대 100자까지 입력할 수 있습니다.');

const memberEmailSchema = AddressBookUserDtoSchema.shape.emlAddr
  .unwrap()
  .trim()
  .refine(
    (value) => value.length === 0 || /^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/.test(value),
    '이메일 형식을 확인해 주세요.',
  );

export const addressBookCreateFormSchema = AddressBookDtoSchema.pick({
  adbkNm: true,
  rlsScopeCd: true,
}).extend({
  adbkNm: addressBookNameSchema,
  rlsScopeCd: releaseScopeSchema,
  nm: memberNameSchema,
  telNo: memberPhoneSchema,
  email: memberEmailSchema,
});

export const addressBookEditFormSchema = AddressBookDtoSchema.pick({
  adbkNm: true,
  rlsScopeCd: true,
}).extend({
  adbkNm: addressBookNameSchema,
  rlsScopeCd: releaseScopeSchema,
});

export const addressBookCreateValidationLabels = {
  adbkNm: '주소록 명칭',
  nm: '구성원 성명',
  email: '이메일',
  rlsScopeCd: '공개 범위',
  telNo: '휴대전화',
};

export const addressBookEditValidationLabels = {
  adbkNm: '주소록 명칭',
  rlsScopeCd: '공개 범위',
};

const createFieldAliases: Record<string, string> = {
  'adbkMan.0.nm': 'nm',
  'adbkMan[0].nm': 'nm',
  'adbkMan.0.emlAddr': 'email',
  'adbkMan.0.mblTelno': 'telNo',
  'adbkMan[0].emlAddr': 'email',
  'adbkMan[0].mblTelno': 'telNo',
  emlAddr: 'email',
  mblTelno: 'telNo',
};

/** 서버의 nested DTO field path를 이 화면의 편집 가능한 field name으로 귀속한다. */
export function mapAddressBookCreateFieldErrors(errors: Record<string, string>) {
  const mapped: Record<string, string> = {};
  for (const [field, message] of Object.entries(errors)) {
    const target = createFieldAliases[field] ?? field;
    if (!(target in mapped)) mapped[target] = message;
  }
  return mapped;
}

/**
 * 구성원 추가·수정 폼(2026-09-26 DIP B5 F8). 등록 폼의 구성원 규칙과 같다 — 성명 필수, 휴대전화는 숫자(하이픈 허용),
 * 이메일은 형식만 본다.
 */
export const addressBookMemberFormSchema = AddressBookUserDtoSchema.pick({ nm: true }).extend({
  nm: memberNameSchema,
  telNo: memberPhoneSchema,
  email: memberEmailSchema,
});

export const addressBookMemberValidationLabels = {
  nm: '성명',
  telNo: '휴대전화',
  email: '이메일',
};

/** 서버는 구성원 목록 전체를 검증하므로 오류 경로에 번호가 붙는다(adbkMan[3].emlAddr). 편집 중인 입력으로 모은다. */
export function mapAddressBookMemberFieldErrors(errors: Record<string, string>) {
  const mapped: Record<string, string> = {};
  for (const [field, message] of Object.entries(errors)) {
    const leaf = field.replace(/^adbkMan(?:\[\d+\]|\.\d+)\./, '');
    const target = leaf === 'emlAddr' ? 'email' : leaf === 'mblTelno' ? 'telNo' : leaf;
    if (!(target in mapped)) mapped[target] = message;
  }
  return mapped;
}

type NullableMemberFields = {
  [K in keyof NameCard]?: NameCard[K] | null;
};

/**
 * 구성원 목록 PUT 에 싣는 한 줄. 서버는 목록에 없는 구성원을 지우고 번호가 있는 구성원을 고치므로, 이 화면이 묻지 않는
 * 집 전화·사무실 전화·팩스도 조회한 값 그대로 되돌려 보낸다. 연결된 사용자(userId)는 서버 소유라 싣지 않으며,
 * 응답의 null 필드는 요청 계약(요청 스키마는 non-nullable)에 맞춰 undefined 로 정규화한다.
 */
export function toMemberRequest(member: NullableMemberFields): NameCard {
  return {
    adbkMbrSn: member.adbkMbrSn ?? undefined,
    nm: member.nm ?? undefined,
    emlAddr: member.emlAddr ?? undefined,
    homeTelno: member.homeTelno ?? undefined,
    mblTelno: member.mblTelno ?? undefined,
    ofcTelno: member.ofcTelno ?? undefined,
    faxNo: member.faxNo ?? undefined,
  };
}
