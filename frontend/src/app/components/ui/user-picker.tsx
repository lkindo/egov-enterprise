'use client';

import React, { useState, useCallback, useId, useLayoutEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
const StandardModal = dynamic(() => import('./standard-modal').then(mod => mod.StandardModal), { ssr: false });
import { userSearchService, type UserSearchResult } from '@/services/business/user/UserSearchService';
import { AbsenceBadge } from '@/app/components/ui/absence-badge';
import { Search, User } from 'lucide-react';
import { logErrorSafely } from '@/lib/safe-error-log';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
;

interface UserPickerProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (user: UserSearchResult) => void;
  title?: string;
}

export function UserPicker({
  isOpen,
  onClose,
  onSelect,
  title = "사용자 검색 및 선택"
}: UserPickerProps) {
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<UserSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  // 검색하기 전의 빈 결과를 "검색 결과 없음"으로, 검색 실패를 결과 없음으로 말하지 않는다.
  const [searchedKeyword, setSearchedKeyword] = useState<string | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const requestGeneration = useRef(0);
  const rowIdPrefix = useId();
  const [previousOpen, setPreviousOpen] = useState(isOpen);

  // 완료한 검색은 보존하고, 닫힌 사이 취소된 요청의 진행 표시만 걷는다.
  if (previousOpen !== isOpen) {
    setPreviousOpen(isOpen);
    setLoading(false);
  }
  useLayoutEffect(() => () => { requestGeneration.current += 1; }, [isOpen]);

  const handleClose = useCallback(() => {
    requestGeneration.current += 1;
    setLoading(false);
    onClose();
  }, [onClose]);

  const handleSearch = useCallback(async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const term = keyword.trim();
    if (term.length < 2 || !isOpen) return;
    const generation = ++requestGeneration.current;

    try {
      setLoading(true);
      const res = await userSearchService.searchAssignableUsers(term);
      if (generation !== requestGeneration.current) return;
      setResults(res);
      setSearchFailed(false);
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      logErrorSafely('Search failed', error);
      setResults([]);
      setSearchFailed(true);
    } finally {
      if (generation === requestGeneration.current) {
        setSearchedKeyword(term);
        setLoading(false);
      }
    }
  }, [keyword, isOpen]);

  const renderUserItem = (user: UserSearchResult, index: number) => {
    // 단추 이름(aria-label)이 자식 글자를 덮어 부재·부서가 들리지 않는다 — 동명이인·부재자를 가르도록 설명으로 잇는다.
    const absenceId = `${rowIdPrefix}-${index}-absence`;
    const deptId = `${rowIdPrefix}-${index}-dept`;
    return (
    <div
      key={user.esntlId}
      role="button"
      tabIndex={0}
      aria-label={`사용자 선택: ${user.userNm}`}
      aria-describedby={user.absent ? `${absenceId} ${deptId}` : deptId}
      className="flex flex-col items-start gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-6 border-b last:border-b-0 hover:bg-primary/5 transition-colors cursor-pointer group"
      onClick={() => {
        onSelect(user);
        handleClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(user);
          handleClose();
        }
      }}
    >
      <div className="flex w-full min-w-0 flex-1 items-center gap-3">
        <div className="w-8 h-8 shrink-0 rounded-lg bg-muted flex items-center justify-center text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary transition-colors">
          <User size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-bold text-foreground">
            <span className="break-keep [overflow-wrap:anywhere]">{user.userNm}</span>
            {user.absent ? <span id={absenceId} className="flex shrink-0"><AbsenceBadge absent /></span> : null}
          </p>
          <p id={deptId} className="break-keep [overflow-wrap:anywhere] text-xs text-muted-foreground">{user.deptNm || '소속 부서 없음'}</p>
        </div>
      </div>
      <div className="pl-11 sm:pl-0 sm:shrink-0 sm:max-w-[11rem] break-all sm:text-right text-xs font-mono text-muted-foreground sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-visible:opacity-100 transition-opacity">
        고유 ID: {user.esntlId}
      </div>
    </div>
    );
  };

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={handleClose}
      title={title}
      maxWidth="md"
    >
      <div className="space-y-4">
        {/* Search Bar */}
        {/*
   [2026-08-29] 검색 축은 **성명 하나**다. 종전 안내는 '이름, 부서, ID' 를 약속했지만
   서버(UserRepositoryImpl.searchAssignableUsers)의 술어는
   `user.userNm.containsIgnoreCase(trimmed)` 뿐이다. 특히 로그인 ID 매칭은 계정 열거
   방어를 위해 **의도적으로 배제**돼 있다 — 화면이 그 결정을 뒤집어 약속하면,
   되지 않는 검색을 반복하다 "그런 사람이 없다" 고 잘못 결론 내린다.
 */}
        <form onSubmit={handleSearch} className="relative" role="search">
          <Search className="absolute left-3 top-2.5 text-muted-foreground" size={18} />
          <input
            type="text"
            aria-label="사용자 검색어 입력"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="이름으로 검색"
            className="w-full h-[var(--control-h)] pl-10 pr-20 rounded-lg border border-input bg-background text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all"
            autoFocus
          />
          <button
            type="submit"
            className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-1 bg-primary text-primary-foreground rounded-lg text-sm font-bold shadow-sm"
          >
            검색 </button>
        </form>

        {/* Results Area */}
        <div className="bg-card border rounded-lg overflow-hidden min-h-[350px] flex flex-col">
          {loading ? (
            <div role="status" className="flex-1 flex items-center justify-center text-sm text-muted-foreground font-medium">
              검색 중..
            </div>
          ) : searchFailed ? (
            <div role="alert" className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
              <p className="text-sm font-bold text-destructive-emphasis">사용자를 검색하지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
            </div>
          ) : results.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 text-center space-y-2">
              <Search size={32} className="opacity-10" />
              {searchedKeyword !== null ? (
                <p className="text-sm font-bold">{emptyResultMessage(searchedKeyword, '검색 결과가 없습니다.')}</p>
              ) : null}
              <p className="text-xs">이름을 두 글자 이상 입력하고 엔터를 눌러 주세요</p>
            </div>
          ) : (
            <div className="max-h-[350px] overflow-y-auto">
              {results.map((item, idx) => renderUserItem(item, idx))}
            </div>
          )}
        </div>
      </div>
    </StandardModal>
  );
}
