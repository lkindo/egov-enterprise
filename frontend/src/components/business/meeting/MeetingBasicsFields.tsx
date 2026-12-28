'use client';

import { useFormContext } from 'react-hook-form';
import { z } from 'zod';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { fromDateInputValue, toDateInputValue } from '@/lib/format-date';
import { MeetingSaveRequestSchema } from '@/types/generated-zod';
import { readTime, showTime } from './meeting-text';

export const BASIC_LABELS = { mtgNm: '회의 제목', mtgYmd: '날짜', mtgBgngHm: '시작 시각', mtgEndHm: '종료 시각', mtgPlcNm: '장소' };

const shape = MeetingSaveRequestSchema.shape;
export const basicShape = {
  mtgNm: shape.mtgNm.trim().min(1, '회의 제목을 입력하세요.').max(200, '회의 제목은 200자까지 입력할 수 있습니다.'),
  // 서버 계약도 빈 값을 막지만 무엇이 비었는지 말하지 않는다. 먼저 걸러 칸마다 알린다.
  mtgYmd: z.string().min(1, '회의 날짜를 선택하세요.').pipe(shape.mtgYmd),
  mtgBgngHm: z.string().min(1, '시작 시각을 입력하세요.').pipe(shape.mtgBgngHm),
  mtgEndHm: z.string().min(1, '종료 시각을 입력하세요.').pipe(shape.mtgEndHm),
};
export interface MeetingBasics { mtgNm: string; mtgYmd: string; mtgBgngHm: string; mtgEndHm: string; mtgPlcNm: string }

/** 끝나는 시각이 시작보다 늦은가. 하나라도 비었으면 저마다의 오류가 먼저다. */
export const endsAfterStart = ({ mtgBgngHm, mtgEndHm }: Pick<MeetingBasics, 'mtgBgngHm' | 'mtgEndHm'>) => !mtgBgngHm || !mtgEndHm || mtgEndHm > mtgBgngHm;
export const END_PROBLEM = { path: ['mtgEndHm'], message: '종료 시각은 시작 시각보다 늦어야 합니다.' };

/** 회의의 제목·날짜·시각·장소 칸. 새 회의록과 편집기가 함께 쓴다. */
export function MeetingBasicsFields() {
  const { control } = useFormContext<MeetingBasics>();
  return (
    <>
      <FormField control={control} name="mtgNm" required render={({ field }) => (
        <FormItem>
          <FormLabel>{BASIC_LABELS.mtgNm}</FormLabel>
          <FormControl><Input {...field} maxLength={200} /></FormControl>
          <FormMessage />
        </FormItem>
      )} />
      <div className="grid gap-[var(--form-gap)] sm:grid-cols-3">
        <FormField control={control} name="mtgYmd" required render={({ field }) => (
          <FormItem>
            <FormLabel>{BASIC_LABELS.mtgYmd}</FormLabel>
            <FormControl><Input ref={field.ref} name={field.name} onBlur={field.onBlur} type="date" max="9999-12-31" value={toDateInputValue(field.value)} onChange={(event) => field.onChange(fromDateInputValue(event.target.value))} /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        {(['mtgBgngHm', 'mtgEndHm'] as const).map((name) => (
          <FormField key={name} control={control} name={name} required render={({ field }) => (
            <FormItem>
              <FormLabel>{BASIC_LABELS[name]}</FormLabel>
              <FormControl><Input ref={field.ref} name={field.name} onBlur={field.onBlur} type="time" value={showTime(field.value)} onChange={(event) => field.onChange(readTime(event.target.value))} /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
        ))}
      </div>
      <FormField control={control} name="mtgPlcNm" render={({ field }) => (
        <FormItem>
          <FormLabel>{BASIC_LABELS.mtgPlcNm}</FormLabel>
          <FormControl><Input {...field} maxLength={100} /></FormControl>
          <FormDescription>회의실 이름이나 화상 회의 주소를 적습니다. 회의실이 예약되지는 않습니다.</FormDescription>
          <FormMessage />
        </FormItem>
      )} />
    </>
  );
}
