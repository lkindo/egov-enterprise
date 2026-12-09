'use client';

import React from 'react';
import { useAppForm } from '@/hooks/useAppForm';
import { useWatch } from 'react-hook-form';
import * as z from 'zod';
import {
  Form,
  FormControl,
  FormErrorSummary,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { UserManage } from '@/types/foundation/user';
import { Department } from '@/services/foundation/system/DeptAdminService';
import { cn } from '@/lib/utils';
import { Zap } from 'lucide-react';
import { UserDtoSchema } from '@/types/generated-zod';

export const userSchema = UserDtoSchema.partial().extend({
  userId: UserDtoSchema.shape.userId,
  userNm: UserDtoSchema.shape.userNm,
  emlAddr: UserDtoSchema.shape.emlAddr,
  mblTelno: UserDtoSchema.shape.mblTelno,
  ognzId: UserDtoSchema.shape.ognzId,
  pswd: UserDtoSchema.shape.pswd.optional().or(z.literal('')),
});

export const createUserSchema = userSchema.extend({
  pswd: UserDtoSchema.shape.pswd,
});

export type UserFormValues = z.infer<typeof userSchema>;

const LOGIN_ID_CHECK_MESSAGES = {
  checking: '등록된 아이디를 확인하고 있습니다.',
  registered: '이미 등록된 아이디입니다.',
  unregistered: '등록된 계정이 없습니다. 등록 가능 여부는 저장할 때 확인합니다.',
  error: '아이디를 조회하지 못했습니다. 다시 확인하거나 등록을 시도하세요.',
};

interface UserManageFormProps {
  initialData?: Partial<UserManage>;
  mode: 'create' | 'edit';
  departments: Department[];
  onSubmit: (data: UserFormValues) => Promise<void>;
  onCancel: () => void;
  onCheckLoginId?: (userId: string) => Promise<boolean>;
  isPending?: boolean;
  externalBusy?: boolean;
  /** 수정에서 소속 부서를 바꾸려면 '사용자 · 부서 변경'(USER_DEPT)이 필요하다 — 서버가 같은 권한을 다시 확인한다. */
  canChangeDepartment?: boolean;
  /** 열 때 채운 값에서 바뀐 입력이 있는지 알린다 — 창을 가진 화면이 Esc·배경·X·취소에 같은 미저장 확인을 건다. */
  onDirtyChange?: (dirty: boolean) => void;
}

export function UserManageForm({
  initialData,
  mode,
  departments,
  onSubmit,
  onCancel,
  onCheckLoginId,
  isPending = false,
  externalBusy = false,
  canChangeDepartment = true,
  onDirtyChange,
}: UserManageFormProps) {
  const departmentLocked = mode === 'edit' && !canChangeDepartment;
  const schema = React.useMemo(() => {
    return mode === 'create' ? createUserSchema : userSchema;
  }, [mode]);

  const form = useAppForm(schema, {
    defaultValues: {
      userId: initialData?.userId || '',
      userNm: initialData?.userNm || '',
      emlAddr: initialData?.emlAddr || '',
      mblTelno: initialData?.mblTelno || '',
      ognzId: initialData?.ognzId || '',
      pswd: '',
    },
  });

  const { isSubmitting, isDirty } = form.formState;
  const isWritePending = isSubmitting || isPending;
  const areActionsDisabled = isWritePending || externalBusy;
  const loginId = useWatch({ control: form.control, name: 'userId' });
  const [loginIdCheck, setLoginIdCheck] = React.useState<{ id: string; status: keyof typeof LOGIN_ID_CHECK_MESSAGES } | null>(null);
  const isCheckingLoginId = loginIdCheck?.status === 'checking';
  const checkedStatus = loginIdCheck?.id === loginId ? loginIdCheck?.status : undefined;
  const canCheckLoginId = !areActionsDisabled && !isCheckingLoginId && UserDtoSchema.shape.userId.safeParse(loginId).success;

  const handleCheckLoginId = async () => {
    if (!onCheckLoginId || !canCheckLoginId) return;
    setLoginIdCheck({ id: loginId, status: 'checking' });
    try {
      const exists = await onCheckLoginId(loginId);
      setLoginIdCheck({ id: loginId, status: exists ? 'registered' : 'unregistered' });
    } catch {
      setLoginIdCheck({ id: loginId, status: 'error' });
    }
  };

  React.useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  // 폼이 사라지면(창 닫힘·다른 사용자로 다시 열기) 확인할 입력도 없다.
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // 저장 중에는 입력칸을 잠근다(아래 fieldset). 잠긴 칸에는 초점을 줄 수 없으므로 서버 필드 오류의 초점과
  // 제출 전 초점(Enter 로 제출한 입력칸 — 잠기면 브라우저가 body 로 뺀다)은 잠금이 풀린 커밋 뒤에 다시 준다.
  const serverErrorAfterUnlockRef = React.useRef<unknown>(undefined);
  const focusBeforeSubmitRef = React.useRef<Element | null>(null);

  const handleSubmit = async (values: UserFormValues) => {
    if (isPending || externalBusy) return;
    focusBeforeSubmitRef.current = document.activeElement;
    try {
      await onSubmit(values);
    } catch (error) {
      if (!form.applyServerErrors(error)) throw error;
      serverErrorAfterUnlockRef.current = error;
    }
  };

  // form 은 렌더마다 새 객체라, 잠금이 커밋되기 전에 끝난 빠른 실패에서도 제출이 끝난 커밋 뒤 한 번 돈다.
  React.useEffect(() => {
    if (isWritePending) return;
    const serverError = serverErrorAfterUnlockRef.current;
    const focusBeforeSubmit = focusBeforeSubmitRef.current;
    serverErrorAfterUnlockRef.current = undefined;
    focusBeforeSubmitRef.current = null;
    if (serverError !== undefined) {
      form.applyServerErrors(serverError);
      return;
    }
    // 그사이 사용자가 옮긴 초점은 빼앗지 않는다.
    if (focusBeforeSubmit instanceof HTMLElement && focusBeforeSubmit.isConnected && document.activeElement === document.body) {
      focusBeforeSubmit.focus();
    }
  }, [isWritePending, form]);

  return (
    <Form {...form}>
      <form
        noValidate
        onSubmit={(event) => {
          if (isPending || externalBusy) {
            event.preventDefault();
            return;
          }
          void form.handleSubmit(handleSubmit)(event);
        }}
        className="space-y-8 pt-4 text-left"
      >
        <FormErrorSummary
          labels={{
            userId: '사용자 아이디',
            userNm: '사용자 성함',
            emlAddr: '이메일 주소',
            mblTelno: '연락처',
            pswd: '초기 비밀번호',
            ognzId: '소속 부서',
          }}
          onNavigate={form.focusError}
        />
        {/* 저장 중 입력 잠금은 부모의 저장 진행(isPending)만 본다 — 클라이언트 검증 중(isSubmitting)에도 잠그면 첫 오류 칸으로 초점이 가지 못한다.
            contents 로 바꾸지 않는다: 폼의 space-y-8 은 직계 자식에만 간격을 주므로 이 묶음이 칸 사이 간격을 다시 준다. */}
        <fieldset disabled={isPending} className="min-w-0 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <FormField
              control={form.control}
              name="userId"
              required
              render={({ field, fieldState }) => (
                <FormItem>
                  <div>
                    <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                      사용자 아이디
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        readOnly={mode === 'edit'}
                        maxLength={20}
                        className={cn(
                          "rounded-lg text-xs font-mono placeholder:font-sans font-bold shadow-inner transition-all",
                          mode === 'edit' ? "bg-muted/50 border-none" : "focus:ring-4 focus:ring-primary/10",
                          fieldState.error && "border-destructive-emphasis ring-destructive/10 ring-4"
                        )}
                        placeholder="ID (4-20, 영문/숫자/_)"
                      />
                    </FormControl>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                    {mode === 'create' && onCheckLoginId && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={!canCheckLoginId}
                          aria-busy={isCheckingLoginId} onClick={() => void handleCheckLoginId()}>
                          중복 확인
                        </Button>
                        <p role="status" className="text-xs text-muted-foreground">
                          {checkedStatus && LOGIN_ID_CHECK_MESSAGES[checkedStatus]}
                        </p>
                      </div>
                    )}
                  </div>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="userNm"
              required
              render={({ field, fieldState }) => (
                <FormItem>
                  <div>
                    <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                      사용자 성함
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        maxLength={50}
                        className={cn(
                          "rounded-lg text-sm font-bold tracking-tight transition-all focus:ring-4 focus:ring-primary/10",
                          fieldState.error && "border-destructive-emphasis ring-destructive/10 ring-4"
                        )}
                        placeholder="예: 홍길동"
                      />
                    </FormControl>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                  </div>
                </FormItem>
              )}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <FormField
              control={form.control}
              name="emlAddr"
              render={({ field, fieldState }) => (
                <FormItem>
                  <div>
                    <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                      이메일 주소
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        maxLength={50}
                        className={cn(
                          "rounded-lg text-xs font-medium border-input shadow-sm transition-all focus:ring-4 focus:ring-primary/10",
                          fieldState.error && "border-destructive-emphasis ring-destructive/10 ring-4"
                        )}
                        placeholder="example@nuri.com"
                      />
                    </FormControl>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                  </div>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="mblTelno"
              render={({ field, fieldState }) => (
                <FormItem>
                  <div>
                    <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                      연락처
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        maxLength={11}
                        inputMode="tel"
                        className={cn(
                          "rounded-lg text-xs font-medium border-input shadow-sm transition-all focus:ring-4 focus:ring-primary/10",
                          fieldState.error && "border-destructive-emphasis ring-destructive/10 ring-4"
                        )}
                        placeholder="01000000000"
                      />
                    </FormControl>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                  </div>
                </FormItem>
              )}
            />
          </div>

          {mode === 'create' && (
            <FormField
              control={form.control}
              name="pswd"
              required
              render={({ field, fieldState }) => (
                <FormItem>
                  <div>
                    <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                      초기 비밀번호
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="password"
                        maxLength={100}
                        className={cn(
                          "rounded-lg text-xs border-input shadow-sm transition-all focus:ring-4 focus:ring-primary/10",
                          fieldState.error && "border-destructive-emphasis ring-destructive/10 ring-4"
                        )}
                        placeholder="영문·숫자·특수문자 포함 8~64자"
                      />
                    </FormControl>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                  </div>
                </FormItem>
              )}
            />
          )}

          <FormField
            control={form.control}
            name="ognzId"
            render={({ field, fieldState }) => (
              <FormItem>
                <div>
                  <FormLabel className="text-xs font-bold text-foreground flex items-center gap-1.5 ml-1">
                    소속 부서
                  </FormLabel>
                  <FormControl>
                    <NativeSelect
                      {...field}
                      disabled={departmentLocked}
                      aria-describedby={departmentLocked ? 'user-form-dept-locked' : undefined}
                      className={cn(
                          "w-full px-6 rounded-lg border-2 bg-muted text-xs font-bold shadow-inner transition-all",
                          fieldState.error ? "border-destructive-emphasis ring-destructive/10 ring-4" : "focus:border-ring focus:ring-4 focus:ring-primary/10"
                      )}
                    >
                      {/* 'GLOBAL' 은 내부 구현 용어라 화면에 두지 않는다(헌법 제16조 4항).
                          e2e(02-admin-system)는 이 항목을 텍스트가 아니라 index 0 으로 고른다. */}
                      <option value="">소속 없음</option>
                      {(departments || []).filter(Boolean).map((d) => (
                        <option key={d.ognzId} value={d.ognzId}>{d.ognzNm}</option>
                      ))}
                    </NativeSelect>
                  </FormControl>
                  {departmentLocked && (
                    <p id="user-form-dept-locked" className="text-xs text-muted-foreground mt-2 ml-2">
                      소속 부서를 바꾸려면 부서 변경 권한이 필요합니다.
                    </p>
                  )}
                  <FormMessage className="text-xs font-bold text-destructive-emphasis mt-2 ml-2" />
                </div>
              </FormItem>
            )}
          />
        </fieldset>

        <div className="flex w-full gap-4 pt-4 border-t border-border">
          <button 
            type="button" 
            disabled={areActionsDisabled}
            onClick={() => {
              if (!areActionsDisabled) onCancel();
            }}
            className="flex-1 h-[var(--control-h)] rounded-lg font-bold text-xs border border-border text-muted-foreground bg-card hover:bg-surface-inverse hover:text-surface-inverse-foreground dark:hover:bg-accent dark:hover:text-accent-foreground transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer flex items-center justify-center"
          >
            취소
          </button>
          <Button
            type="submit"
            disabled={areActionsDisabled}
            aria-busy={isWritePending || undefined}
            className="flex-[2] rounded-lg font-bold text-xs tracking-widest shadow-xl bg-surface-inverse text-surface-inverse-foreground hover:bg-primary hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground transition-all group"
          >
            <Zap size={18} className="group-hover:animate-pulse mr-2" />
            {isWritePending ? (mode === 'create' ? '사용자 등록 중…' : '사용자 수정 중…') : mode === 'create' ? '신규 등록' : '정보 수정'}
          </Button>
        </div>
      </form>
    </Form>
  );
}
