// Adapted from shadcn/ui new-york-v4 (MIT). See LICENSE.md and README.md.
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "./utils"
import * as Slot from "@radix-ui/react-slot"

const buttonVariants = cva("shadcn-button", {
  variants: {
    variant: { layout: "shadcn-button--layout", default: "shadcn-button--default", destructive: "shadcn-button--destructive", outline: "shadcn-button--outline", secondary: "shadcn-button--secondary", ghost: "shadcn-button--ghost", link: "shadcn-button--link" },
    size: { layout: "shadcn-button--size-layout", default: "shadcn-button--size-default", xs: "shadcn-button--size-xs", sm: "shadcn-button--size-sm", lg: "shadcn-button--size-lg", icon: "shadcn-button--size-icon", "icon-xs": "shadcn-button--size-icon-xs", "icon-sm": "shadcn-button--size-icon-sm", "icon-lg": "shadcn-button--size-icon-lg" },
  },
  defaultVariants: { variant: "default", size: "default" },
})

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
