"use client"

import * as React from "react"
import { CheckIcon, MinusIcon } from "lucide-react"

import { cn } from "@/lib/utils"

export type CheckedState = boolean | "indeterminate"

export interface CheckboxProps
  extends Omit<React.ComponentProps<"button">, "checked" | "defaultChecked" | "onChange"> {
  checked?: CheckedState
  defaultChecked?: CheckedState
  onCheckedChange?: (checked: CheckedState) => void
  required?: boolean
}

/**
 * Radix Checkbox 를 쓰지 않고 의존성 없는 WAI-ARIA `<button role="checkbox">` 로 구현한다.
 * `StandardDataTable` 등 ~45개 화면에서 참조될 때 Turbopack 이 `radix-ui` Checkbox 프리미티브를
 * 라우트 청크 46개에 중복 번들링해 gzip 약 96KB 를 낭비하는 문제를 제거한다(recipient-picker.tsx 선례).
 * 숨은 네이티브 `<input>` 은 두지 않으므로 네이티브 form 제출·constraint validation·form reset 은 제공하지 않으며,
 * `required` prop 은 `aria-required` 속성만 부여한다.
 */
function Checkbox({
  className,
  checked,
  defaultChecked,
  onCheckedChange,
  required,
  disabled,
  onClick,
  onKeyDown,
  ...props
}: CheckboxProps) {
  const isControlled = checked !== undefined
  const [uncontrolled, setUncontrolled] = React.useState<CheckedState>(defaultChecked ?? false)
  const current: CheckedState = isControlled ? checked : uncontrolled
  const state = current === "indeterminate" ? "indeterminate" : current ? "checked" : "unchecked"
  const ariaChecked = current === "indeterminate" ? "mixed" : current

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={ariaChecked}
      aria-required={required || undefined}
      data-slot="checkbox"
      data-state={state}
      data-disabled={disabled ? "" : undefined}
      disabled={disabled}
      className={cn(
        "peer border-input dark:bg-input-fill/30 data-[state=checked]:bg-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=checked]:text-primary-foreground dark:data-[state=checked]:bg-primary data-[state=checked]:border-primary focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive-emphasis size-4 shrink-0 rounded-sm border shadow-xs transition-shadow focus-visible:outline-hidden focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        if (!e.defaultPrevented && e.key === "Enter") {
          e.preventDefault()
        }
      }}
      onClick={(e) => {
        onClick?.(e)
        if (e.defaultPrevented || disabled) return
        const next: CheckedState = current === "indeterminate" ? true : !current
        if (!isControlled) setUncontrolled(next)
        onCheckedChange?.(next)
      }}
      {...props}
    >
      {(current === true || current === "indeterminate") && (
        <span
          data-slot="checkbox-indicator"
          data-state={state}
          className="grid place-content-center text-current transition-none"
        >
          {current === "indeterminate" ? (
            <MinusIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <CheckIcon className="size-3.5" aria-hidden="true" />
          )}
        </span>
      )}
    </button>
  )
}

export { Checkbox }
