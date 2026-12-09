import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"
import { Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius)] text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        // 호버 면은 반투명(/90)이 아니라 전경색 쪽으로 10% 섞은 불투명 색이다 — 반투명은 아래 면이 비쳐
        //   krds 라이트·premium 다크에서 흰/어두운 글자가 4.5:1 아래로 내려간다. 섞은 색은 바탕과 무관하게 AA 다.
        default: "bg-primary text-primary-foreground hover:bg-[color-mix(in_oklab,var(--color-primary)_90%,var(--color-foreground))]",
        destructive:
          "bg-destructive text-white hover:bg-[color-mix(in_oklab,var(--color-destructive)_90%,var(--color-foreground))] dark:bg-destructive/60",
        outline:
          "border border-border bg-background text-muted-foreground shadow-xs hover:bg-surface-inverse hover:text-surface-inverse-foreground dark:bg-input-fill/30 dark:border-input-fill transition-all",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "text-muted-foreground hover:bg-muted hover:text-foreground transition-all",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-[var(--control-h)] px-4 py-2 has-[>svg]:px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-sm has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--control-h-sm)] rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-[var(--control-h)]",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-[var(--control-h-sm)]",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    isLoading?: boolean
  }
>(({ className, variant, size, asChild = false, isLoading = false, children, ...props }, ref) => {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      {...props}
      // 로딩 중 잠금은 호출자가 넘긴 disabled(false 포함)가 덮지 못하도록 펼침 뒤에 둔다.
      disabled={isLoading || props.disabled}
    >
      {asChild ? (
        children
      ) : (
        <span className="flex items-center gap-2">
          {isLoading ? <Loader2 className="animate-spin" /> : null}
          {children}
        </span>
      )}
    </Comp>
  )
})
Button.displayName = "Button"

export { Button, buttonVariants }
