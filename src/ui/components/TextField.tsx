import { Input } from "../shadcn/input";
import { forwardRef, type InputHTMLAttributes } from "react";

import { cn } from "../lib/cn";

type TextFieldSize = "sm" | "md";

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  fieldSize?: TextFieldSize;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { className, fieldSize = "md", ...props },
  ref,
) {
  return (
    <Input
      ref={ref}
      data-field-size={fieldSize}
      className={cn(
        "w-full rounded-[var(--radius-6)] border border-border bg-bg px-3 text-body text-text outline-none transition-[border-color,background-color,box-shadow] duration-[var(--duration-standard)] ease-[var(--ease-soft)] placeholder:text-text-soft hover:border-border-strong focus:border-accent",
        fieldSize === "sm" ? "h-[var(--control-sm,1.75rem)] px-2.5 text-ui" : "h-[var(--control-md,2rem)]",
        className,
      )}
      {...props}
    />
  );
});
