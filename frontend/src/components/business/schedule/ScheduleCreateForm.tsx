'use client';

import { useEffect, useRef, useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import { useAppForm } from '@/hooks/useAppForm';
import * as z from 'zod';
import {
  Form,
  FormControl,
  FormDescription,
  FormErrorSummary,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { officialScheduleLabel } from './schedule-view';
import { ScheduleDtoSchema } from '@/types/generated-zod';
import { isStorageTime, isStorageYmd, toDisplayTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';
import { useAttachmentSelection } from '@/lib/attachments/use-attachment-selection';
import { UserPicker } from '@/app/components/ui/user-picker';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import type { ScheduleAttendee } from '@/types/business/schedule';
import { REPEAT_MAX_EVERY, repeatDays, repeatProblem } from './schedule-repeat';
import { ScheduleRepeatFields, type RepeatFieldValues } from './ScheduleRepeatFields';
import {
  defaultTimes,
  endAfterMovingStart,
  fromTimeInput,
  reminderAfterToggle,
  reminderOptions,
  reminderPassed,
  type SchedulePeriodInput,
} from './schedule-time';

const scheduleValidationLabels: Record<string, string> = {
  schdlNm: '일정명',
  schdlBgngYmd: '시작일',
  schdlEndYmd: '종료일',
  schdlBgngHm: '시작 시각',
  schdlEndHm: '종료 시각',
  repeatLastYmd: '반복을 끝내는 날',
  schdlPlcNm: '장소',
  schdlCn: '내용',
  attendeeIds: '참석자',
  bfhdNotiSeCd: '미리 알림',
  schdlSeCd: '공유 범위',
  psnSeCd: '일정 주관',
};

/** 일정 하나의 참석자 상한. 서버(ScheduleAttendees)와 같은 값이다. */
const ATTENDEE_LIMIT = 50;

/**
 * 일정 등록 폼 스키마.
 * FE 헌법 제13조 2항에 따라 인라인 z.object 를 쓰지 않고 백엔드 SSOT(generated-zod)를 확장한다.
 * 날짜는 물리 컬럼이 varchar(8) 이므로 'yyyyMMdd' 8자로, 시각은 'HHmm' 4자로 따로 보낸다.
 * 종일 여부는 화면에만 있는 값이다 — 서버는 두 시각이 비어 있으면 종일로 본다. 반복 칸도 화면에만 있고 저장할 때 repeat 로 바꾼다.
 */
export const scheduleFormSchema = ScheduleDtoSchema.extend({
  schdlNm: z.string()
    .trim()
    .min(1, '일정명을 입력하세요.')
    .max(300, '일정명은 최대 300자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlNm),
  schdlCn: z.string()
    .trim()
    .max(4000, '내용은 최대 4000자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlCn.unwrap())
    .optional(),
  schdlBgngYmd: z.string()
    .trim()
    .min(1, '시작일을 선택하세요.')
    .length(8, '시작일 형식을 확인해 주세요.')
    .regex(/^\d{8}$/, '시작일 형식을 확인해 주세요.')
    .refine(isStorageYmd, '시작일을 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlBgngYmd.unwrap()),
  schdlEndYmd: z.string()
    .trim()
    .min(1, '종료일을 선택하세요.')
    .length(8, '종료일 형식을 확인해 주세요.')
    .regex(/^\d{8}$/, '종료일 형식을 확인해 주세요.')
    .refine(isStorageYmd, '종료일을 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlEndYmd.unwrap()),
  schdlPlcNm: z.string()
    .trim()
    .max(100, '장소는 최대 100자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlPlcNm.unwrap())
    .optional(),
  schdlSeCd: z.string()
    .trim()
    .refine((value: string): boolean => value === '1' || value === '2' || value === '3', '공유 범위를 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlSeCd.unwrap()),
  allDay: z.boolean(),
  repeatUnit: z.enum(['', 'DAY', 'WEEK', 'MONTH']),
  repeatEvery: z.number().int().min(1).max(REPEAT_MAX_EVERY),
  repeatDays: z.array(z.string()),
  repeatLastYmd: z.string(),
}).superRefine((v, context) => {
  const problem = v.repeatUnit && repeatProblem({ unit: v.repeatUnit, every: v.repeatEvery, days: v.repeatDays, lastYmd: v.repeatLastYmd }, v.schdlBgngYmd ?? '');
  if (problem) context.addIssue({ code: 'custom', message: problem, path: ['repeatLastYmd'] });
}).refine((v) => !v.schdlEndYmd || !v.schdlBgngYmd || v.schdlEndYmd >= v.schdlBgngYmd, {
  message: '종료일은 시작일보다 빠를 수 없습니다.',
  path: ['schdlEndYmd'],
}).refine((v) => v.allDay || isStorageTime(v.schdlBgngHm), {
  message: '시작 시각을 입력하세요.',
  path: ['schdlBgngHm'],
}).refine((v) => v.allDay || isStorageTime(v.schdlEndHm), {
  message: '종료 시각을 입력하세요.',
  path: ['schdlEndHm'],
}).refine((v) => v.allDay || !isStorageTime(v.schdlBgngHm) || !isStorageTime(v.schdlEndHm)
  || v.schdlBgngYmd !== v.schdlEndYmd || v.schdlBgngHm < v.schdlEndHm, {
  message: '종료 시각은 시작 시각보다 늦어야 합니다.',
  path: ['schdlEndHm'],
});

type ScheduleFormFieldValues = z.infer<typeof scheduleFormSchema>;
type WeekdayName = NonNullable<NonNullable<ScheduleFormFieldValues['repeat']>['days']>[number];
/** 저장 요청에 싣는 값. */
export type ScheduleFormValues = Omit<ScheduleFormFieldValues, 'allDay' | keyof RepeatFieldValues>;

/** 저장 포맷 'yyyyMMdd' → <input type="date"> 의 'yyyy-MM-dd' */
const ymdToInput = (ymd?: string) =>
  ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
/** <input type="date"> 의 'yyyy-MM-dd' → 저장 포맷 'yyyyMMdd' */
const inputToYmd = (value: string) => value.replace(/-/g, '');

interface ScheduleCreateFormProps {
  /** 캘린더에서 선택한 날짜(yyyyMMdd). 없으면 오늘. 등록 모드에서만 쓰인다. */
  defaultYmd: string;
  /** 수정 모드일 때 기존 값. 참석자가 있는 상세 응답이어야 한다 — 목록 행에는 참석자가 없어, 그대로 저장하면 모두 빠진다. */
  initialData?: Omit<Partial<ScheduleFormValues>, 'psnSeCd'> & { psnSeCd?: string | null };
  /** 공유 범위를 부서로 고정한다. 부서 일정 화면이 쓴다. */
  departmentOnly?: boolean;
  /**
   * 전사 일정으로 바꿀 수 있는가. 표시 판정일 뿐이고 서버가 일정 수정 대행 권한으로 막는다. 권한을 여기서 읽지 않는 이유: 이 양식을
   * 쓰는 모든 화면의 권한 목록에 대행 권한이 올라, 권한 작업대에서 화면째 고를 때 함께 부여된다.
   */
  canShareCompanyWide?: boolean;
  mode?: 'create' | 'edit';
  onSubmit: (data: ScheduleFormValues) => Promise<void>;
  onCancel: () => void;
  /** 합성 화면이 소유하는 저장/삭제 상호 배제 상태. */
  isPending?: boolean;
  /** 합성 화면이 닫기 가드를 걸 수 있도록 편집 상태를 올려 준다(DeptJobForm 과 같은 계약). */
  onEditStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
}

export function ScheduleCreateForm({ defaultYmd, initialData, mode = 'create', departmentOnly = false, canShareCompanyWide = false, onSubmit, onCancel, isPending = false, onEditStateChange }: ScheduleCreateFormProps) {
  const isEdit = mode === 'edit';
  const { toast } = useToast();
  const submitPendingRef = useRef(false);
  const [isSubmitPending, setSubmitPending] = useState(false);
  const initialEndYmd = isEdit
    ? initialData?.schdlEndYmd || initialData?.schdlBgngYmd
    : initialData?.schdlEndYmd;
  const form = useAppForm(scheduleFormSchema, {
    defaultValues: {
      schdlNm: initialData?.schdlNm ?? '',
      schdlCn: initialData?.schdlCn ?? '',
      schdlBgngYmd: initialData?.schdlBgngYmd ?? defaultYmd,
      schdlEndYmd: initialEndYmd ?? defaultYmd,
      schdlPlcNm: initialData?.schdlPlcNm ?? '',
      // 기본은 개인 일정('2')이다. 부서 공유('1')로 등록하면 같은 부서원에게도 보인다.
      psnSeCd: initialData?.psnSeCd ?? undefined,
      schdlSeCd: departmentOnly ? '1' : initialData?.schdlSeCd ?? '2',
      allDay: !initialData?.schdlBgngHm,
      repeatUnit: '' as RepeatFieldValues['repeatUnit'],
      repeatEvery: 1,
      repeatDays: [] as string[],
      repeatLastYmd: '',
      schdlBgngHm: initialData?.schdlBgngHm ?? '',
      schdlEndHm: initialData?.schdlEndHm ?? '',
      bfhdNotiSeCd: initialData?.bfhdNotiSeCd ?? '',
      attendeeIds: (initialData?.attendees ?? []).flatMap((attendee) => attendee.esntlId ?? []),
      // ⚠ [전체 치환] PUT /schedules/{schdlSn} 는 부분 수정이 아니다 — Schedule.updateAll 이
      //   이 필드들을 통째로 덮어쓰므로, 이 폼이 묻지 않는 필드를 빠뜨리면 null 로 지워진다
      //   (시각·미리 알림·참석자만 생략하면 유지된다).
      //   담당자(schdlPicId)는 서버가 결정한다. 아래 3개와 첨부(atchFileSn)는
      //   전달하지 않으면 사라진다. 특히 schdlImprtCd(일정 중요도)는
      //   2026-10-20 전까지 /smart-toolkit/schedule/dept 가 'A' 로 저장했고 기존 행에 그 값이 남아 있어, 같은 일정을 이
      //   모달에서 수정하면 교차 화면 데이터 유실이 된다(ReportCreateForm 의 rptSeCd 왕복과 같은 계약).
      schdlKndCd: initialData?.schdlKndCd ?? undefined,
      schdlImprtCd: initialData?.schdlImprtCd ?? undefined,
      reptSeCd: initialData?.reptSeCd ?? undefined,
      atchFileSn: initialData?.atchFileSn ?? undefined,
    },
  });

  const { isSubmitting } = form.formState;
  const isSavePending = isSubmitting || isSubmitPending || isPending;
  const user = useOptionalAuth()?.user;
  const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
  // 알림 기능이 없는 구성에서는 미리 알림을 묻지 않는다 — 골라도 아무에게도 가지 않는다.
  const canNotify = hasDeliveryChannel('notification');
  const [allDay, beginYmd, beginHm, reminder, attendeeIds, repeatUnit] = form.watch(['allDay', 'schdlBgngYmd', 'schdlBgngHm', 'bfhdNotiSeCd', 'attendeeIds', 'repeatUnit']);
  const attendees = attendeeIds ?? [];
  const scope = form.watch('schdlSeCd');
  const organizer = form.watch('psnSeCd') ?? '1';
  const official = officialScheduleLabel({ psnSeCd: organizer });
  const [takeCharge, setTakeCharge] = useState(false);
  const [sharingConfirmed, setSharingConfirmed] = useState(false);
  const expandsSharing = isEdit && scope !== initialData?.schdlSeCd &&
    (scope === '3' || (scope === '1' && initialData?.schdlSeCd !== '3'));
  const needsConfirmation = expandsSharing && !sharingConfirmed;
  const [isPickerOpen, setPickerOpen] = useState(false);
  /** 참석자의 이름. 폼은 식별자만 보내므로 화면에 보일 이름은 따로 둔다. */
  const [people, setPeople] = useState<ReadonlyMap<string, ScheduleAttendee>>(
    () => new Map((initialData?.attendees ?? []).flatMap((attendee) => (attendee.esntlId ? [[attendee.esntlId, attendee] as const] : []))),
  );
  const existingAtchFileSn = initialData?.atchFileSn ?? undefined;
  const attachments = useAttachmentSelection(existingAtchFileSn, isEdit);

  const isDirty = form.formState.isDirty || attachments.hasAttachmentChanges || takeCharge;

  useEffect(() => {
    onEditStateChange?.({ dirty: isDirty, pending: isSavePending });
  }, [isDirty, isSavePending, onEditStateChange]);

  const currentPeriod = (): SchedulePeriodInput => {
    const values = form.getValues();
    return {
      beginYmd: values.schdlBgngYmd ?? '',
      beginHm: values.schdlBgngHm ?? '',
      endYmd: values.schdlEndYmd ?? '',
      endHm: values.schdlEndHm ?? '',
    };
  };
  /**
   * 시작 칸에 들어올 때의 기간. 날짜·시각 칸은 '16' 을 치는 동안 '01:00' 도 보내므로, 그때그때의 값으로 길이를 재면 치는 도중의 값이
   * 일정의 길이가 된다.
   */
  const startEditRef = useRef<SchedulePeriodInput | null>(null);
  const startEditHandlers = {
    onFocus: () => { startEditRef.current = currentPeriod(); },
    onBlur: () => { startEditRef.current = null; },
  };

  /** 시작을 바꾼다. 종료보다 뒤로 가면 길이를 지키며 종료도 옮긴다. */
  const changeStart = (next: { ymd?: string; hm?: string }) => {
    const before = startEditRef.current ?? currentPeriod();
    const start = { ymd: next.ymd ?? before.beginYmd, hm: next.hm ?? before.beginHm };
    const options = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
    const end = endAfterMovingStart(before, start, form.getValues('allDay')) ?? { ymd: before.endYmd, hm: before.endHm };
    form.setValue('schdlEndYmd', end.ymd, options);
    form.setValue('schdlEndHm', end.hm, options);
    if (next.ymd !== undefined) form.setValue('schdlBgngYmd', next.ymd, options);
    if (next.hm !== undefined) form.setValue('schdlBgngHm', next.hm, options);
  };

  const toggleAllDay = (nextAllDay: boolean) => {
    const options = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
    if (!nextAllDay && !isStorageTime(form.getValues('schdlBgngHm'))) {
      const times = defaultTimes();
      form.setValue('schdlBgngHm', times.begin, options);
      form.setValue('schdlEndHm', times.end, options);
    }
    // 알림 기능이 없는 구성은 미리 알림을 묻지 않는다. 저장돼 있던 값을 지키되, 새 짝에 없는 값이면 비운다 — 그대로 보내면 서버가
    // 거부하는데 고칠 칸이 없다.
    const saved = initialData?.bfhdNotiSeCd ?? '';
    const kept = reminderOptions(nextAllDay).some((option) => option.value === saved) ? saved : '';
    form.setValue('bfhdNotiSeCd', canNotify ? reminderAfterToggle(form.getValues('bfhdNotiSeCd') ?? '', nextAllDay) : kept, options);
    form.setValue('allDay', nextAllDay, options);
  };

  const addAttendee = (person: UserSearchResult) => {
    const { esntlId, userNm, deptNm } = person;
    if (!esntlId || attendees.includes(esntlId)) return;
    if (!official && esntlId === user?.esntlId && (!isEdit || initialData?.frstRgtrId === user?.id)) {
      toast(canNotify && reminder && !reminderPassed(reminder, beginYmd ?? '', beginHm ?? '', allDay)
        ? '등록한 사람은 참석자로 넣지 않아도 일정을 볼 수 있고, 시작 알림을 끄지 않았으면 미리 알림도 받습니다.'
        : '등록한 사람은 참석자로 넣지 않아도 일정을 볼 수 있습니다.', 'info');
      return;
    }
    setPeople((current) => new Map(current).set(esntlId, { esntlId, userNm, deptNm }));
    form.setValue('attendeeIds', [...attendees, esntlId], { shouldDirty: true });
  };
  const removeAttendee = (esntlId: string) =>
    form.setValue('attendeeIds', attendees.filter((id) => id !== esntlId), { shouldDirty: true });

  const handleSubmit = async ({ allDay: savesAllDay, repeatUnit, repeatEvery, repeatDays: weekdays, repeatLastYmd, ...entered }: ScheduleFormFieldValues) => {
    if (submitPendingRef.current || needsConfirmation) return;
    const values: ScheduleFormValues = {
      ...entered,
      ...(takeCharge && official && isEdit ? { takeCharge: true } : {}),
      // 종일이면 두 시각을 빈 값으로 보내 비운다. 생략하면 서버가 지금 시각을 유지한다.
      ...(savesAllDay ? { schdlBgngHm: '', schdlEndHm: '' } : {}),
      ...(repeatUnit ? {
        repeat: {
          unit: repeatUnit,
          every: repeatEvery,
          ...(repeatUnit === 'WEEK' ? { days: repeatDays(weekdays, entered.schdlBgngYmd ?? '') as WeekdayName[] } : {}),
          lastYmd: repeatLastYmd,
        },
      } : {}),
    };
    submitPendingRef.current = true;
    setSubmitPending(true);
    try {
      const nextAtchFileSn = await attachments.resolveAtchFileSn(
        values.atchFileSn,
        canUploadAttachments,
        () => fileService.uploadFiles(attachments.pendingFiles),
      );
      const payload = nextAtchFileSn === values.atchFileSn
        ? values
        : { ...values, atchFileSn: nextAtchFileSn };
      await onSubmit(payload);
    } catch (error: unknown) {
      if (!form.applyServerErrors(error)) {
        toast(extractErrorMessage(error, '일정 저장 중 오류가 발생했습니다.'), 'error');
      }
    } finally {
      submitPendingRef.current = false;
      setSubmitPending(false);
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    void form.handleSubmit(handleSubmit)(event);
  };

  return (
    <Form {...form}>
      <form onSubmit={handleFormSubmit} noValidate className="space-y-6 pt-2 text-left">
        <FormErrorSummary labels={scheduleValidationLabels} onNavigate={form.focusError} />
        {!isEdit && canShareCompanyWide && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-bold text-foreground">일정 주관</legend>
            <div className="flex flex-wrap gap-3 text-sm">
              {[
                { value: '1', label: '개인 주관' },
                { value: '2', label: '부서 공식 일정' },
                ...(!departmentOnly ? [{ value: '3', label: '전사 공식 일정' }] : []),
              ].map(({ value, label }) => (
                <label key={value} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="psnSeCd"
                    aria-label={label}
                    value={value}
                    checked={organizer === value}
                    disabled={isSavePending}
                    onChange={() => {
                      form.setValue('psnSeCd', value, { shouldDirty: true });
                      form.setValue('schdlSeCd', departmentOnly || value === '2' ? '1' : value === '3' ? '3' : '2', { shouldDirty: true });
                      if (value === '1' && user?.esntlId) removeAttendee(user.esntlId);
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {official ? '조직을 대신해 등록합니다. 내 일정에 넣으려면 나도 참석을 선택하세요.' : '부서나 전사에 공유해도 내 일정에 남습니다.'}
            </p>
          </fieldset>
        )}
        {isEdit && official && (
          <div className="space-y-2 text-sm">
            <p>{official} · 현재 담당자 {initialData?.managerNm || '미지정'}</p>
            {user?.id && initialData?.schdlPicId !== user.id && (
              <label className="flex items-center gap-2">
                <Checkbox checked={takeCharge} onCheckedChange={(checked) => setTakeCharge(checked === true)} />
                내가 담당을 인수합니다
              </label>
            )}
          </div>
        )}

        <FormField
          control={form.control}
          name="schdlNm"
          required
          render={({ field, fieldState }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">
                일정명
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  className={cn('rounded-lg text-sm font-bold tracking-tight', fieldState.error && 'border-destructive-emphasis')}
                  placeholder="예: 주간 팀 회의"
                  maxLength={300}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="allDay"
          render={({ field }) => (
            <FormItem className="flex items-center gap-2 space-y-0">
              <FormControl>
                <Checkbox checked={field.value} onCheckedChange={(checked) => toggleAllDay(checked === true)} />
              </FormControl>
              <FormLabel className="text-xs font-bold tracking-tight text-foreground">종일</FormLabel>
            </FormItem>
          )}
        />

        {/* 시각이 있으면 시작과 종료를 한 줄씩 둔다. 휴대폰 폭에서는 날짜와 시각을 두 줄로 놓는다. */}
        <div className={cn('grid gap-4', allDay ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)]')}>
          <FormField
            control={form.control}
            name="schdlBgngYmd"
            required
            render={({ field, fieldState }) => (
              <FormItem>
                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">시작일</FormLabel>
                <FormControl>
                  <Input
                    type="date"
                    className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                    value={ymdToInput(field.value)}
                    {...startEditHandlers}
                    onChange={(e) => changeStart({ ymd: inputToYmd(e.target.value) })}
                  />
                </FormControl>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
          {!allDay && (
            <FormField
              control={form.control}
              name="schdlBgngHm"
              required
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">시작 시각</FormLabel>
                  <FormControl>
                    <Input
                      type="time"
                      className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                      value={toDisplayTime(field.value)}
                      {...startEditHandlers}
                      onChange={(e) => changeStart({ hm: fromTimeInput(e.target.value) })}
                    />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                </FormItem>
              )}
            />
          )}
          <FormField
            control={form.control}
            name="schdlEndYmd"
            required
            render={({ field, fieldState }) => (
              <FormItem>
                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">종료일</FormLabel>
                <FormControl>
                  <Input
                    type="date"
                    className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                    value={ymdToInput(field.value)}
                    onChange={(e) => field.onChange(inputToYmd(e.target.value))}
                  />
                </FormControl>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
          {!allDay && (
            <FormField
              control={form.control}
              name="schdlEndHm"
              required
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">종료 시각</FormLabel>
                  <FormControl>
                    <Input
                      type="time"
                      className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                      value={toDisplayTime(field.value)}
                      onChange={(e) => field.onChange(fromTimeInput(e.target.value))}
                    />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                </FormItem>
              )}
            />
          )}
        </div>

        {!isEdit && <ScheduleRepeatFields beginYmd={beginYmd ?? ''} />}

        <FormField
          control={form.control}
          name="schdlPlcNm"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">장소</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  className="rounded-lg"
                  placeholder="예: 대회의실"
                  maxLength={100}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="schdlCn"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">내용</FormLabel>
              <FormControl>
                <Textarea
                  {...field}
                  value={field.value ?? ''}
                  className="rounded-lg min-h-[90px]"
                  placeholder="일정 상세 내용"
                  maxLength={4000}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="attendeeIds"
          render={() => (
            <FormItem>
              <fieldset className="space-y-3 rounded-lg border border-border px-4 py-3">
                <legend className="px-1 text-xs font-bold tracking-tight text-foreground">
                  {attendees.length > 0 ? `참석자 (${attendees.length}명)` : '참석자'}
                </legend>
                {official && user?.esntlId && !initialData?.attendees?.some((person) => person.esntlId === user.esntlId) && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={attendees.includes(user.esntlId)}
                      disabled={isSavePending || (!attendees.includes(user.esntlId) && attendees.length >= ATTENDEE_LIMIT)}
                      onCheckedChange={(checked) => {
                        if (!user.esntlId) return;
                        if (checked === true) {
                          form.setValue('attendeeIds', [...attendees, user.esntlId], { shouldDirty: true });
                        } else {
                          removeAttendee(user.esntlId);
                        }
                      }}
                    />
                    나도 참석
                  </label>
                )}
                {attendees.length > 0 && (
                  <ul aria-label="참석자 목록" className="flex flex-wrap gap-2">
                    {attendees.map((id) => {
                      const person = people.get(id);
                      const name = person?.userNm || (id === user?.esntlId ? user.name || '나' : '알 수 없는 사용자');
                      return (
                        <li key={id} className="flex items-center gap-1 rounded-md border border-border bg-muted/40 py-0.5 pl-2.5 pr-0.5 text-xs">
                          <span className="font-bold text-foreground">{name}</span>
                          {person?.deptNm && <span className="text-muted-foreground">{person.deptNm}</span>}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            aria-label={`${name} 참석자에서 빼기`}
                            disabled={isSavePending}
                            onClick={() => removeAttendee(id)}
                          >
                            <X size={14} aria-hidden="true" />
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <FormControl>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSavePending || attendees.length >= ATTENDEE_LIMIT}
                    onClick={() => setPickerOpen(true)}
                  >
                    <UserPlus size={14} aria-hidden="true" /> 참석자 추가
                  </Button>
                </FormControl>
                <FormDescription className="text-xs">
                  {attendees.length >= ATTENDEE_LIMIT
                    ? `참석자는 ${ATTENDEE_LIMIT}명까지 넣을 수 있습니다.`
                    : '참석자는 공유 범위와 상관없이 이 일정을 보고 참석 여부를 답합니다.'}
                </FormDescription>
              </fieldset>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        {canNotify && (
          <FormField
            control={form.control}
            name="bfhdNotiSeCd"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">미리 알림</FormLabel>
                <FormControl>
                  <NativeSelect className="rounded-lg" value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)}>
                    {reminderOptions(allDay).map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </NativeSelect>
                </FormControl>
                <FormDescription className="text-xs">
                  {reminderPassed(reminder ?? '', beginYmd ?? '', beginHm ?? '', allDay)
                    ? repeatUnit ? '알림 시각이 지난 일정에는 보내지 않습니다.' : '알림 시각이 지나 보내지 않습니다.'
                    : official
                      ? '불참하지 않은 참석자 중 시작 알림을 켠 사람만 받습니다.'
                      : '등록자와 불참하지 않은 참석자가 받습니다. 시작 알림을 끈 사람은 받지 않습니다.'}
                </FormDescription>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
        )}

        {/* 개인/부서/전사 공유 범위 — 상호배타 라디오 그룹으로 표현한다. */}
        {official ? (
          <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
            {organizer === '2'
              ? '주관 부서에 공유됩니다. 소속 부서가 있어야 등록할 수 있습니다.'
              : '모든 사용자의 달력에 표시됩니다.'}
          </p>
        ) : departmentOnly ? (
          <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs font-medium text-muted-foreground">
            부서 일정으로 저장합니다. 같은 부서원에게도 표시됩니다.
          </p>
        ) : (
        <FormField
          control={form.control}
          name="schdlSeCd"
          render={({ field }) => (
            <FormItem>
              <fieldset className="space-y-2 rounded-lg border border-border bg-muted/40 px-4 py-3">
                <legend className="px-1 text-xs font-bold tracking-tight text-foreground">공유 범위</legend>
                {([
                  { value: '2', label: '개인 일정', hint: '등록자와 참석자, 전체 일정 조회 권한이 있는 사람이 볼 수 있습니다' },
                  { value: '1', label: '부서 일정으로 공유', hint: '같은 부서원에게도 표시됩니다' },
                  // 이미 전사인 일정의 수정 창은 그 권한이 있어야 열린다.
                  ...(canShareCompanyWide || initialData?.schdlSeCd === '3'
                    ? [{ value: '3', label: '전사 일정으로 공유', hint: '모든 사용자의 달력에 표시됩니다' }]
                    : []),
                ] as const).map((option) => (
                  <label key={option.value} className="flex items-center gap-3 cursor-pointer select-none">
                    <input
                      type="radio"
                      name="schdlSeCd"
                      value={option.value}
                      aria-label={option.label}
                      className="h-4 w-4 accent-primary"
                      checked={field.value === option.value}
                      onChange={() => {
                        setSharingConfirmed(false);
                        field.onChange(option.value);
                      }}
                    />
                    <span className="text-xs font-bold tracking-tight text-foreground">
                      {option.label}
                      <span className="ml-2 font-medium text-muted-foreground">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />
        )}

        {scope === '1' || scope === '3' ? (
          <div className="space-y-2 text-sm">
            <p>
              {scope === '3' ? '전사 사용자' : isEdit && initialData?.schdlSeCd === '1' ? '기존에 공유한 부서' : '등록자의 현재 소속 부서'}
              에서 본문, 참석자와 응답을 볼 수 있습니다. 첨부파일은 파일 조회 권한이 있어야 열 수 있습니다.
            </p>
            <p className="text-muted-foreground">
              {!official && scope === '1' && '소속이 없으면 부서 미배정 사용자끼리 공유됩니다. '}
              공유만으로 참석 요청이나 시작 알림을 보내지는 않습니다. 개인 메모와 첨부를 확인하세요.
            </p>
            {expandsSharing && (
              <label className="flex items-center gap-2 font-medium">
                <Checkbox checked={sharingConfirmed} onCheckedChange={(checked) => setSharingConfirmed(checked === true)} />
                공유 대상과 내용을 확인했습니다
              </label>
            )}
          </div>
        ) : attendees.length > 0 && (
          <p className="text-sm text-muted-foreground">개인 일정으로 저장해도 초대한 참석자는 계속 볼 수 있습니다.</p>
        )}

        {isEdit && typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && (
          <AttachmentFileList
            atchFileSn={existingAtchFileSn}
            clearable
            cleared={attachments.clearedExisting}
            onToggleClear={attachments.toggleClearExisting}
            replacing={attachments.pendingFiles.length > 0}
            title="현재 첨부파일"
          />
        )}

        {canUploadAttachments && (
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-muted-foreground">
              {attachments.replacesExistingAttachment ? '새 첨부파일로 교체' : '첨부파일'}
            </span>
            <StandardFileUploader
              key={existingAtchFileSn ?? 'none'}
              onFilesChange={attachments.handleFilesChange}
              disabled={isSavePending}
            />
          </div>
        )}

        <div className="flex gap-3 pt-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={isSavePending} className="flex-1 rounded-lg font-bold">
            취소
          </Button>
          <Button type="submit" disabled={isSavePending || needsConfirmation} aria-busy={isSavePending || undefined} className="flex-[2] rounded-lg font-bold shadow-lg">
            {isSavePending ? '저장 중…' : isEdit ? '일정 수정' : '일정 등록'}
          </Button>
        </div>
      </form>
      {/* 검색 창의 제출이 React 트리를 따라 올라와 일정을 저장하지 않게 <form> 밖에 둔다. */}
      <UserPicker isOpen={isPickerOpen} onClose={() => setPickerOpen(false)} onSelect={addAttendee} title="참석자 검색" />
    </Form>
  );
}
