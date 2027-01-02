'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeftToLine, ArrowRightToLine, RotateCcw, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { FormErrorSummary } from '@/components/ui/form';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useAuth } from '@/contexts/AuthContext';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { canOpenPage } from '@/lib/auth/page-access';
import {
  helpUserService,
  type HelpChatCitation,
  type HelpChatTurn,
} from '@/services/business/user/help/HelpUserService';
import { HelpChatRequestRequestSchema } from '@/types/generated-zod/help';
import { AnswerMarkdown } from '../manuals/[documentId]/ManualMarkdown';
import { HELP_CHAT_DIALOG_ID } from './HelpChatLauncher';

const SUGGESTED_QUESTIONS = [
  '비밀번호 변경 방법',
  '도움말 센터 이용 방법',
  '개인정보 처리방침 안내',
] as const;

const SOURCE_LABELS: Record<string, string> = {
  MANUAL: '매뉴얼',
  HPCM: '도움말',
  ONLINE_MANUAL: '온라인 매뉴얼',
  FAQ: 'FAQ',
  POLICY: '정책',
};

const helpChatFormSchema = HelpChatRequestRequestSchema.pick({ question: true }).extend({
  question: HelpChatRequestRequestSchema.shape.question
    .trim()
    .min(1, '질문을 입력해 주세요.')
    .max(500, '질문은 500자 이하로 입력해 주세요.'),
});

const validationLabels = { question: '질문' };

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  content: string;
  mode?: string | null;
  provider?: string | null;
  notice?: string | null;
  citations?: HelpChatCitation[];
}

function isSafeInternalRoute(route?: string | null): route is string {
  return typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') && !route.includes('\\');
}

function toHistoryTurns(messages: ChatMessage[]): HelpChatTurn[] {
  return messages.slice(-6).map((msg) => ({
    role: msg.sender,
    content: msg.content.slice(0, 1000),
  }));
}

interface HelpChatPanelProps {
  /** 닫혀 있는 동안에도 대화를 지키려고 숨긴 채 남아 있다. */
  isOpen: boolean;
  side: 'left' | 'right';
  onSideChange: (side: 'left' | 'right') => void;
  onClose: () => void;
}

