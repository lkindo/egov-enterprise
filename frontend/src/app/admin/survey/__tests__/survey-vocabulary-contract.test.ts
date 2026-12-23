/**
 * 설문 허브 어휘 계약 — 한 화면에서 '설문'이 두 엔티티를 가리키지 않는다.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 설문 허브 한 화면에 **서로 다른 두 표**의 수치와 목록이 동시에 있었다.
 *
 *   - 헤더 수치·MetricCard  → `surveyAdminService.getSurveyList` → `tb_srvy`(설문지)
 *   - '설문 관리' 탭의 목록  → `getPollList` → `tb_onln_poll_manage`(여론조사)
 *   - '신규 설문 등록' 버튼  → 목적지가 h1 '만족도 설문 등록'으로 **여론조사**를 만든다
 *
 * 셋 다 '설문'이라고 불렸다. 관리자가 "등록된 설문 3건" 을 읽고 바로 아래에서 12행을 봐도
 * 두 숫자를 맞출 방법이 없다 — 어느 쪽이 틀렸는지 화면이 알려 주지 않기 때문이다.
 * 문항·템플릿·응답자 탭은 `tb_srvy` 를 다루므로, 헤더 수치와 그 세 탭이 한 축이고
 * 관리 탭과 등록 버튼이 다른 축이다.
 *
 * 값을 한쪽으로 통일하면 다른 축의 정보가 화면에서 사라진다. 그래서 **값이 아니라 이름**을
 * 구분했다. 이 계약은 그 구분이 되돌아가지 않게 고정한다.
 *
 * '여론조사' 는 새로 지어낸 말이 아니라 저장소가 이미 쓰는 말이다
 * (`/admin/survey/polls/participate` 의 '여론조사 센터', `lib/poll-status.ts` 주석,
 * `proxy.ts` 의 USER_ACCESSIBLE_ADMIN_PATHS 주석).
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '..', '..', '..');

const read = (relative: string) => fs.readFileSync(path.join(APP, relative), 'utf8');

/** 주석 안의 문자열을 세면 "주석만 남기면 통과"가 되어 계약이 무력해진다. */
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ').replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ');

const hub = stripComments(read('admin/survey/hub/SurveyHubClient.tsx'));
const manage = stripComments(read('admin/survey/manage/SurveyManageClient.tsx'));
/*
  [2026-08-28] 허브가 embed 하는 **자식들까지** 계약에 넣는다.

  종전 계약은 hub 와 manage 두 파일만 읽었다. 그래서 허브 문구를 '설문지/여론조사'로
  갈라 놓고도, 허브가 embed 하는 stats 자식이 poll 을 '설문'이라 부르며 두 번째 총계
  ('등록된 설문 M건')를 그대로 그렸다 — 한 화면에 '등록된 설문지 N건'(tb_srvy)과
  '등록된 설문 M건'(poll)이 동시에 뜨고 값이 달랐다. 원 지적의 핵심 사용자 영향이
  계약 사각에서 그대로 재현되고 있었다.
*/
const stats = stripComments(read('admin/survey/stats/SurveyStatsClient.tsx'));
const detail = stripComments(read('admin/survey/manage/[id]/SurveyManageDetailClient.tsx'));
const pollTypes = stripComments(read('../types/business/poll.ts'));

