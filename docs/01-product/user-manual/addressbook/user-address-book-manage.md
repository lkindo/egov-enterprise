---
audience: user
workflow: user-address-book-manage
title: 개인 주소록 및 구성원 연락처 관리
order: 350
routes:
  - /admin/collaboration/address-book
  - /admin/collaboration/address-book/insert-address-book
  - /admin/collaboration/address-book/select-address-book-list
  - /admin/collaboration/address-book/select-address-book-detail/[id]
---

## 1. 업무 개요 및 적용 범위

이 안내는 **통합 주소록 관리**(`/admin/collaboration/address-book/select-address-book-list`)와 **주소록 상세**(`/admin/collaboration/address-book/select-address-book-detail/[id]`)에서 개인 연락처 목록과 구성원을 등록·수정·삭제하고 메일·문자 수신자 피커에서 재사용하는 절차를 설명합니다.

- **대상 사용자**: 로그인한 일반 사용자 및 관리자
- **적용 구성**: `주소록(addressbook)` 선택 모듈
- **선행 조건**: `ADBK_READ`, `ADBK_CREATE`, `ADBK_UPDATE`, `ADBK_DELETE`(기본 `ROLE_USER`, `ROLE_ADMIN`, `ROLE_SYSTEM` 배정). 공유 주소록·부서 주소록 UI는 없으며 모든 주소록은 본인 전용(`rlsScopeCd='G'` 숨김 고정)입니다.

## 2. 메뉴 및 화면 진입

| 메뉴 경로 | URL | 설명 |
|---|---|---|
| `소통·지식 > 메시지·연락처 > 주소록` | `/admin/collaboration/address-book` | 목록 화면으로 리다이렉트됩니다. |
| (직접 진입 리다이렉트) | `/admin/collaboration/address-book/insert-address-book` | 목록 화면으로 리다이렉트됩니다. |
| 목록 전용 | `/admin/collaboration/address-book/select-address-book-list` | 개인 주소록 조회·등록·삭제·현재 페이지 CSV 내보내기 |
| 상세 전용 | `/admin/collaboration/address-book/select-address-book-detail/[id]` | 주소록 명칭 수정 및 구성원 추가·수정·삭제 |

협업 허브 헤더의 `주소록 관리` 바로가기에서도 목록 화면으로 이동할 수 있습니다.

## 3. 업무 흐름 및 상태

| 작업 | 수행 주체/권한 | API 및 저장 방식 | 주요 제약 |
|---|---|---|---|
| 주소록 등록 | `ADBK_CREATE` | `POST /api/v1/address-books` (`201`) | 주소록 1건과 최초 구성원 1명을 함께 등록합니다. |
| 목록 조회 | `ADBK_READ` | `GET /api/v1/address-books` (`200`) | 본인(`wrterId`) 목록만 `adbkSn DESC` 순으로 조회됩니다. |
| 상세 조회 | 작성자 또는 `ADBK_READ_ALL` | `GET /api/v1/address-books/{adbkSn}` (`200`) | 64자리 `editToken` 스냅샷을 함께 반환합니다. |
| 명칭·구성원 수정 | 작성자 또는 `ADBK_UPDATE_ALL` | `PUT /api/v1/address-books/{adbkSn}` (`200`) | 비관적 잠금 + `editToken` 불일치 시 `409 C013` 충돌을 반환합니다. |
| 주소록 삭제 | 작성자 또는 `ADBK_DELETE_ALL` | `DELETE /api/v1/address-books/{adbkSn}` (`200`) | 주소록은 논리 삭제(`useYn='N'`), 구성원 제외 저장은 물리 삭제됩니다. |

사용자 계정 삭제 시 해당 `wrterId`의 주소록과 구성원 행은 물리 삭제됩니다.

## 4. 화면 구성 및 기능

### 4.1 통합 주소록 관리 목록

<!-- shot: addressbook-list -->

**그림 AB-1. 통합 주소록 관리 목록 화면**