export function HelpChatPanel({ isOpen, side, onSideChange, onClose }: HelpChatPanelProps) {
  const { user } = useAuth();
  const pathname = usePathname();
  const userId = user?.id ?? '';
  const authorizationVersion = user?.authorizationVersion ?? '';
  const authKey = `${userId}:${authorizationVersion}`;
  const prevAuthKeyRef = useRef(authKey);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);
  const nextIdRef = useRef(1);
  const sessionEpochRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const validation = useManualFormValidation(helpChatFormSchema, {
    labels: validationLabels,
    form: () => formRef.current,
  });

  const { setFormErrors } = validation;

  const cancelInFlight = () => {
    sessionEpochRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    pendingRef.current = false;
    setIsPending(false);
  };

  useEffect(() => {
    return () => {
      sessionEpochRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      pendingRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevAuthKeyRef.current !== authKey) {
      prevAuthKeyRef.current = authKey;
      sessionEpochRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      pendingRef.current = false;
      setIsPending(false);
      setMessages([]);
      setQuestion('');
      setSubmitError(null);
      setFormErrors({}, false);
    }
  }, [authKey, setFormErrors]);

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  // 숨어 있는 동안에는 스크롤되지 않으므로 다시 열 때도 마지막 대화로 간다.
  useEffect(() => {
    if (isOpen) endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, isPending, isOpen]);

  const resetConversation = () => {
    cancelInFlight();
    setMessages([]);
    setSubmitError(null);
    setFormErrors({}, false);
    inputRef.current?.focus();
  };

  const sendQuestion = async (rawQuestion: string) => {
    if (pendingRef.current) return;
    const validated = validation.validate({ question: rawQuestion });
    if (!validated) return;

    const trimmed = validated.question;
    const history = toHistoryTurns(messages);
    const userMessage: ChatMessage = {
      id: `m-${nextIdRef.current++}`,
      sender: 'user',
      content: trimmed,
    };

    const controller = new AbortController();
    const epoch = sessionEpochRef.current;
    abortControllerRef.current = controller;
    pendingRef.current = true;
    setIsPending(true);
    setSubmitError(null);
    setQuestion('');
    setMessages((prev) => [...prev, userMessage]);
    inputRef.current?.focus();

    try {
      const response = await helpUserService.askHelpChat(
        {
          question: trimmed,
          currentRoute: isSafeInternalRoute(pathname) ? pathname.slice(0, 200) : undefined,
          history: history.length > 0 ? history : undefined,
        },
        { signal: controller.signal },
      );
      if (epoch !== sessionEpochRef.current) return;
      const assistantMessage: ChatMessage = {
        id: `m-${nextIdRef.current++}`,
        sender: 'assistant',
        content: response.answer?.trim() || '응답 내용을 표시할 수 없습니다.',
        mode: response.mode,
        provider: response.provider,
        notice: response.notice,
        citations: (response.citations ?? []).slice(0, 3),
      };
      setMessages((prev) => [...prev, assistantMessage]);
    } catch (error) {
      if (epoch !== sessionEpochRef.current) return;
      setMessages((prev) => prev.filter((item) => item.id !== userMessage.id));
      setQuestion(rawQuestion);
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors?.question) {
        validation.setFormErrors({ question: fieldErrors.question });
      }
      setSubmitError(extractErrorMessage(error, '답변을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    } finally {
      if (epoch === sessionEpochRef.current) {
        abortControllerRef.current = null;
        pendingRef.current = false;
        setIsPending(false);
      }
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendQuestion(question);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onClose();
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendQuestion(question);
    }
  };

  const otherSide = side === 'right' ? 'left' : 'right';
  const moveLabel = otherSide === 'left' ? '왼쪽으로 옮기기' : '오른쪽으로 옮기기';

  return (
    <section
      id={HELP_CHAT_DIALOG_ID}
      lang="ko"
      // 다른 화면은 열린 대화상자가 있는지를 이 역할로 찾는다(결재 집중 모드의 단축키 등). 숨어 있을 때는 대화상자가 아니다.
      role={isOpen ? 'dialog' : undefined}
      aria-modal={isOpen ? 'false' : undefined}
      aria-label="매뉴얼 도우미 채팅"
      onKeyDown={handleKeyDown}
      className="flex h-[min(32rem,calc(100vh-7rem))] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-lg border bg-background text-foreground shadow-lg"
    >
      <header className="flex items-center justify-between border-b bg-muted/40 px-3 py-2">
        <div>
          <h2 className="text-sm font-semibold">매뉴얼 도우미</h2>
          <p className="text-xs text-muted-foreground">매뉴얼·FAQ·정책 기준 안내</p>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="대화 초기화"
              onClick={resetConversation}
              disabled={isPending}
            >
              <RotateCcw size={16} aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={moveLabel}
            title={moveLabel}
            onClick={() => onSideChange(otherSide)}
          >
            {otherSide === 'left'
              ? <ArrowLeftToLine size={16} aria-hidden="true" />
              : <ArrowRightToLine size={16} aria-hidden="true" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="매뉴얼 도우미 닫기"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <p className="border-b bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
        질문은 답변 생성을 위해 외부 AI 서비스로 전송될 수 있습니다. 개인정보·비밀번호·API 키는 입력하지 마세요.
      </p>

      <div
        role="log"
        aria-live="polite"
        aria-label="대화 내용"
        className="relative flex-1 space-y-3 overflow-y-auto px-3 py-3 text-sm"
      >
        {messages.length === 0 ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              사이트 사용법과 이용 지침 안에서 궁금한 내용을 물어보세요.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTED_QUESTIONS.map((sample) => (
                <Button
                  key={sample}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void sendQuestion(sample)}
                  disabled={isPending}
                  className="h-auto px-2.5 py-1 text-xs"
                >
                  {sample}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={msg.sender === 'user' ? 'flex justify-end' : 'flex flex-col items-start gap-1.5'}
            >
              <div
                className={
                  msg.sender === 'user'
                    ? 'max-w-[85%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-primary-foreground'
                    // 줄바꿈만 있는 답도 있어 줄은 지키고, 창이 좁아 목록과 문단의 간격은 매뉴얼 화면보다 좁힌다.
                    : 'max-w-[92%] whitespace-pre-line break-keep break-words rounded-lg bg-muted px-3 py-2 text-foreground [&>*]:my-2 [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_code]:bg-background [&_ol]:pl-5 [&_ul]:pl-5'
                }
              >
                {msg.sender === 'user' ? msg.content : <AnswerMarkdown markdown={msg.content} />}
              </div>
              {msg.sender === 'assistant' && msg.notice && (
                <Badge variant="secondary" className="shrink whitespace-normal break-keep text-xs font-normal">
                  {msg.notice}
                </Badge>
              )}
              {msg.sender === 'assistant' && msg.mode === 'LLM' && msg.provider && (
                <span className="text-xs text-muted-foreground">응답 모델: {msg.provider}</span>
              )}
              {msg.sender === 'assistant' && msg.citations && msg.citations.length > 0 && (
                <ul className="w-full space-y-1 pl-0.5 text-xs" aria-label="근거 문서">
                  {msg.citations.map((citation, index) => {
                    const sourceLabel = SOURCE_LABELS[citation.sourceType ?? ''] ?? '안내';
                    const title = citation.title || sourceLabel;
                    const screenPath = isSafeInternalRoute(citation.route) && canOpenPage(user, citation.route) ? citation.route : null;
                    const documentPath = isSafeInternalRoute(citation.documentPath) ? citation.documentPath : null;
                    const titlePath = documentPath ?? screenPath;
                    return (
                      <li key={`${msg.id}-c-${index}`} className="flex items-start gap-1.5 text-muted-foreground">
                        <span className="shrink-0 font-medium text-foreground">[{sourceLabel}]</span>
                        {titlePath ? (
                          // 매뉴얼은 읽던 화면과 대화를 그대로 두도록 새 창으로 연다.
                          <Link
                            href={titlePath}
                            {...(documentPath ? { target: '_blank', rel: 'noopener' } : {})}
                            className="text-primary underline underline-offset-2"
                          >
                            {title}
                            {documentPath && <>{' '}<span className="sr-only">(새 창)</span></>}
                          </Link>
                        ) : (
                          <span>{title}</span>
                        )}
                        {documentPath && screenPath && (
                          <Link href={screenPath} className="shrink-0 underline underline-offset-2">
                            화면 열기{' '}<span className="sr-only">({title})</span>
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))
        )}
        {isPending && (
          <div role="status" className="text-xs text-muted-foreground">
            답변을 찾고 있습니다…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form ref={formRef} noValidate onSubmit={handleSubmit} className="border-t p-3">
        <FormErrorSummary errors={validation.errors} labels={validationLabels} onNavigate={validation.focusError} />
        {submitError && (
          <p role="alert" className="mb-2 text-xs text-destructive-emphasis">
            {submitError}
          </p>
        )}
        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-1">
            <label htmlFor="help-chat-question" className="sr-only">
              매뉴얼 질문
            </label>
            <textarea
              id="help-chat-question"
              ref={inputRef}
              rows={2}
              value={question}
              onChange={(event) => {
                setQuestion(event.target.value);
                if (validation.errors.question) validation.clearError('question');
                if (submitError) setSubmitError(null);
              }}
              onKeyDown={handleInputKeyDown}
              placeholder="궁금한 기능을 입력해 주세요"
              readOnly={isPending}
              aria-busy={isPending}
              {...validation.fieldProps('question')}
              className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {validation.errors.question && (
              <p {...validation.messageProps('question')} className="text-xs text-destructive-emphasis" />
            )}
          </div>
          <Button
            type="submit"
            size="icon"
            disabled={isPending}
            aria-label={isPending ? '질문 전송 중…' : '질문 전송'}
            className="shrink-0"
          >
            <Send size={16} aria-hidden="true" />
          </Button>
        </div>
        <div className="mt-1 text-right text-xs text-muted-foreground">
          {question.length}/500
        </div>
      </form>
    </section>
  );
}
