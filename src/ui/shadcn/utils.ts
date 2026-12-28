import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// These product font sizes must coexist with text-text/text-accent colors.
const merge = extendTailwindMerge({
  extend: { classGroups: {
    "font-size": ["text-caption", "text-ui", "text-body", "text-title", "text-headline", "text-display"],
  } },
});

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