| 번호 | 화면 요소 | 동작 및 설명 | 노출 조건 |
|---|---|---|---|
| ① | `주소록 명칭` 검색 | `#address-book-search`에 키워드를 넣고 **검색**을 누릅니다(`searchCnd='0'`). | 항상 |
| ② | **주소록 등록** | 주소록과 최초 구성원 1명을 함께 입력하는 등록 모달을 엽니다. | `ADBK_CREATE` |
| ③ | 주소록 목록 표 | `번호`, `주소록 명칭`(상세 링크), `등록일자`(`YYYY.MM.DD`), `관리`(삭제 아이콘) 열을 표시합니다. | 기본 `10`건/페이지 |

툴바의 엑셀 내보내기 버튼은 현재 페이지만 `address_book` CSV(`주소록 일련번호`, `주소록 명칭`, `등록일자`)로 내려받습니다.

### 4.2 주소록 등록 모달

<!-- shot: addressbook-create-modal -->

**그림 AB-2. 주소록 등록 모달**

- `주소록 명칭`(`#adbkNm`, 필수), `구성원 성명`(`#nm`, 필수), `전화번호`(`#telNo`, 선택), `이메일`(`#email`, 선택)을 입력한 뒤 **주소록 등록**을 누릅니다.
- 변경 내용을 저장하지 않고 닫으려 하면 미저장 확인 창이 열립니다.

### 4.3 주소록 상세 및 구성원 관리

<!-- shot: addressbook-detail -->

**그림 AB-3. 주소록 상세 및 구성원 목록 화면**

| 번호 | 화면 요소 | 동작 및 설명 | 노출 조건 |
|---|---|---|---|
| ① | `주소록 명칭`·**저장** | 명칭을 고친 뒤 하단 **저장**을 눌러야 반영됩니다. | `ADBK_UPDATE` |
| ② | **구성원 추가** | 구성원 추가 모달을 엽니다. 구성원 변경은 **저장** 없이 즉시 서버에 반영됩니다. | `ADBK_UPDATE` |
| ③ | 구성원 목록 표 | `성명`, `이메일`, `연락처`, `전화`(`tel:` 링크), `관리`(`수정`·`삭제`) 열을 표시합니다. | 항상 |

<!-- shot: addressbook-member-modal -->

**그림 AB-4. 주소록 구성원 추가·수정 모달**

- 모달에서 `성명`(`#member-nm`, 필수), `휴대전화`(`#member-telNo`, 선택), `이메일`(`#member-email`, 선택)을 편집합니다.
- 다른 탭이나 사용자가 먼저 수정해 `editToken`이 어긋나면 `"다른 변경과 충돌했습니다."` 알림과 함께 `최신 내용 확인`, `내 변경 취소하고 최신 내용 보기`, `최신 내용에 내 변경 반영` 버튼이 표시됩니다.

## 5. 단계별 업무 수행

1. **주소록 등록**: **주소록 등록**을 눌러 주소록 명칭과 첫 구성원 정보를 입력하고 **주소록 등록**을 클릭합니다.
2. **구성원 관리**: 목록에서 `주소록 명칭`을 눌러 상세로 이동한 뒤 **구성원 추가**, 행의 **수정** 또는 **삭제**로 연락처를 바로 갱신합니다.
3. **주소록 명칭 수정**: 상세 상단 `주소록 명칭`을 고치고 하단 **저장**을 누릅니다.
4. **메일·문자 연동**: 메일 작성 또는 문자 작성 화면의 `수신자 찾기 > 주소록` 탭에서 등록한 구성원을 선택합니다(이메일/전화번호가 없는 카드는 해당 채널에서 비활성화됩니다).

## 6. 입력 및 업무 제약

