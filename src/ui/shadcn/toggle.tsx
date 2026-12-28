// Adapted from shadcn/ui new-york-v4 (MIT). See LICENSE.md and README.md.
"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "./utils"
import * as TogglePrimitive from "@radix-ui/react-toggle"

const toggleVariants = cva("shadcn-toggle", {
  variants: { variant: { default: "shadcn-toggle--default", outline: "shadcn-toggle--outline" }, size: { default: "shadcn-toggle--size-default", sm: "shadcn-toggle--size-sm", lg: "shadcn-toggle--size-lg" } },
  defaultVariants: { variant: "default", size: "default" },
})

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
