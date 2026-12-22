import { useLayoutEffect } from "react";
import { useLayoutMode } from "../../state/layout-mode";

export function useLayoutTheme(modern: boolean) {
  const theme = useLayoutMode(state => state.theme);
  useLayoutEffect(() => {
    if (!modern) return;
    const root = document.documentElement;
    const body = document.body;
    const previousTheme = root.dataset.theme;
    const previousDsh = body.getAttribute("data-ds-dark-theme");
    const system = theme === "system" ? window.matchMedia?.("(prefers-color-scheme: dark)") : null;
    const apply = () => {
      const dark = theme === "dark" || !!system?.matches;
      root.dataset.theme = dark ? "dark" : "light";
      if (!dark) body.removeAttribute("data-ds-dark-theme");
    };
    root.classList.add("mind-modern");
    apply();
    system?.addEventListener?.("change", apply);
    return () => {
      system?.removeEventListener?.("change", apply);
      root.classList.remove("mind-modern");
      if (previousTheme === undefined) delete root.dataset.theme;
      else root.dataset.theme = previousTheme;
      if (previousDsh !== null) body.setAttribute("data-ds-dark-theme", previousDsh);
    };
  }, [modern, theme]);
}
