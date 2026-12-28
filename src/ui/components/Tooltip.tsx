import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { Tooltip as TooltipRoot, TooltipProvider, TooltipTrigger, TooltipContent } from "../shadcn/tooltip";

// A single provider shares hover timing across adjacent controls. Standalone
// renderers (including Office and Markdown) need no application preferences.
const TooltipContext = createContext(false);

export function ControlTooltips({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return (
    <TooltipContext.Provider value={enabled}>
      <TooltipProvider>{children}</TooltipProvider>
    </TooltipContext.Provider>
  );
}

export function useControlTooltips() {
  return useContext(TooltipContext);
}

/** Restoring focus from a menu must not add another Escape dismissal layer. */
export function Tooltip({ children, label, menuTrigger }: {
  children: ReactElement;
  label?: string;
  menuTrigger?: boolean;
}) {
  const enabled = useControlTooltips();
  if (!enabled || !label) return children;
  return (
    <TooltipRoot>
      <TooltipTrigger asChild onFocus={menuTrigger ? event => event.preventDefault() : undefined}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </TooltipRoot>
  );
}
