import { Tooltip, useControlTooltips } from "./Tooltip";
import { Button as ShadcnButton } from "../shadcn/button";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cn } from "../lib/cn";
import { pressableFeedbackClassName } from "./pressableStyles";

type IconButtonVariant = "secondary" | "ghost" | "subtle" | "danger";
type IconButtonSize = "sm" | "md";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  children: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { className, variant = "ghost", size = "md", children, title, ...props },
  ref,
) {
  const modern = useControlTooltips();
  return (
    <Tooltip label={title} menuTrigger={!!props["aria-haspopup"]}><ShadcnButton
      title={modern ? undefined : title}
      aria-label={props["aria-label"] ?? title}
      ref={ref}
      variant={variant === "secondary" ? "outline" : variant === "danger" ? "destructive" : variant === "subtle" ? "secondary" : "ghost"}
      size={size === "sm" ? "icon-xs" : "icon-sm"}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[var(--radius-6)] border disabled:pointer-events-none disabled:opacity-60",
        pressableFeedbackClassName,
        size === "sm" ? "h-[var(--control-sm,1.75rem)] w-[var(--control-sm,1.75rem)]" : "h-[var(--control-md,2rem)] w-[var(--control-md,2rem)]",
        variant === "secondary" &&
          "border-border bg-bg text-text-muted hover:border-border-strong hover:bg-bg-subtle hover:text-text",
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
      {children}
    </ShadcnButton></Tooltip>
  );
});
