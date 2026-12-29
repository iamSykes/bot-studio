import { useEffect, useState } from 'react';

export type UpdateState =
  | { phase: 'idle' | 'checking' | 'current' }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'ready'; version: string }
  | { phase: 'error'; message: string };
export interface Prefs { notify: boolean; background: boolean }

/** Only there inside the Windows app. */
interface Bridge {
  version: string;
  pickFolder(): Promise<string | null>;
  prefs(): Promise<Prefs>;
  setPrefs(p: Partial<Prefs>): Promise<Prefs>;
  updateState(): Promise<UpdateState>;
  checkForUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  onUpdate(f: (s: UpdateState) => void): () => void;
  onGo(f: (to: { project: string; view: string }) => void): () => void;
}
export const desktop = (window as { studio?: Bridge }).studio;

export function useUpdate(): UpdateState {
  const [s, set] = useState<UpdateState>({ phase: 'idle' });
  useEffect(() => { if (!desktop) return; void desktop.updateState().then(set); return desktop.onUpdate(set); }, []);
  return s;
}
