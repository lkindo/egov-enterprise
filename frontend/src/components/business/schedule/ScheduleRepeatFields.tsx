'use client';

import { useFormContext } from 'react-hook-form';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import {
  REPEAT_LIMIT,
  REPEAT_MAX_EVERY,
  REPEAT_UNITS,
  WEEKDAYS,
  defaultLastYmd,
  displayDate,
  lastAllowedYmd,
  repeatDates,
  repeatDays,
  weekdayOf,
  type RepeatUnit,
} from './schedule-repeat';

/** 반복을 고르는 칸의 값. 화면에만 있고 저장할 때 요청의 repeat 로 바뀐다. */
export interface RepeatFieldValues {
  repeatUnit: '' | RepeatUnit;
  repeatEvery: number;
  repeatDays: string[];
  repeatLastYmd: string;
}

const toInput = (ymd: string) => (ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}` : '');
const LABEL = 'text-xs font-bold text-foreground uppercase tracking-tight ml-1';

/** 일정 등록 창의 반복. 저장하기 전에 몇 회가 언제부터 언제까지 생기는지 보인다. */
export function ScheduleRepeatFields({ beginYmd }: { beginYmd: string }) {
  const form = useFormContext<RepeatFieldValues>();
  const [unit, every, days, lastYmd] = form.watch(['repeatUnit', 'repeatEvery', 'repeatDays', 'repeatLastYmd']);
  const options = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
  const dates = unit ? repeatDates({ unit, every, days, lastYmd }, beginYmd) : [];
  const firstWeekday = weekdayOf(beginYmd);
  const chosen = repeatDays(days, beginYmd);

  const chooseUnit = (next: RepeatFieldValues['repeatUnit']) => {
    form.setValue('repeatUnit', next, options);
    form.setValue('repeatLastYmd', next ? defaultLastYmd(next, beginYmd) : '', options);
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <FormField
          control={form.control}
          name="repeatUnit"
          render={({ field }) => (
            <FormItem>
              <FormLabel className={LABEL}>반복</FormLabel>
              <FormControl>
                <NativeSelect className="rounded-lg" value={field.value} onChange={(e) => chooseUnit(e.target.value as RepeatFieldValues['repeatUnit'])}>
                  <option value="">안 함</option>
                  {REPEAT_UNITS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </NativeSelect>
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />
        {unit && (
          <FormField
            control={form.control}
            name="repeatEvery"
            render={({ field }) => (
              <FormItem>
                <FormLabel className={LABEL}>반복 간격</FormLabel>
                <FormControl>
                  <NativeSelect className="rounded-lg" value={String(field.value)} onChange={(e) => field.onChange(Number(e.target.value))}>
                    {Array.from({ length: REPEAT_MAX_EVERY }, (_, index) => index + 1).map((value) => (
                      <option key={value} value={value}>{`${value}${REPEAT_UNITS.find((option) => option.value === unit)?.every}`}</option>
                    ))}
                  </NativeSelect>
                </FormControl>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
        )}
      </div>
      {unit === 'WEEK' && (
        <FormField
          control={form.control}
          name="repeatDays"
          render={() => (
            <FormItem>
              <fieldset>
                <legend className={`${LABEL} mb-2`}>반복 요일</legend>
                <div className={SEGMENT_LIST_CLASS}>
                  {WEEKDAYS.map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={`${label}요일`}
                      aria-pressed={chosen.includes(value)}
                      disabled={value === firstWeekday}
                      onClick={() => form.setValue('repeatDays', days.includes(value) ? days.filter((day) => day !== value) : [...days, value], options)}
                      className={segmentItemClass(chosen.includes(value))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">시작일의 요일은 늘 들어갑니다.</p>
              </fieldset>
            </FormItem>
          )}
        />
      )}
      {unit && (
        <FormField
          control={form.control}
          name="repeatLastYmd"
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel className={LABEL}>반복을 끝내는 날</FormLabel>
              <FormControl>
                <Input
                  type="date"
                  className="rounded-lg"
                  min={toInput(beginYmd)}
                  max={beginYmd.length === 8 ? toInput(lastAllowedYmd(beginYmd)) : undefined}
                  value={toInput(field.value)}
                  onChange={(e) => field.onChange(e.target.value.replace(/-/g, ''))}
                />
              </FormControl>
              <FormDescription className="text-xs" aria-live="polite">
                {dates.length > 1 && dates.length <= REPEAT_LIMIT
                  ? `일정 ${dates.length}건을 등록합니다: ${displayDate(dates[0]!)} ~ ${displayDate(dates.at(-1)!)}`
                  : `두 번 이상, ${REPEAT_LIMIT}회까지 등록할 수 있습니다.`}
                {unit === 'MONTH' && Number(beginYmd.slice(6)) > 28 && ` ${Number(beginYmd.slice(6))}일이 없는 달은 건너뜁니다.`}
              </FormDescription>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />
      )}
    </div>
  );
}
