'use client';

import type { ReactNode } from 'react';
import type { FieldErrors, UseFormRegister } from 'react-hook-form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { BOARD_PURPOSES, describePurpose } from './board-maker-model';
import type { BoardMakerFormValues } from './board-maker-schema';

export function BoardMakerStep1Fields({
  purpose,
  applyPurpose,
  purposeNotice,
  register,
  errors,
  bbsTtl,
  communityField,
}: {
  purpose: string;
  applyPurpose: (id: string) => void;
  purposeNotice: string;
  register: UseFormRegister<BoardMakerFormValues>;
  errors: FieldErrors<BoardMakerFormValues>;
  bbsTtl: string;
  communityField?: ReactNode;
}) {
  return (
    <div className="max-w-2xl space-y-4 text-left">
      <fieldset className="space-y-2">
        <legend className="text-[length:var(--font-size-body)] font-medium text-foreground">용도</legend>
        <p id="purpose-help" className="text-xs text-muted-foreground">
          용도를 고르면 화면 유형과 기능 칸(댓글·만족도·추천·첨부·예약 게시·상단 고정·비밀글) 가운데 아직 직접 바꾸지 않은 칸만 채웁니다.
          다음 단계에서 바꿀 수 있습니다.
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-describedby="purpose-help">
          {[
            { id: '', label: '고르지 않음', description: '지금 칸의 값을 그대로 둡니다.' },
            ...BOARD_PURPOSES.map((preset) => ({ id: preset.id, label: preset.label, description: describePurpose(preset) })),
          ].map((option) => (
            <label
              key={option.id || 'none'}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-[length:var(--font-size-body)]',
                purpose === option.id ? 'border-primary bg-primary/5' : 'border-border',
              )}
            >
              <input
                type="radio"
                name="board-purpose"
                value={option.id}
                checked={purpose === option.id}
                onChange={() => applyPurpose(option.id)}
                aria-label={option.label}
                aria-describedby={`purpose-${option.id || 'none'}-help`}
                className="mt-1 accent-primary"
              />
              <span>
                <span className="font-medium text-foreground">{option.label}</span>
                <span id={`purpose-${option.id || 'none'}-help`} className="block text-xs text-muted-foreground">{option.description}</span>
              </span>
            </label>
          ))}
        </div>
        <p id="purpose-notice" role="status" className="min-h-4 text-xs text-foreground">{purposeNotice}</p>
      </fieldset>

      <div className="space-y-1 text-left">
        <Label htmlFor="bbsTtl" className="text-[length:var(--font-size-body)] font-medium text-foreground">
          게시판 명칭
        </Label>
        <Input
          id="bbsTtl"
          autoFocus
          maxLength={100}
          aria-required="true"
          aria-invalid={errors.bbsTtl ? 'true' : 'false'}
          aria-describedby={errors.bbsTtl ? 'bbsTtl-error' : undefined}
          placeholder="예) 사내 소식 공유 게시판"
          className={cn(
            'bg-card text-[length:var(--font-size-body)]',
            errors.bbsTtl ? 'border-destructive-emphasis bg-destructive/10' : 'border-input',
          )}
          {...register('bbsTtl')}
        />
        {errors.bbsTtl && <p id="bbsTtl-error" className="text-destructive-emphasis text-sm font-bold ml-2">{errors.bbsTtl.message}</p>}
        {bbsTtl?.includes('공지') && (
          <p className="text-xs text-muted-foreground">
            이름에 &lsquo;공지&rsquo;가 들어가도 공지 게시판 편집 권한이 적용되지 않습니다. 공지 게시판은 시스템 설정이 정합니다.
          </p>
        )}
      </div>

      <div className="space-y-1 text-left">
        <Label htmlFor="bbsExpln" className="text-[length:var(--font-size-body)] font-medium text-foreground">
          게시판 소개
        </Label>
        <Textarea
          id="bbsExpln"
          maxLength={4000}
          aria-invalid={errors.bbsExpln ? 'true' : 'false'}
          aria-describedby={errors.bbsExpln ? 'bbsExpln-error' : undefined}
          placeholder="게시판의 목적과 사용 대상을 간단히 설명해 주세요."
          className="min-h-[5rem] border-input bg-card text-[length:var(--font-size-body)] text-left"
          {...register('bbsExpln')}
        />
        {errors.bbsExpln && <p id="bbsExpln-error" className="text-destructive-emphasis text-sm font-bold ml-2">{errors.bbsExpln.message}</p>}
      </div>

      {communityField}
    </div>
  );
}
