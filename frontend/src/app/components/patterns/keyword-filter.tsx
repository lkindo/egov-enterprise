'use client';

import React, { useId, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { FilterSelectFrame } from './filter-select';
import { ClearSearchButton, InlineSearchField } from './inline-search-field';

export interface KeywordFilterConditionOption {
  readonly value: string;
  readonly label: string;
}

export interface KeywordFilterSearchConditions {
  readonly value: string;
  readonly options: ReadonlyArray<KeywordFilterConditionOption>;
  readonly onChange: (value: string) => void;
  /** 검색 기준 선택 상자의 스크린 리더 라벨. 기본값은 `검색 기준`이다. */
  readonly ariaLabel?: string;
}

/**
 * A1 조회 조건의 공용 폼 — 기본 키워드 한 칸과 opt-in 하이브리드 슬림 바.
 *
 * 정본 스펙: docs/02-architecture/work-screen-grammar-catalog.md §5 A1 · §3 G2.
 *
 * 조건이 키워드 하나뿐인 화면이 다수라, 그 한 칸을 화면마다 다시 조립하면 라벨·버튼 문구·
 * Enter 동작이 화면마다 갈라진다(실측: 조회 조건 UI 가 화면별로 제각각인 것이 G2 미이행의
 * 실체였다). 단일 `<form role="search">` 를 이 함수 본문에 고정해 form-validation census
 * 키(`native-form:...#KeywordFilter[1]`)와 기존 소비 화면의 기본 DOM 을 그대로 유지한다.
 *
 * ⚠ 입력 중인 값은 즉시 조회하지 않는다 — 조회 시점은 `조회` 또는 Enter 다. 타이핑마다 서버를
 *   때리는 화면과 섞이면 "언제 결과가 바뀌는가"가 화면마다 달라진다. 디바운스가 필요한 화면은
 *   이 컴포넌트 대신 자체 폼을 쓴다.
 * ⚠ Radix Dialog/Modal/Popover 안에서는 `resetOnEscape` 를 켜지 않는다 — `defaultPrevented` 로
 *   일차 방어하지만, 모달 내부 Esc 는 모달 닫기 계약이 소유해야 한다.
 */
export interface KeywordFilterProps {
  /** 입력 라벨. 무엇으로 검색되는지 적는다(예: `제목·작성자`). */
  label: string;
  placeholder?: string;
  /** 추가 조건에 맞춘 폼 배치. */
  className?: string;
  /** 검색 대상이나 일치 방식에 추가 설명이 필요한 경우에만 지정한다. */
  searchHint?: string;
  /** 글 번호처럼 숫자만으로 의미를 구분하기 어려운 조건은 라벨을 계속 표시한다. */
  showLabel?: boolean;
  /** 입력 최대 길이(서버 파라미터 상한이 있는 화면만 지정). */
  maxLength?: number;
  /** 현재 적용된 검색어. 외부에서 초기화하면 입력값도 따라간다. */
  value: string;
  /** 외부 초기화 시 올리는 토큰. 적용 `value` 가 이미 `''` 인 상태에서도 미제출 초안을 지운다. */
  resetToken?: number;
  /** 외부 초점 복원(예: 0건 복구 막대 클릭 뒤 입력창 포커스)용 ref. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
  /** 조회 실행. 화면은 여기서 페이지를 1로 되돌린다. */
  onSearch: (keyword: string) => void;
  /** 조건 초기화. 미지정 시 빈 문자열로 조회한다. */
  onReset?: () => void;
  /** 라벨·버튼 우측에 덧붙일 추가 조건(기간·상태 등). */
  children?: React.ReactNode;
  /**
   * 검색 랜드마크의 이름. 한 화면에 조회 조건이 둘 이상이면 준다 — 이름 없는 search 랜드마크가 겹치면 axe
   * landmark-unique 위반이다(2026-10-24 패턴 갤러리 실측). 입력 라벨을 포함하지 않는 이름을 쓴다 — 포함하면 라벨로
   * 입력을 찾는 선택자(`getByLabel`)가 폼까지 함께 잡는다.
   */
  landmarkLabel?: string;
  /** opt-in: 검색창 앞쪽에 놓을 즉시 적용 세그먼트·토글 영역. */
  leading?: React.ReactNode;
  /** opt-in: 검색창과 결합된 검색 기준 선택 상자(`NativeSelect`). */
  searchConditions?: KeywordFilterSearchConditions;
  /** opt-in: 입력값이 있을 때 `검색어 지우기` X 버튼을 노출한다. */
  clearable?: boolean;
  /** opt-in: IME 조합 중이 아닌 Esc 로 조건 초기화를 실행한다(모달·팝오버 내부 사용 금지). */
  resetOnEscape?: boolean;
  /** opt-in: 적용되지 않은 변경이 있으면 `조회` 버튼 표식과 상태 배너를 노출한다. */
  showDraftNotice?: boolean;
  /** `showDraftNotice` 와 함께 쓰는 비-키워드 초안 변경 여부(`useFilterDraft().isDirty`). */
  isDirty?: boolean;
  /** opt-in: 접이식 상세 조건 영역. */
  advanced?: React.ReactNode;
  /** 접이식 상세 조건 버튼에 표기할 적용 건수. */
  advancedAppliedCount?: number;
  /** opt-in: 조회 바 하단에 놓을 보조 안내 문구. */
  footer?: React.ReactNode;
}

export function KeywordFilter({
  label,
  placeholder,
  className,
  searchHint,
  showLabel = false,
  maxLength,
  value,
  resetToken = 0,
  inputRef: externalInputRef,
  onSearch,
  onReset,
  children,
  landmarkLabel,
  leading,
  searchConditions,
  clearable = false,
  resetOnEscape = false,
  showDraftNotice = false,
  isDirty = false,
  advanced,
  advancedAppliedCount = 0,
  footer,
}: KeywordFilterProps) {
  const inputId = useId();
  const conditionSelectId = useId();
  const draftNoticeId = useId();
  const internalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? internalInputRef;
  const [draft, setDraft] = useState(value);
  const [appliedValue, setAppliedValue] = useState(value);
  const [appliedResetToken, setAppliedResetToken] = useState(resetToken);
  const [advancedOpen, setAdvancedOpen] = useState(advancedAppliedCount > 0);

  // 외부에서 조건이 바뀌거나(초기화·복귀) resetToken 이 올라가면 미제출 입력 초안도 맞춘다.
  // effect 가 아니라 렌더 중 조정이다 — effect 안 setState 는 적용된 값으로 한 번 그린 뒤
  // 다시 그리는 연쇄 렌더를 만든다(React 공식 "prop 이 바뀔 때 state 조정" 패턴).
  if (value !== appliedValue || resetToken !== appliedResetToken) {
    setAppliedValue(value);
    setAppliedResetToken(resetToken);
    setDraft(value);
  }

  const hasCustomRowLayout = Boolean(className)
    && leading === undefined
    && searchConditions === undefined
    && advanced === undefined
    && footer === undefined;
  const isHybrid =
    leading !== undefined
    || searchConditions !== undefined
    || advanced !== undefined
    || showDraftNotice
    || footer !== undefined;
  const canClear = clearable && draft.length > 0;
  const inlineSearch = !searchConditions && !showLabel;
  const rowAlignment = searchConditions || (inlineSearch && !children) ? 'items-center' : 'items-end';
  const effectiveDirty = Boolean(showDraftNotice && (draft.trim() !== value.trim() || isDirty));

  const handleReset = () => {
    setDraft('');
    if (onReset) onReset();
    else onSearch('');
  };

  const handleKeyDown = resetOnEscape
    ? (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (
          event.key === 'Escape'
          && !event.defaultPrevented
          && !event.nativeEvent.isComposing
          && event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          handleReset();
        }
      }
    : undefined;

  // 단일 <Input> 요소로 유지해 정규식 계약(ui-quality-baseline-runner-contract)이
  // 실제 모든 소비 경로가 공유하는 한 곳만 정확히 검사하게 한다.
  const inputElement = (
    <Input
      ref={inputRef}
      id={inputId}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={handleKeyDown}
      placeholder={placeholder ?? searchHint ?? label}
      aria-describedby={inlineSearch && searchHint ? `${inputId}-hint` : undefined}
      maxLength={maxLength}
      className={cn(
        !inlineSearch && 'h-[var(--control-h)] rounded-none border-0 bg-transparent px-2 shadow-none focus-visible:ring-0 focus-visible:-outline-offset-2',
        canClear && !inlineSearch && 'pr-9',
      )}
    />
  );

  const handleClear = () => {
    setDraft('');
    inputRef.current?.focus();
  };

  const fieldInput = clearable ? (
    <div className={cn('relative flex items-center', !inlineSearch && 'min-w-0 flex-1')}>
      {inputElement}
      {canClear && (
        <div className="absolute inset-y-0.5 right-0.5">
          <ClearSearchButton onClear={handleClear} />
        </div>
      )}
    </div>
  ) : inputElement;

  const submitActions = (
    <div className={cn('flex items-end', searchConditions ? 'gap-1.5' : 'gap-2')}>
      <Button
        type="submit"
        aria-describedby={effectiveDirty ? draftNoticeId : undefined}
        className={cn('px-2.5', effectiveDirty && 'gap-1.5')}
      >
        {effectiveDirty && (
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-warning ring-1 ring-primary-foreground"
          />
        )}
        조회
      </Button>
      <Button
        type="button"
        variant="outline"
        className="px-2.5"
        onClick={handleReset}
      >
        초기화
      </Button>
    </div>
  );

  const keywordControl = searchConditions ? (
    <div className="flex min-w-[min(16rem,100%)] flex-1 items-center overflow-hidden rounded-md border border-input bg-background shadow-xs focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]">
      <label htmlFor={conditionSelectId} className="sr-only">
        {searchConditions.ariaLabel ?? '검색 기준'}
      </label>
      <NativeSelect
        id={conditionSelectId}
        value={searchConditions.value}
        onChange={(event) => searchConditions.onChange(event.target.value)}
        className="h-[var(--control-h)] rounded-none border-0 border-r border-input bg-muted/60 px-2.5 max-sm:px-1 text-xs font-semibold shadow-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {searchConditions.options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </NativeSelect>
      <label htmlFor={inputId} className="sr-only">{label}</label>
      {fieldInput}
    </div>
  ) : showLabel ? (
    <FilterSelectFrame htmlFor={inputId} label={label} className="min-w-[min(15rem,100%)] flex-1">
      {fieldInput}
    </FilterSelectFrame>
  ) : (
    /* 하한은 입력을 단추와 다른 줄로 내리되 그릇 폭은 넘지 않는다. */
    <InlineSearchField
      inputId={inputId}
      label={label}
      hint={searchHint}
      onClear={canClear ? handleClear : undefined}
      className="min-w-[min(15rem,100%)] flex-1 has-[+[data-slot=period-filter]]:min-w-[min(14rem,100%)]"
    >
      {inputElement}
    </InlineSearchField>
  );

  return (
    <form
      // 조회 조건이다 — 저장할 변경이 아니므로 모달의 미저장 확인이 이 입력을 세지 않는다(useUnsavedCloseGuard).
      role="search"
      aria-label={landmarkLabel}
      className={cn(isHybrid ? 'flex flex-col gap-2' : 'flex flex-wrap items-end gap-2', !(isHybrid && hasCustomRowLayout) && className)}
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(draft.trim());
      }}
    >
      {isHybrid ? (
        <>
          {hasCustomRowLayout ? (
            <div className={cn('flex flex-wrap items-end gap-2', className)}>
              {keywordControl}
              {children}
              {submitActions}
            </div>
          ) : (
          <div className={cn('flex flex-wrap gap-2', rowAlignment)}>
            {leading}
            {/* 검색창과 단추가 함께 다음 줄로 넘어가되, 그보다 좁은 창에서는 묶음 안에서도 줄을 바꾼다. */}
            <div className={cn(
              'flex min-w-0 grow flex-wrap gap-2',
              rowAlignment,
              // 입력 하한과 실행 단추에 상세 조건 단추·적용 건수만큼 여유를 둔다.
              !advanced ? 'basis-[26rem]' : advancedAppliedCount > 0 ? 'basis-[35rem]' : 'basis-[33rem]',
            )}>
              {keywordControl}
              {children}
              {advanced && (
                <Button
                  type="button"
                  variant="outline"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className={cn(
                    'shrink-0 gap-1.5 px-2.5',
                    (advancedOpen || advancedAppliedCount > 0) && 'border-primary/50 bg-primary/10 font-bold text-foreground',
                  )}
                >
                  <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
                  상세 조건{advancedAppliedCount > 0 ? ` (${advancedAppliedCount})` : ''}
                  <ChevronDown
                    className={cn('size-3.5 shrink-0 transition-transform', advancedOpen && 'rotate-180')}
                    aria-hidden="true"
                  />
                </Button>
              )}
              {submitActions}
            </div>
          </div>
          )}

          {advanced && advancedOpen && (
            <div
              role="group"
              aria-label="상세 조회 조건"
              className="flex flex-wrap items-center gap-2 border-t border-dashed border-border pt-2"
            >
              {advanced}
            </div>
          )}

          {showDraftNotice && (
            /* live region 은 항상 마운트해 두고 내용만 채워야 스크린리더가 변경을 놓치지 않는다. */
            <p
              id={draftNoticeId}
              role="status"
              className={
                effectiveDirty
                  ? 'flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/15 px-2.5 py-1.5 text-xs font-medium text-foreground'
                  : 'sr-only'
              }
            >
              {effectiveDirty && (
                <>
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                  아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.
                </>
              )}
            </p>
          )}

          {footer}
        </>
      ) : (
        <>
          {keywordControl}
          {children}
          {submitActions}
        </>
      )}
    </form>
  );
}
