import { createContext } from 'react';
export type PickHandler = (id: string, value?: string, artwork?: boolean) => void;
export const PaperPick = createContext<PickHandler | undefined>(undefined);
