import { Button as ShadcnButton } from "../shadcn/button";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "../lib/cn";
import { pressableFeedbackClassName } from "./pressableStyles";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "subtle" | "danger" | "layout";
export type ButtonSize = "sm" | "md" | "layout";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

export function Button({
  className,
  variant = "secondary",
  size = "md",
  block = false,
  leadingIcon,
  trailingIcon,
  children,
  ...props
}: ButtonProps) {
  return (
    <ShadcnButton
      data-button-variant={variant}
      variant={variant === "layout" ? "layout" : variant === "primary" ? "default" : variant === "secondary" ? "outline" : variant === "danger" ? "destructive" : variant === "subtle" ? "secondary" : "ghost"}
      size={size === "layout" ? "layout" : size === "sm" ? "xs" : "sm"}
      className={cn(
        "disabled:pointer-events-none disabled:opacity-60",
        variant !== "layout" && "inline-flex items-center justify-center gap-2 rounded-[var(--radius-6)] border text-ui font-medium",
        variant !== "layout" && pressableFeedbackClassName,
        size !== "layout" && (size === "sm" ? "h-[var(--control-sm,1.75rem)] px-2.5" : "h-[var(--control-md,2rem)] px-3"),
        block && "w-full",
        variant === "primary" &&
          "border-text bg-text text-bg hover:border-text hover:opacity-95",
        variant === "secondary" &&
          "border-border bg-bg text-text hover:border-border-strong hover:bg-bg-subtle",
        variant === "ghost" &&
          "border-transparent bg-transparent text-text-muted hover:bg-bg-hover hover:text-text",
        variant === "subtle" &&
          "border-transparent bg-bg-muted text-text-muted hover:bg-bg-hover hover:text-text",
        variant === "danger" &&
          "border-transparent bg-transparent text-danger hover:bg-[color-mix(in_srgb,var(--color-danger)_9%,transparent)]",
        className,
      )}
      {...props}
    >
      {leadingIcon ? <span className="shrink-0">{leadingIcon}</span> : null}
      {children}
      {trailingIcon ? <span className="shrink-0">{trailingIcon}</span> : null}
    </ShadcnButton>
  );
}
