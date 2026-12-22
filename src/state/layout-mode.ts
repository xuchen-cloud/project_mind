import { create } from "zustand";
import { PROJECT_SIDEBAR_WIDTH_MAX_PX } from "./ui-store";

type LayoutMode = "classic" | "modern";
const key = "mind.layout";
const themeKey = "mind.layout.theme";
export type LayoutTheme = "system" | "light" | "dark";
const savedTheme = localStorage.getItem(themeKey);
export const useLayoutMode = create<{
  mode: LayoutMode;
  theme: LayoutTheme;
  chooseTheme: (theme: LayoutTheme) => void;
  railWidth: number;
  resizeRail: (width: number) => void;
  choose: (mode: LayoutMode) => void;
}>(set => ({
  mode: localStorage.getItem(key) === "modern" ? "modern" : "classic",
  theme: savedTheme === "light" || savedTheme === "dark" ? savedTheme : "system",
  chooseTheme(theme) {
    localStorage.setItem(themeKey, theme);
    set({ theme });
  },
  railWidth: 190,
  resizeRail(width) {
    set({ railWidth: Math.max(184, Math.min(PROJECT_SIDEBAR_WIDTH_MAX_PX, Math.round(width))) });
  },
  choose(mode) {
    localStorage.setItem(key, mode);
    set({ mode });
  },
}));

export const useModernLayout = () => useLayoutMode(state => state.mode === "modern");
