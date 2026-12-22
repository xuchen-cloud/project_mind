import { createContext, useContext } from "react";

export type LayoutSearchScope = "project" | "workspace";
export const LayoutSearchContext = createContext<(scope: LayoutSearchScope) => void>(() => {});
export const useLayoutSearch = () => useContext(LayoutSearchContext);
