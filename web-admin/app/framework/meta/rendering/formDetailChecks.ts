import { createContext, useContext, useLayoutEffect, useState } from 'react';

type Check = () => string[];
export const DetailChecks = createContext<Set<Check> | null>(null);

export function useDetailChecks() {
  return useState(() => new Set<Check>())[0];
}

export function useDetailCheck(check: Check | null) {
  const checks = useContext(DetailChecks);
  useLayoutEffect(() => {
    if (!checks || !check) return;
    checks.add(check);
    return () => {
      checks.delete(check);
    };
  }, [checks, check]);
}
