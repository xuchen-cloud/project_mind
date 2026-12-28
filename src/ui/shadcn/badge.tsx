// Adapted from shadcn/ui new-york-v4 (MIT). See LICENSE.md and README.md.
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "./utils"
import * as Slot from "@radix-ui/react-slot"

const badgeVariants = cva("shadcn-badge", {
  variants: { variant: { default: "shadcn-badge--default", secondary: "shadcn-badge--secondary", destructive: "shadcn-badge--destructive", outline: "shadcn-badge--outline", ghost: "shadcn-badge--ghost", link: "shadcn-badge--link" } },
  defaultVariants: { variant: "default" },
})

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
