"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { formatYmdDash } from "@/lib/date-format"
import { koreanToday } from "@/lib/date/today-ymd"
import { buttonVariants } from "@/components/ui/button"

export interface CalendarDayModifiers {
  today: boolean
  selected: boolean
  outside: boolean
  disabled: boolean
  [key: string]: boolean
}

export type CalendarClassNameKey =
  | "months"
  | "month"
  | "month_caption"
  | "caption_label"
  | "nav"
  | "button_previous"
  | "button_next"
  | "month_grid"
  | "weekdays"
  | "weekday"
  | "week"
  | "day"
  | "day_button"
  | "range_end"
  | "selected"
  | "today"
  | "outside"
  | "disabled"
  | "range_middle"
  | "hidden"

type DateMatcher = boolean | Date[] | ((date: Date) => boolean)

export interface CalendarProps {
  mode?: "single"
  selected?: Date
  onSelect?: (date: Date | undefined) => void
  month?: Date
  defaultMonth?: Date
  onMonthChange?: (month: Date) => void
  fixedWeeks?: boolean
  showOutsideDays?: boolean
  autoFocus?: boolean
  disabled?: DateMatcher
  modifiers?: Record<string, Date[] | ((date: Date) => boolean)>
  modifiersClassNames?: Record<string, string>
  modifiersLabels?: Record<string, string>
  className?: string
  classNames?: Partial<Record<CalendarClassNameKey, string>>
  labels?: {
    labelDayButton?: (date: Date, modifiers: CalendarDayModifiers) => string
    labelPrevious?: () => string
    labelNext?: () => string
  }
  formatters?: {
    formatDay?: (date: Date) => string
  }
  timeZone?: string
  locale?: unknown
}

const WEEKDAY = new Intl.DateTimeFormat("ko-KR", { weekday: "long" })
const WEEKDAY_SHORT = ["일", "월", "화", "수", "목", "금", "토"] as const
const WEEKDAY_FULL = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"] as const

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

// 대상 달에 같은 날이 없으면(1월 31일 → 2월) 그 달 말일로 자른다 — Date 의 넘침 보정에 맡기면 한 달을 건너뛴다.
function shiftMonthClamped(date: Date, delta: number): Date {
  const lastDay = new Date(date.getFullYear(), date.getMonth() + delta + 1, 0).getDate()
  return new Date(date.getFullYear(), date.getMonth() + delta, Math.min(date.getDate(), lastDay))
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function matchesDate(date: Date, matcher: DateMatcher | undefined): boolean {
  if (!matcher) return false
  if (typeof matcher === "boolean") return matcher
  if (typeof matcher === "function") return matcher(date)
  return matcher.some((candidate) => isSameCalendarDay(date, candidate))
}

function buildMonthWeeks(monthStart: Date, fixedWeeks: boolean): Date[][] {
  const year = monthStart.getFullYear()
  const monthIndex = monthStart.getMonth()
  const firstWeekday = monthStart.getDay()
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
  const totalWeeks = fixedWeeks ? 6 : Math.ceil((firstWeekday + daysInMonth) / 7)
  const weeks: Date[][] = []

  for (let weekIndex = 0; weekIndex < totalWeeks; weekIndex++) {
    const week: Date[] = []
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const dayNumber = weekIndex * 7 + dayOffset - firstWeekday + 1
      week.push(new Date(year, monthIndex, dayNumber))
    }
    weeks.push(week)
  }

  return weeks
}

const DEFAULT_CLASS_NAMES: Record<CalendarClassNameKey, string> = {
  months: "flex flex-col sm:flex-row space-y-4 sm:space-x-4 sm:space-y-0",
  month: "space-y-4",
  month_caption: "flex justify-center pt-1 relative items-center h-7",
  caption_label: "text-sm font-medium",
  nav: "flex items-center",
  button_previous: cn(
    buttonVariants({ variant: "outline" }),
    "h-7 w-7 bg-transparent p-0",
    "absolute left-1 top-1",
  ),
  button_next: cn(
    buttonVariants({ variant: "outline" }),
    "h-7 w-7 bg-transparent p-0",
    "absolute right-1 top-1",
  ),
  month_grid: "w-full border-collapse space-y-1",
  weekdays: "flex",
  weekday: "text-muted-foreground rounded-md w-9 font-normal text-[0.8rem]",
  week: "flex w-full mt-2",
  day: "h-9 w-9 text-center text-sm p-0 relative [&:has([aria-selected].day-range-end)]:rounded-r-md [&:has([aria-selected].day-outside)]:bg-accent/50 [&:has([aria-selected])]:bg-accent first:[&:has([aria-selected])]:rounded-l-md last:[&:has([aria-selected])]:rounded-r-md focus-within:relative focus-within:z-20",
  day_button: cn(
    buttonVariants({ variant: "ghost" }),
    "e2e-day-button",
    "h-9 w-9 p-0 font-normal aria-selected:opacity-100",
  ),
  range_end: "day-range-end",
  selected:
    "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground",
  today: "bg-accent text-accent-foreground",
  outside:
    "day-outside text-muted-foreground aria-selected:bg-accent/50 aria-selected:text-muted-foreground",
  disabled: "text-muted-foreground opacity-50",
  range_middle: "aria-selected:bg-accent aria-selected:text-accent-foreground",
  hidden: "invisible",
}

