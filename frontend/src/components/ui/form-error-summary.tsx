"use client"

import * as React from "react"
import type { FieldErrors, FieldValues } from "react-hook-form"
import { useTranslations } from "use-intl"

import { flattenFormErrors } from "@/lib/validation/form-errors"
import { cn } from "@/lib/utils"

export type ErrorSummaryErrors = FieldErrors<FieldValues> | Record<string, unknown>

export interface FormErrorSummaryProps extends Omit<React.ComponentProps<"div">, "children"> {
  /** RHF 외의 raw form도 같은 summary를 사용할 수 있다. 생략하면 form.tsx 의 connected 버전이 FormProvider를 구독한다. */
  errors?: ErrorSummaryErrors
  labels?: Record<string, string>
  onNavigate?: (fieldName: string) => unknown
  title?: string
}

export function FormErrorSummaryView({
  errors,
  labels = {},
  onNavigate,
  title,
  className,
  ...props
}: FormErrorSummaryProps & { errors: ErrorSummaryErrors }) {
  const t = useTranslations("form")
  const titleId = React.useId()
  const entries = flattenFormErrors(errors)
  if (entries.length === 0) return null

  return (
    <div
      {...props}
      data-slot="form-error-summary"
      data-form-error-summary="true"
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className={cn(
        "rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground",
        className,
      )}
    >
      <p id={titleId} className="font-bold">
        {t("summaryCount", { count: entries.length, title: title ?? t("summaryTitle") })}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {entries.map((entry) => {
          const label = labels[entry.name] ?? entry.name
          const message = entry.message ?? t("fieldFallback")
          const isRootError = entry.name === "root" || entry.name.startsWith("root.")
          return (
            <li key={entry.name}>
              {isRootError || !onNavigate ? (
                <span><span className="font-semibold">{label}</span>: {message}</span>
              ) : (
                <button
                  type="button"
                  // 기본 inline-block 은 기준선이 마지막 줄이라 글머리표가 접힌 문구의 끝줄에 붙는다 — 위로 맞춘다.
                  className="text-left align-top break-keep [overflow-wrap:anywhere] underline decoration-current/40 underline-offset-2 hover:decoration-current focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => void onNavigate(entry.name)}
                >
                  <span className="font-semibold">{label}</span>: {message}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** RHF 런타임 없이 explicit errors 만 받는 경량 FormErrorSummary. */
export function FormErrorSummary({ errors = {}, ...props }: FormErrorSummaryProps) {
  return <FormErrorSummaryView {...props} errors={errors} />
}