describe('설문 허브: 수치와 목록이 서로 다른 표라는 사실이 이름에 드러난다', () => {
  it('헤더 수치와 카드는 그 값의 출처(tb_srvy)를 이름으로 말한다', () => {
    // 이 두 곳만 surveyAdminService.getSurveyList 를 읽는다.
    expect(hub).toContain('등록된 설문지');
    expect(hub).not.toMatch(/등록된 설문(?!지)/);
  });

  it('등록 진입점은 목록의 모달 하나이며 퇴역한 전용 등록 라우트로 보내지 않는다', () => {
    /*
      [2026-09-12 §A3-1] `/admin/survey/manage/create` 는 목록으로 보내는 page-redirect 가 됐고
      `/admin/survey/manage` 는 next.config 가 다시 이 허브로 되돌린다. 그래서 허브에서 그 경로를
      push 하면 **제자리로 돌아올 뿐 등록 폼이 열리지 않는다** — 실제로 그렇게 회귀했다(G10 죽은
      어포던스). 등록은 manage 탭이 embed 하는 목록의 모달이 단독으로 소유한다.
    */
    expect(hub, '허브가 퇴역한 전용 등록 라우트로 보냅니다').not.toContain('/admin/survey/manage/create');
    expect(hub, 'manage 탭이 목록을 embed 하지 않습니다').toContain('<SurveyManageClient embedded />');
    expect(manage, '목록이 등록 모달을 소유하지 않습니다').toContain('<SurveyFormDialog');
    expect(manage).toContain('여론조사 등록');
    // 등록이 만드는 것이 네 단계 만족도 조사라는 사실은 허브 설명이 계속 말해야 한다.
    expect(hub).toContain('네 단계 만족도 응답');
    expect(hub).not.toContain('고정되며');
    expect(hub).toContain('href="/survey/stats"');
    expect(hub).toContain('여론조사 관리');
    // 같은 화면에서 poll 축을 다시 '설문'으로 부르면 구분이 무너진다.
    expect(hub).not.toContain('신규 설문 등록');
  });

  it('수치의 출처가 여전히 tb_srvy 다 — 출처가 바뀌면 라벨도 함께 바꿔야 한다', () => {
    /*
     * 라벨만 고정하고 출처를 놓치면, 나중에 누군가 수치를 poll 쪽으로 갈아끼웠을 때
     * '등록된 설문지' 라는 이름이 다시 거짓이 된다.
     */
    expect(hub).toContain('surveyAdminService.getSurveyList');
  });

  it('허브에 embed 되는 목록 화면도 같은 이름을 쓴다 — 탭과 패널 제목이 어긋나면 안 된다', () => {
    expect(manage).toContain('여론조사 관리');
    expect(manage).toContain('getPollList');
  });

  /**
   * embed 되는 자식이 두 번째 총계를 '설문'으로 그리지 않는다.
   *
   * 값을 한쪽으로 통일하면 다른 축의 정보가 사라지므로, 구분은 **값이 아니라 이름**으로
   * 한다(이 파일 머리말). 그 규율은 허브뿐 아니라 같은 화면에 붙는 자식에도 적용돼야 한다.
   */
  it('통계 자식은 poll 축을 여론조사라고 부른다', () => {
    expect(stats).toContain('getPollList');
    expect(stats).toContain('여론조사 통계');
    expect(stats).toContain('등록된 여론조사');
    // 같은 화면에 '등록된 설문(지)' 총계가 두 개 뜨면 관리자가 두 숫자를 맞출 수 없다.
    expect(stats).not.toMatch(/등록된 설문(?!지)/);
  });

  it('poll 축 자식 어디에도 poll 을 "설문"으로 부르는 화면 문구가 없다', () => {
    /*
     * 파일 단위 전수 검사다. 개별 문자열만 금지하면 다음 문구가 그대로 들어온다 —
     * 실제로 허브만 고친 뒤 자식 두 개가 '설문 주제'·'설문 명칭'·'설문 등록'으로 남아 있었다.
     * breadcrumb 의 '설문관리' 는 메뉴 상위 노드 이름이라 대상이 아니다.
     */
    for (const source of [stats, manage]) {
      const hits = [...source.matchAll(/'[^']*설문[^']*'|"[^"]*설문[^"]*"/g)]
        .map((match) => match[0])
        .filter((text) => !text.includes('설문관리') && !text.includes('설문지'));
      expect(hits).toEqual([]);
    }
  });
});

/** 집계는 읽기 응답에만 두고, 선택지 수정은 상세에서 연 수정 창에 한정한다. */
describe('여론조사 선택지', () => {
  it('조회 응답 타입이 선택지를 선언한다 — 선언이 없으면 화면이 존재를 모른다', () => {
    expect(pollTypes).toContain('OnlinePollManageDetailVO');
    expect(pollTypes).toMatch(/OnlinePollManageDetailVO[\s\S]{0,200}pollArticles/);
  });

  it('쓰기 VO 에는 선택지가 없다 — 폼 state 를 spread 해도 저장 경로로 새지 않는다', () => {
    const writeVo = pollTypes.match(/export interface OnlinePollManageVO \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(writeVo).not.toContain('pollArticles');
  });

  it('상세 화면이 선택지를 보여 준다', () => {
    expect(detail).toContain('응답 선택지');
    expect(detail).toContain('pollArticles');
  });

  it('상세에서 응답 전 편집 범위를 안내하고 수정 창에 집계가 포함된 원본을 전달한다', () => {
    expect(stripComments(read('admin/survey/manage/SurveyFormDialog.tsx')))
      .toContain('기본 응답 선택지는 매우 만족·만족·보통·불만족입니다. 등록 후 첫 응답 전까지 상세 화면에서 변경할 수 있습니다.');
    expect(detail).toContain('첫 응답 전까지');
    expect(detail).toContain('pollArticles: editing.pollArticles');
  });
});
