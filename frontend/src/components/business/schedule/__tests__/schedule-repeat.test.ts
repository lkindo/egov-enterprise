import { describe, expect, it } from 'vitest';
import { REPEAT_LIMIT, defaultLastYmd, lastAllowedYmd, repeatDates, repeatDays, repeatProblem, summarizeDates, type RepeatRule } from '../schedule-repeat';

const rule = (unit: RepeatRule['unit'], every: number, days: string, lastYmd: string): RepeatRule =>
  ({ unit, every, days: days ? days.split(' ') : [], lastYmd });

describe('반복 일정의 날짜', () => {
  // 서버(ScheduleRepeatTest)와 같은 보기다. 다르면 미리 보인 날짜와 저장된 날짜가 어긋난다.
  it.each([
    ['DAY', 1, '', '20261230', '20270102', '20261230 20261231 20270101 20270102'],
    ['DAY', 3, '', '20261230', '20270105', '20261230 20270102 20270105'],
    ['WEEK', 1, 'MONDAY', '20261228', '20270111', '20261228 20270104 20270111'],
    ['WEEK', 1, 'FRIDAY MONDAY', '20270101', '20270109', '20270101 20270104 20270108'],
    ['WEEK', 2, 'SUNDAY MONDAY', '20270103', '20270131', '20270103 20270111 20270117 20270125 20270131'],
    ['MONTH', 1, '', '20261215', '20270314', '20261215 20270115 20270215'],
    ['MONTH', 1, '', '20261231', '20270531', '20261231 20270131 20270331 20270531'],
    ['MONTH', 2, '', '20280229', '20280829', '20280229 20280429 20280629 20280829'],
    ['MONTH', 12, '', '20280229', '20290228', '20280229'],
  ] as const)('%s %s마다 %s, %s부터 %s까지', (unit, every, days, first, last, expected) => {
    expect(repeatDates(rule(unit, every, days, last), first)).toEqual(expected.split(' '));
  });

  it('매주 반복에는 시작일의 요일이 늘 들어가고 월요일부터 놓인다', () => {
    expect(repeatDays(['FRIDAY', 'TUESDAY'], '20261228')).toEqual(['MONDAY', 'TUESDAY', 'FRIDAY']);
    expect(repeatDates(rule('WEEK', 1, 'TUESDAY', '20270104'), '20261228')).toEqual(['20261228', '20261229', '20270104']);
  });

  it('상한을 넘으면 하나 더 세고 멈춘다', () => {
    expect(repeatDates(rule('DAY', 1, '', '20271231'), '20270101')).toHaveLength(REPEAT_LIMIT + 1);
  });

  it.each([
    ['', '반복을 끝내는 날을 선택하세요.'],
    ['20261227', '반복을 끝내는 날은 시작일부터 1년 안에서 고르세요.'],
    ['20271229', '반복을 끝내는 날은 시작일부터 1년 안에서 고르세요.'],
    ['20261228', '끝내는 날까지 되풀이되는 날이 없습니다. 끝내는 날을 늦춰 주세요.'],
    ['20270407', '반복은 한 번에 100회까지 등록할 수 있습니다. 끝내는 날을 당겨 주세요.'],
    ['20270406', null],
  ])('끝내는 날이 %s 이면 이유는 %s 다', (lastYmd, problem) => {
    expect(repeatProblem(rule('DAY', 1, '', lastYmd), '20261228')).toBe(problem);
  });

  it('끝내는 날은 1년까지이고, 윤년의 2월 29일은 이듬해 2월 28일까지다', () => {
    expect(lastAllowedYmd('20261228')).toBe('20271228');
    expect(lastAllowedYmd('20280229')).toBe('20290228');
    expect(defaultLastYmd('WEEK', '20261228')).toBe('20270328');
  });

  it.each([
    ['DAY', '20270131', '20270228'],
    ['DAY', '20280131', '20280229'],
    ['WEEK', '20261130', '20270228'],
    ['MONTH', '20260831', '20270228'],
    ['MONTH', '20260731', '20270131'],
  ] as const)('%s 반복의 기본 종료일은 시작일 %s에서 %s로 맞춘다', (unit, first, expected) => {
    expect(defaultLastYmd(unit, first)).toBe(expected);
  });

  it('날짜가 많으면 앞의 셋만 적고 나머지는 수로 적는다', () => {
    expect(summarizeDates(['20261228', '20270104'])).toBe('2026-12-28 (월), 2027-01-04 (월)');
    expect(summarizeDates(['20261228', '20270104', '20270111', '20270118'])).toBe('2026-12-28 (월), 2027-01-04 (월), 2027-01-11 (월) 외 1건');
  });
});
