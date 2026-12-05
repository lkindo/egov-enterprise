/**
 * 게시글 저장 요청 본문은 서버 계약 밖의 키를 싣지 않는다.
 *
 * ── 왜 이 계약이 필요한가 ──────────────────────────────────────────────────────
 * 백엔드는 `fail-on-unknown-properties: true` 다. 즉 요청 본문에 `BoardSaveRequest` 가 모르는
 * 키가 **하나라도** 들어가면 저장 전체가 400 으로 죽는다. 그런데 화면에서는 "게시글을 저장하지
 * 못했습니다. 잠시 후 다시 시도해 주세요" 라는 재시도 안내만 보이므로, 몇 번을 눌러도 절대
 * 성공하지 않는 상태와 일시적 장애가 사용자에게 똑같이 보인다.
 *
 * 실제로 이 축에서 두 번 사고가 났다.
 * - 2026-08-27: `noticeAt`·`secretAt` 이 zod strip 을 통과해 등록이 **항상** 400.
 * - 2026-08-28: 상세의 '답글' 버튼이 `parnts`·`replyYn` 을 실어 보내 답글 등록이 **항상** 400.
 *
 * 그래서 문자열 하나를 금지하는 대신 **결함의 부류**를 고정한다 — 요청 본문에 들어가는 키
 * 전체가 생성 계약의 키 집합에 속하는지 검사한다. 새 필드를 서버 계약 없이 추가하면 red 다.
 *
 * 게시판 소유 시험이다(Phase 2 10단계 10c-1) — 종전 위치(app/actions/__tests__)는 모든 구성에 남아, 게시판을 고르지 않은 생성물에서
 * 생성 계약에서 사라질 이름(BoardSaveRequestSchema)을 import 했다. 게시판 디렉터리로 옮겨 단독 선택에서는 게시판과 함께 빠진다.
 * 다만 core 시작 구성은 pack 제거 경로가 이 디렉터리의 시험을 남기고 저장 액션만 지운다(13a 에서 걷힌다). 그래서 대상 판정은 여전히
 * 투영 원장으로 한다 — 원장에 없는 부재는 그대로 실패한다.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { BoardSaveRequestSchema } from '@/types/generated-zod';
import { missingOutsideLedger, readInProjection } from '@/test-utils/projection';

const ACTION_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'actions', 'boardActions.ts');
const SOURCE_PATH = path.resolve(__dirname, '..', '..', '..', '..', '..', 'lib', 'board', 'board-article-submission.ts');
// 게시판을 고르지 않은 생성물(core 시작 구성 포함)에서는 저장 액션과 본문 조립 모듈이 투영으로 빠져 이 계약의 대상이 없다(원장으로 확인한다).
const PROJECTED_ACTION = readInProjection(ACTION_PATH);
const PROJECTED_SOURCE = readInProjection(SOURCE_PATH);
const SOURCE = PROJECTED_SOURCE ?? '';
const COMBINED_SOURCE = `${PROJECTED_ACTION ?? ''}\n${SOURCE}`;

/** 서버가 받아들이는 키 집합(생성 계약 원본). */
const SERVER_KEYS = new Set(Object.keys(BoardSaveRequestSchema.shape));

/**
 * 요청 본문에 실리는 키를 소스에서 뽑는다.
 *
 * 두 경로를 모두 본다 — 객체 리터럴 초기화와 사후 프로퍼티 대입. 후자를 빠뜨리면 '답글'
 * 결함(`articleData.replyYn = 'Y'`)이 그대로 통과한다.
 */
function payloadKeys(): string[] {
  const literal = SOURCE.match(/const articleData: BoardArticlePayload = \{([\s\S]*?)\n {2}\};/);
  expect(literal, 'articleData 리터럴을 찾지 못했다 — 계약이 vacuous 하게 통과한다').not.toBeNull();

  const fromLiteral = [...literal![1]!.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*[:,]/gm)].map((m) => m[1]!);
  const fromAssign = [...COMBINED_SOURCE.matchAll(/articleData\.([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1]!);
  return [...new Set([...fromLiteral, ...fromAssign])];
}

describe('게시글 저장 요청 본문 계약의 대상', () => {
  it('저장 액션은 남아 있거나 투영으로 빠졌다', () => {
    expect(missingOutsideLedger([ACTION_PATH, SOURCE_PATH])).toEqual([]);
  });
});

if (PROJECTED_SOURCE !== undefined) describe('게시글 저장 요청 본문 계약', () => {
  it('본문 키가 전부 서버 계약(BoardSaveRequest)에 있다', () => {
    const keys = payloadKeys();

    // 스캔이 조용히 0 에 수렴하면 이 게이트는 없는 것과 같다.
    expect(keys.length).toBeGreaterThanOrEqual(8);

    const unknown = keys.filter((key) => !SERVER_KEYS.has(key));
    expect(
      unknown,
      `서버가 모르는 키는 fail-on-unknown-properties 때문에 저장 전체를 400 으로 죽인다: ${unknown.join(', ')}`,
    ).toEqual([]);
  });

  it('[DIP B5 F9] 폐기된 게시글 비밀번호를 싣지 않는다 — 종전에는 1 을 채워 평문으로 쌓였다', () => {
    expect(payloadKeys()).not.toContain('pswd');
    expect(COMBINED_SOURCE).not.toMatch(/pswd\s*\|\|\s*'1'/);
    const client = readFileSync(path.resolve(__dirname, '..', 'insert-board-article', 'BoardRegistClient.tsx'), 'utf8');
    expect(client).not.toMatch(/pswd:\s*initialData\?\.pswd\s*\|\|\s*'1'/);
  });

  it('답글 전용 키를 다시 싣지 않는다', () => {
    // 이 두 키는 BoardSaveRequest 에 대응 필드가 없다 — 되살리려면 서버 계약이 먼저다.
    for (const key of ['replyYn', 'parnts']) {
      expect(SERVER_KEYS.has(key), `${key} 가 서버 계약에 생겼다면 이 검사를 갱신하라`).toBe(false);
      expect(payloadKeys(), `${key} 가 요청 본문에 다시 실렸다`).not.toContain(key);
    }
  });
});