| 항목명 | 필수 | 형식·길이 | 기본값 | 수정 가능 조건 | 오류 메시지 | 해결 방법 |
|---|---|---|---|---|---|---|
| `주소록 명칭`(`adbkNm`) | 필수 | 공백 제외, Zod `1~100자`(HTML·DTO·DB `200자`) | 빈 값 | 작성자 / `ADBK_UPDATE_ALL` | 주소록 명칭을 입력하세요. | 100자 이내로 입력해 주세요. |
| `구성원 성명`(`nm`) | 필수 | `1~100자` | 빈 값 | 작성자 / `ADBK_UPDATE_ALL` | 성명을 입력하세요. | 100자 이내로 입력해 주세요. |
| `전화번호`/`휴대전화`(`mblTelno`) | 선택 | 하이픈·공백 제거 후 숫자 최대 `11자리` | 빈 값 | 작성자 / `ADBK_UPDATE_ALL` | — | UI는 HTML `maxLength=15`까지 입력 후 정규화하며, 직접 API 호출은 하이픈 없이 `11자` 이내로 보내 주세요. |
| `이메일`(`emlAddr`) | 선택 | 이메일 형식, 최대 `320자` | 빈 값 | 작성자 / `ADBK_UPDATE_ALL` | — | `name@example.com` 형식으로 입력해 주세요. |

- **[집전화·사무실전화·팩스 보존 / 제품 고정]** `homeTelno`, `ofcTelno`, `faxNo` 입력란은 UI에 없으며 수정 시 기존 값을 그대로 보존합니다.
- **[연동 조건 / 선택]** `mail`·`sms` 모듈이 있을 때 `ADBK_READ` 보유자에게 `주소록` 탭이 수신자 피커에 노출됩니다.

## 7. 처리 결과 및 후속 업무

- 등록·수정한 주소록은 **메일 작성**(`/admin/collaboration/mail-send`)과 **문자 메시지 발송 관리**(`/admin/uss/ion/sms`)의 수신자 피커에서 즉시 조회할 수 있습니다.
- 주소록을 삭제해도 이미 발송 접수된 메일·문자 이력은 유지됩니다.

## 8. 문제 해결 및 알려진 한계

### 8.1 자주 발생하는 오류 및 복구 방법

| 증상 | 원인 | 입력값 보존 | 재시도 가능 | 사용자 조치 | 관리자 문의 |
|---|---|---|---|---|---|
| `409 C013` 충돌 알림 | 다른 창에서 명칭·구성원을 먼저 저장 | 입력 유지 | 예 | `최신 내용 확인` 후 `내 변경 취소` 또는 `최신 내용에 내 변경 반영`을 선택해 주세요. | — |
| 직접 API `400`(전화번호 길이 초과) | 하이픈 포함 12~13자 전달 | — | 예 | 하이픈을 제거한 숫자 11자리 이내로 요청해 주세요. | — |
| `403` 상세·수정·삭제 거부 | 타인 소유 주소록 | — | — | 본인 주소록인지 확인해 주세요. | 권한 관리자 |

### 8.2 메뉴나 버튼이 안 보일 때

| 상황 | 확인 항목 |
|---|---|
| `주소록 등록`·`구성원 추가`·`저장` 버튼이 없음 | `ADBK_CREATE` 또는 `ADBK_UPDATE` 권한 보유 여부를 확인해 주세요. |
| `수신자 찾기`에 `주소록` 탭이 없음 | `ADBK_READ` 권한과 `addressbook` 모듈 포함 여부를 확인해 주세요. |

### 8.3 알려진 한계

- Zod `adbkNm` 상한이 `100자`인 반면 DB·DTO·HTML `maxLength`는 `200자`여서, API로 생성한 `101~200자` 주소록은 UI에서 다시 저장할 수 없습니다.
- `ADBK_READ_ALL` 관리자라도 목록 API는 본인 `wrterId`로만 조회되며 단건 ID 조회만 타인 열람이 허용됩니다. `rlsScopeCd`는 숨김 고정(`'G'`)이며 공유 주소록 UI는 없습니다.
- `AddressBookUserDto`의 Swagger 예시(`"010-1234-5678"` 등)가 `@Size(max=11)` 제약과 맞지 않으며, `등록` 모달(`전화번호`)과 `구성원` 모달(`휴대전화`) 라벨이 다릅니다.
- 표 정렬(`주소록 명칭`·`등록일자`)은 현재 페이지에서만 동작하며 서버는 항상 `adbkSn DESC`를 반환합니다.
- 백엔드 `DELETE`는 이미 삭제(`useYn='N'`)된 주소록에도 `200`을 반환하며, `GET /api/v1/address-books/user-selections`는 화면 소비처가 없습니다.
