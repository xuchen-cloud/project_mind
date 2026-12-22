import { createContext, type ComponentType } from 'react';

export type HostFileIcon = ComponentType<{name: string; size?: number; className?: string}>;
export const HostFileIconContext = createContext<HostFileIcon | undefined>(undefined);
export const HostFileIconProvider = HostFileIconContext.Provider;
