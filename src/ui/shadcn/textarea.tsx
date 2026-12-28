// Adapted from shadcn/ui new-york-v4 (MIT). See LICENSE.md and README.md.
import * as React from "react"
import { cn } from "./utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "shadcn-textarea",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
