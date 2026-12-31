"use client"

import * as React from "react"
import { useTranslations } from "use-intl"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"

function Pagination({ className, "aria-label": ariaLabel, ...props }: React.ComponentProps<"nav">) {
  const tCommon = useTranslations("common")
  return (
    <nav
      role="navigation"
      aria-label={ariaLabel ?? tCommon("paginationNav")}
      data-slot="pagination"
      className={cn("mx-auto flex w-full max-w-full justify-center", className)}
      {...props}
    />
  )
}

function PaginationContent({
  className,
  ...props
}: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      // 휴대폰 폭에서 쪽 번호가 본문보다 길면 줄을 바꿔 가로로 넘치지 않는다.
      className={cn("flex flex-row flex-wrap items-center justify-center gap-1", className)}
      {...props}
    />
  )
}

function PaginationItem({ ...props }: React.ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />
}

import { type VariantProps } from "class-variance-authority"

// 이 저장소의 쪽 이동은 모두 화면 상태만 바꿔 갈 주소가 없다. href="#" 링크로 두면 새 탭 열기·주소 복사가
// 어느 쪽에서도 현재 주소의 '#' 만 얻으므로 단추로 그린다(이름은 shadcn 원본의 PaginationLink 를 따른다).
type PaginationLinkProps = {
  isActive?: boolean
} & Pick<VariantProps<typeof buttonVariants>, "size"> &
  React.ComponentProps<"button">

function PaginationLink({
  className,
  isActive,
  size = "icon",
  ...props
}: PaginationLinkProps) {
  return (
    <button
      type="button"
      aria-current={isActive ? "page" : undefined}
      data-slot="pagination-link"
      data-active={isActive}
      className={cn(
        buttonVariants({
          variant: isActive ? "outline" : "ghost",
          size,
        }),
        className
      )}
      {...props}
    />
  )
}

function PaginationPrevious({
  className,
  "aria-label": ariaLabel,
  ...props
}: React.ComponentProps<typeof PaginationLink>) {
  const tCommon = useTranslations("common")
  return (
    <PaginationLink
      aria-label={ariaLabel ?? tCommon("paginationPrevAria")}
      size="default"
      className={cn("gap-1 px-2.5 sm:pl-2.5", className)}
      {...props}
    >
      <ChevronLeftIcon />
      <span className="hidden sm:block">{tCommon("paginationPrev")}</span>
    </PaginationLink>
  )
}

function PaginationNext({
  className,
  "aria-label": ariaLabel,
  ...props
}: React.ComponentProps<typeof PaginationLink>) {
  const tCommon = useTranslations("common")
  return (
    <PaginationLink
      aria-label={ariaLabel ?? tCommon("paginationNextAria")}
      size="default"
      className={cn("gap-1 px-2.5 sm:pr-2.5", className)}
      {...props}
    >
      <span className="hidden sm:block">{tCommon("paginationNext")}</span>
      <ChevronRightIcon />
    </PaginationLink>
  )
}

function PaginationEllipsis({
  className,
  ...props
}: React.ComponentProps<"span">) {
  const tCommon = useTranslations("common")
  return (
    <span
      data-slot="pagination-ellipsis"
      className={cn("flex size-9 items-center justify-center", className)}
      {...props}
    >
      <MoreHorizontalIcon className="size-4" aria-hidden="true" />
      <span className="sr-only">{tCommon("paginationMore")}</span>
    </span>
  )
}

export {
  Pagination,
  PaginationContent,
  PaginationLink,
  PaginationItem,
  PaginationPrevious,
  PaginationNext,
  PaginationEllipsis,
}
