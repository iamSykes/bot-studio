import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode, SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Decision, Severity } from '@studio/shared/protocol';
import type { BotState, RunState } from '@studio/shared/state';

const BOT = { running: 'Working', waiting_approval: 'Needs approval', rate_limited: 'At limit', error: 'Stopped', idle: 'Idle' } as const;
export const botWord = (b: BotState) => (b.stale ? 'No signal' : b.paused && b.status === 'idle' ? 'Paused' : BOT[b.status]);
export const runWord = (r: RunState) => (r.overdue ? 'Over limit' : { running: 'Running', passed: 'Passed', failed: 'Failed', cancelled: 'Cancelled' }[r.status]);
export const SEVERITY: Record<Severity, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' };
export const VERDICT: Record<Decision, string> = { approved: 'Approved', changes_requested: 'Changes requested', paused: 'Paused' };
export const severityInk = (s: Severity) => (s === 'critical' ? 'text-bad' : s === 'warning' ? 'text-fg' : 'text-faint');

const VARIANT = {
  primary: 'bg-fg text-page hover:bg-white',
  plain: 'bg-raised text-fg hover:bg-[#2e2e31]',
  quiet: 'text-soft hover:bg-raised hover:text-fg',
  danger: 'bg-raised text-bad hover:bg-[#2e2e31]',
};
export function Button({ variant = 'plain', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANT }) {
  return <button type="button" {...rest} className={`inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 max-lg:h-11 ${VARIANT[variant]} ${className}`} />;
}
export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <select {...rest} className="h-8 w-full min-w-0 appearance-none truncate rounded-lg bg-transparent pr-7 pl-2 text-[13px] transition-colors duration-150 hover:bg-raised disabled:opacity-40 max-lg:h-11">{children}</select>
      <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-faint" />
    </span>
  );
}
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`h-6 w-10 shrink-0 rounded-full p-0.5 transition-colors duration-150 disabled:opacity-40 ${on ? 'bg-fg' : 'bg-[#48484c]'}`}>
      <span className={`block size-5 rounded-full transition-transform duration-150 ease-out ${on ? 'translate-x-4 bg-page' : 'bg-fg'}`} />
    </button>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="max-w-[60ch] p-6"><p>{title}</p>{children && <div className="mt-1 text-soft">{children}</div>}</div>;
}
export const PaneTitle = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => <header className="flex h-11 shrink-0 items-center justify-between gap-3 px-4"><h2>{children}</h2>{aside && <span className="num text-[13px] text-faint">{aside}</span>}</header>;
export const Code = ({ children }: { children: ReactNode }) => <code className="font-mono text-[12.5px] [overflow-wrap:anywhere] text-fg select-all">{children}</code>;

/** Up and down arrows move between the buttons of a list. */
export function listKeys(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-item]')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = items[at + (e.key === 'ArrowDown' ? 1 : -1)];
  if (at >= 0 && next) { e.preventDefault(); next.focus(); }
}
