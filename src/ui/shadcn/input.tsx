// Adapted from shadcn/ui new-york-v4 (MIT). See LICENSE.md and README.md.
import * as React from "react"
import { cn } from "./utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn("shadcn-input", className)}
      {...props}
    />
  )
}

export { Input }
