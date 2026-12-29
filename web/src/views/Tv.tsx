import { useEffect, useState, type ReactNode } from 'react';
import { useStudio } from '../store';
import { Wall } from './Wall';

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const tiles = () => [...document.querySelectorAll<HTMLElement>('[data-tile]')];

/** The nearest tile in the direction of the arrow. Being off to the side counts more than being far away. */
function next(from: HTMLElement, [dx, dy]: [number, number]): HTMLElement | undefined {
  const mid = (e: HTMLElement) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] as const; };
  const [x, y] = mid(from);
  const far = (e: HTMLElement) => { const [a, b] = mid(e), along = (a - x) * dx + (b - y) * dy; return along > 8 ? along + 2 * Math.abs((a - x) * dy + (b - y) * dx) : Infinity; };
  return tiles().filter((e) => e !== from && far(e) < Infinity).sort((a, b) => far(a) - far(b))[0];
}

/** Theater on a TV, for a remote: arrows move, OK fills the screen with one tile, Back returns. */
export function Tv({ signIn }: { signIn: ReactNode }) {
  const { link, studio } = useStudio();
  const [picked, setPicked] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    const back = () => { if (!picked) return false; setPicked(null); return true; };
    (window as { studioBack?: () => boolean }).studioBack = back;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input')) return;
      if (e.key === 'Escape') back();
      const way = ARROWS[e.key];
      if (!way || !tiles().length) return; // on the sign-in page the TV moves by itself
      e.preventDefault();
      const at = document.activeElement as HTMLElement;
      const to = at.matches('[data-tile]') ? next(at, way) : tiles()[0];
      to?.focus({ preventScroll: true });
      to?.scrollIntoView({ block: 'nearest' });
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [picked]);
  // A remote has no pointer, so something is always selected, also after a tile has gone.
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) (tiles().find((t) => t.dataset.tile === last) ?? tiles()[0])?.focus(); });
  if (link === 'locked') return signIn;
  if (!studio) return <main className="grid h-dvh place-content-center text-soft">Connecting to your PC…</main>;
  const problem = link === 'lost' ? 'Connection lost. Trying again…' : studio.config_error;
  return (
    <main className="tv flex h-dvh flex-col bg-rail p-[2.5vmin]">
      {problem && <p role="alert" className="shrink-0 pb-2 text-bad">{problem}</p>}
      <div className="min-h-0 flex-1"><Wall tv={{ picked, pick: (k) => { setLast(k); setPicked(picked ? null : k); } }} /></div>
    </main>
  );
}