function Calendar({
  selected,
  onSelect,
  month,
  defaultMonth,
  onMonthChange,
  fixedWeeks = false,
  showOutsideDays = true,
  autoFocus = false,
  disabled,
  modifiers,
  modifiersClassNames,
  modifiersLabels,
  className,
  classNames,
  labels,
  formatters,
  timeZone,
}: CalendarProps) {
  const [uncontrolledMonth, setUncontrolledMonth] = React.useState<Date>(() =>
    startOfMonth(month ?? defaultMonth ?? selected ?? koreanToday()),
  )
  const [focusedDayIso, setFocusedDayIso] = React.useState<string | null>(null)
  const gridRef = React.useRef<HTMLTableElement>(null)

  React.useEffect(() => {
    if (!autoFocus || !gridRef.current) return
    const target =
      gridRef.current.querySelector<HTMLButtonElement>('button[data-selected="true"]:not(:disabled)') ??
      gridRef.current.querySelector<HTMLButtonElement>('button[tabindex="0"]:not(:disabled)') ??
      gridRef.current.querySelector<HTMLButtonElement>("button:not(:disabled)")
    target?.focus()
  }, [autoFocus])

  const displayMonth = startOfMonth(month ?? uncontrolledMonth)
  const merged = { ...DEFAULT_CLASS_NAMES, ...classNames }
  // 오늘은 브라우저 시간대가 아니라 한국 날짜다 — 다른 시간대의 브라우저에서도 서버의 날짜 판정과 같은 칸을 가리킨다.
  const today = koreanToday()
  const weeks = buildMonthWeeks(displayMonth, fixedWeeks)
  const captionText = `${displayMonth.getFullYear()}년 ${displayMonth.getMonth() + 1}월`

  const visibleMonthIso = (d: Date) =>
    d.getFullYear() === displayMonth.getFullYear() && d.getMonth() === displayMonth.getMonth()
  const activeTabDayIso =
    (focusedDayIso && weeks.some((w) => w.some((d) => formatYmdDash(d) === focusedDayIso)) ? focusedDayIso : null) ??
    (selected && visibleMonthIso(selected) ? formatYmdDash(selected) : null) ??
    (visibleMonthIso(today) ? formatYmdDash(today) : null) ??
    formatYmdDash(displayMonth)

  // 기본 서식과 브라우저 시간대를 쓸 때는 보이는 숫자를 버튼 텍스트 맨 앞에 두어 WCAG 2.5.3
  // (label-content-name-mismatch)을 지킨다. 호출자가 이름·서식·시간대를 직접 넘기면 aria-label 경로로 둔다.
  const useSrOnlyContentName =
    !labels?.labelDayButton && !formatters?.formatDay && !timeZone

  const moveMonth = (delta: number) => {
    const next = new Date(displayMonth.getFullYear(), displayMonth.getMonth() + delta, 1)
    if (month === undefined) {
      setUncontrolledMonth(next)
    }
    onMonthChange?.(next)
  }

  const moveFocusToDate = (target: Date) => {
    const nextIso = formatYmdDash(target)
    setFocusedDayIso(nextIso)
    if (
      target.getFullYear() !== displayMonth.getFullYear() ||
      target.getMonth() !== displayMonth.getMonth()
    ) {
      const nextMonth = new Date(target.getFullYear(), target.getMonth(), 1)
      if (month === undefined) {
        setUncontrolledMonth(nextMonth)
      }
      onMonthChange?.(nextMonth)
    }
    requestAnimationFrame(() => {
      gridRef.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${nextIso}"] button:not(:disabled)`)
        ?.focus()
    })
  }

  const handleDayKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, date: Date) => {
    let target: Date | null = null
    switch (event.key) {
      case "ArrowLeft":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1)
        break
      case "ArrowRight":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
        break
      case "ArrowUp":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 7)
        break
      case "ArrowDown":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7)
        break
      case "Home":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay())
        break
      case "End":
        target = new Date(date.getFullYear(), date.getMonth(), date.getDate() + (6 - date.getDay()))
        break
      case "PageUp":
        target = shiftMonthClamped(date, -1)
        break
      case "PageDown":
        target = shiftMonthClamped(date, 1)
        break
      default:
        return
    }
    event.preventDefault()
    moveFocusToDate(target)
  }

  return (
    <div className={cn("p-3", className)}>
      <div className={merged.months}>
        <div className={cn("relative", merged.month)}>
          <div className={merged.month_caption}>
            <span className={merged.caption_label}>{captionText}</span>
            <nav className={merged.nav} aria-label="달력 월 이동">
              <button
                type="button"
                className={merged.button_previous}
                aria-label={labels?.labelPrevious?.() ?? "이전 달"}
                onClick={() => moveMonth(-1)}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={merged.button_next}
                aria-label={labels?.labelNext?.() ?? "다음 달"}
                onClick={() => moveMonth(1)}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </nav>
          </div>

          <table ref={gridRef} role="grid" className={merged.month_grid} aria-label={captionText}>
            <thead>
              <tr className={merged.weekdays}>
                {WEEKDAY_SHORT.map((shortName, index) => (
                  <th
                    key={shortName}
                    scope="col"
                    aria-label={WEEKDAY_FULL[index]}
                    className={merged.weekday}
                  >
                    {shortName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week, weekIdx) => (
                <tr key={`week-${weekIdx}`} className={merged.week}>
                  {week.map((date) => {
                    const isOutside =
                      date.getFullYear() !== displayMonth.getFullYear() ||
                      date.getMonth() !== displayMonth.getMonth()
                    if (isOutside && !showOutsideDays) {
                      return (
                        <td
                          key={date.toISOString()}
                          aria-hidden="true"
                          className={cn(merged.day, merged.hidden)}
                        />
                      )
                    }

                    const isSelected = Boolean(selected && isSameCalendarDay(date, selected))
                    const isToday = isSameCalendarDay(date, today)
                    const isDisabled = matchesDate(date, disabled)
                    const customModifierClasses: string[] = []
                    const dayModifiers: CalendarDayModifiers = {
                      today: isToday,
                      selected: isSelected,
                      outside: isOutside,
                      disabled: isDisabled,
                    }

                    let state = `${isToday ? ", 오늘" : ""}${isSelected ? ", 선택됨" : ""}`
                    if (modifiers) {
                      for (const [key, matcher] of Object.entries(modifiers)) {
                        const matched = matchesDate(date, matcher)
                        dayModifiers[key] = matched
                        if (matched && modifiersLabels?.[key]) state += `, ${modifiersLabels[key]}`
                        if (matched && modifiersClassNames?.[key]) {
                          customModifierClasses.push(modifiersClassNames[key])
                        }
                      }
                    }

                    const explicitLabel = labels?.labelDayButton
                      ? labels.labelDayButton(date, dayModifiers)
                      : !useSrOnlyContentName
                        ? `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일 ${WEEKDAY.format(date)}${state}`
                        : undefined

                    const visibleDay = formatters?.formatDay
                      ? formatters.formatDay(date)
                      : date.getDate()

                    const dayIso = formatYmdDash(date)

                    return (
                      <td
                        key={dayIso}
                        role="gridcell"
                        data-day={dayIso}
                        aria-selected={isSelected || undefined}
                        className={cn(
                          merged.day,
                          isOutside && merged.outside,
                          isSelected && !isOutside && "bg-accent first:rounded-l-md last:rounded-r-md",
                          isSelected && isOutside && "bg-accent/50",
                          ...customModifierClasses,
                        )}
                      >
                        <button
                          type="button"
                          disabled={isDisabled}
                          tabIndex={dayIso === activeTabDayIso ? 0 : -1}
                          data-selected={isSelected ? "true" : undefined}
                          aria-label={explicitLabel}
                          // 선택 표시를 맨 뒤에 둔다 — 호출부 modifier·인접 월 글자색이 선택 칩(bg-primary) 위의 글자색을 덮지 않게 한다.
                          className={cn(
                            merged.day_button,
                            isToday && merged.today,
                            isOutside && merged.outside,
                            isDisabled && merged.disabled,
                            ...customModifierClasses,
                            isSelected && merged.selected,
                          )}
                          onFocus={() => setFocusedDayIso(dayIso)}
                          onKeyDown={(event) => handleDayKeyDown(event, date)}
                          onClick={() => {
                            if (isDisabled) return
                            setFocusedDayIso(dayIso)
                            onSelect?.(isSelected ? undefined : new Date(date))
                          }}
                        >
                          {visibleDay}
                          {useSrOnlyContentName ? (
                            <span className="sr-only">
                              {`일 ${WEEKDAY.format(date)}, ${date.getFullYear()}년 ${date.getMonth() + 1}월${state}`}
                            </span>
                          ) : null}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
Calendar.displayName = "Calendar"

export { Calendar }
