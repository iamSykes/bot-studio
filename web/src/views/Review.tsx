import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import type { Decision } from '@studio/shared/protocol';
import type { History, ReviewState } from '@studio/shared/state';
import { botName, dateTime } from '../lib';
import { api, mediaUrl, projectUrl, useShell } from '../store';
import { Button, Code, Empty, listKeys, PaneTitle, VERDICT } from '../ui';
import { useProjectData } from './Overview';

const PASS = { art: 'Art', ui: 'UI', level_theme: 'Level theme', lighting: 'Lighting', clipping: 'Clipping' };
const kindLabel = (r: ReviewState) => (r.kind === 'before_after' ? PASS[r.pass] : r.kind === 'playblast' ? 'Playblast' : 'Question');

/** A box of a given shape, as large as the space allows. */
const Fit = ({ ratio, children }: { ratio: number; children: ReactNode }) => (
  <div className="grid min-h-0 flex-1 place-items-center overflow-hidden bg-well [container-type:size] max-lg:h-[min(60dvh,var(--full))] max-lg:flex-none" style={{ '--full': `calc(100vw / ${ratio})` } as CSSProperties}><div className="relative" style={{ aspectRatio: ratio, width: `min(100cqw, calc(100cqh * ${ratio}))` }}>{children}</div></div>
);

function Compare({ before, after }: { before: string; after: string }) {
  const [x, setX] = useState(50);
  const [missing, setMissing] = useState<string[]>([]);
  const [ratio, setRatio] = useState(16 / 9);
  const box = useRef<HTMLDivElement>(null);
  const move = (e: PointerEvent) => {
    if (e.type === 'pointermove' && !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const r = box.current!.getBoundingClientRect();
    setX(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -2, ArrowRight: 2, PageDown: -10, PageUp: 10, Home: -100, End: 100 }[e.key];
    if (step) { e.preventDefault(); setX((v) => Math.min(100, Math.max(0, v + step))); }
  };
  useEffect(() => { setMissing([]); setX(50); }, [before, after]);
  const fail = (which: string) => () => setMissing((m) => [...new Set([...m, which])]);
  if (missing.length) return <div className="flex-1 bg-well"><Empty title={`The ${missing.join(' and ')} picture could not be opened`}>Check that its path in the review file starts from the project folder.</Empty></div>;
  const tag = 'absolute bottom-3 rounded-md bg-page/85 px-2 py-1 text-[12px] transition-opacity duration-150';
  return (
    <Fit ratio={ratio}>
      <div ref={box} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }} onPointerMove={move} className="absolute inset-0 cursor-ew-resize touch-pan-y overflow-hidden select-none">
        <img src={after} alt="After" draggable={false} onError={fail('after')} onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || 16 / 9)} className="absolute inset-0 size-full object-contain" />
        <img src={before} alt="Before" draggable={false} onError={fail('before')} style={{ clipPath: `inset(0 ${100 - x}% 0 0)` }} className="absolute inset-0 size-full object-contain" />
        <span className={`${tag} left-3`} style={{ opacity: x > 12 ? 1 : 0 }}>Before</span><span className={`${tag} right-3`} style={{ opacity: x < 88 ? 1 : 0 }}>After</span>
        <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-fg" style={{ left: `${x}%` }}><div role="slider" tabIndex={0} aria-label="Before and after divider" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x)} onKeyDown={key} className="absolute top-1/2 left-1/2 h-12 w-3 -translate-1/2 rounded-md bg-fg" /></div>
      </div>
    </Fit>
  );
}

function Playblast({ src, fps }: { src: string; fps: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [meta, setMeta] = useState<{ d: number; w: number; h: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); setMeta(null); setT(0); }, [src]);
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const loop = () => { if (video.current) setT(video.current.currentTime); id = requestAnimationFrame(loop); };
    loop();
    return () => cancelAnimationFrame(id);
  }, [playing]);
  const total = meta ? Math.max(1, Math.round(meta.d * fps)) : 0;
  const frame = Math.min(Math.max(0, total - 1), Math.floor(t * fps + 0.01));
  // Aim at the middle of a frame so rounding never lands on its neighbour.
  const go = (f: number) => { const v = video.current; if (!v) return; v.pause(); v.currentTime = (Math.min(total - 1, Math.max(0, f)) + 0.5) / fps; };
  const toggle = () => { const v = video.current; if (!v) return; if (v.paused) void v.play(); else v.pause(); };
  if (failed) return <div className="flex-1 bg-well"><Empty title="This playblast cannot be played">Export it as an H.264 .mp4.</Empty></div>;
  return (
    <>
      <Fit ratio={9 / 16}>
        <video ref={video} src={src} loop muted={!sound} playsInline className="absolute inset-0 size-full bg-black object-contain" onError={() => setFailed(true)} onLoadedMetadata={(e) => setMeta({ d: e.currentTarget.duration, w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} onSeeked={(e) => setT(e.currentTarget.currentTime)} onClick={toggle} />
      </Fit>
      <div className="flex min-h-11 shrink-0 items-center gap-1 px-2">
        <Button variant="quiet" className="px-2" aria-label="Previous frame" disabled={!meta} onClick={() => go(frame - 1)}><ChevronLeft /></Button>
        <Button variant="quiet" className="px-2" aria-label={playing ? 'Pause' : 'Play'} disabled={!meta} onClick={toggle}>{playing ? <Pause /> : <Play />}</Button>
        <Button variant="quiet" className="px-2" aria-label="Next frame" disabled={!meta} onClick={() => go(frame + 1)}><ChevronRight /></Button>
        <input type="range" aria-label="Frame" min={0} max={Math.max(0, total - 1)} value={frame} disabled={!meta} onChange={(e) => go(Number(e.target.value))} className="mx-2 min-w-0 flex-1 accent-fg" />
        <span className="num text-[13px] text-soft">{total ? frame + 1 : 0} of {total}</span>
        <Button variant="quiet" aria-pressed={sound} onClick={() => setSound(!sound)}>{sound ? 'Sound on' : 'Sound off'}</Button>
        {meta && <span className={`num pr-2 text-[13px] max-lg:hidden ${meta.w * 16 === meta.h * 9 ? 'text-faint' : 'text-need'}`}>{meta.w} × {meta.h}, {fps} fps{meta.w * 16 === meta.h * 9 ? '' : ', not 9:16'}</span>}
      </div>
    </>
  );
}

function Gate({ review }: { review: ReviewState }) {
  const { project, run } = useShell();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [need, setNeed] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  useEffect(() => { setComment(''); setNeed(false); }, [review.task_id, review.revision]);
  const send = async (decision: Decision) => {
    if (decision === 'changes_requested' && !comment.trim()) { setNeed(true); area.current?.focus(); return; }
    setBusy(true);
    await run(api(projectUrl(project, `reviews/${encodeURIComponent(review.task_id)}/decision`), { decision, revision: review.revision, comment: comment.trim() }), `${VERDICT[decision]}. ${botName(project, review.bot_id)} can read it now`);
    setBusy(false);
  };
  if (!review.pending && review.approval) return <div className="shrink-0 border-t px-4 py-3"><p>{VERDICT[review.approval.decision]} <span className="text-faint">{dateTime(review.approval.decided_at)}{review.approval.decision === 'changes_requested' && ', waiting for the next version'}</span></p>{review.approval.comment && <p className="max-w-[70ch] whitespace-pre-line text-soft">{review.approval.comment}</p>}</div>;
  return (
    <div className="shrink-0 border-t p-3">
      {review.approval?.decision === 'paused' && <p className="mb-2 px-1 text-soft">{botName(project, review.bot_id)} is paused. Approve or request changes to let it carry on.</p>}
      <div className="flex flex-wrap items-start gap-2 xl:flex-nowrap">
        <textarea ref={area} value={comment} rows={1} maxLength={4000} aria-label="Comment for the bot" placeholder="Comment" aria-describedby={need ? hint : undefined} aria-invalid={need || undefined} onChange={(e) => { setComment(e.target.value); setNeed(false); }} className="block min-h-8 w-full resize-y rounded-lg bg-well px-3 py-1.5 placeholder:text-faint aria-invalid:outline aria-invalid:outline-bad" />
        <div className="flex gap-2 max-xl:w-full max-sm:flex-wrap"><Button variant="quiet" disabled={busy || review.approval?.decision === 'paused'} onClick={() => void send('paused')}>Pause bot</Button><Button disabled={busy} className="max-sm:flex-1" onClick={() => void send('changes_requested')}>Request changes</Button><Button variant="primary" disabled={busy} className="max-sm:order-first max-sm:w-full" onClick={() => void send('approved')}>Approve</Button></div>
      </div>
      {need && <p id={hint} className="mt-2 px-1 text-[13px] text-bad">Say what should change, so the bot can act on it</p>}
    </div>
  );
}

export function Review() {
  const { project, target } = useShell();
  const [picked, setPicked] = useState<string | null>(target?.review ?? null);
  const [pair, setPair] = useState(0);
  useEffect(() => { if (target?.review) setPicked(target.review); }, [target]);
  const review = project.reviews.find((r) => r.task_id === picked) ?? project.reviews[0];
  // Hold the selection, so a new arrival never swaps the item under your cursor.
  useEffect(() => { if (review && picked !== review.task_id && !project.reviews.some((r) => r.task_id === picked)) setPicked(review.task_id); }, [review, picked, project.reviews]);
  useEffect(() => setPair(0), [review?.task_id, review?.revision]);
  const history = useProjectData<History>('history', project.reviews.map((r) => r.approval?.decided_at ?? '').join());
  if (!review) return <Empty title="Nothing is waiting for your approval">Bots send pictures, playblasts and questions here with <Code>node .studio/studio.mjs review</Code></Empty>;
  const shown = review.kind === 'before_after' ? (review.pairs[pair] ?? review.pairs[0]!) : null;
  return (
    <div className="grid min-h-0 lg:h-full lg:grid-cols-[256px_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col lg:border-r">
        <PaneTitle aside={`${project.reviews.filter((r) => r.pending).length} waiting`}>Queue</PaneTitle>
        <ul onKeyDown={listKeys} className="min-h-0 overflow-auto border-t max-lg:max-h-44 lg:flex-1">{project.reviews.map((r) => (
          <li key={r.task_id} className="border-b"><button type="button" data-item aria-current={r === review || undefined} onClick={() => setPicked(r.task_id)} className={`block w-full px-4 py-2.5 text-left transition-colors duration-150 ${r === review ? 'bg-raised' : 'hover:bg-hover'}`}><span className="block font-medium">{r.title}</span><span className="block text-[13px] text-faint">{kindLabel(r)}, <span className={r.pending && !r.approval ? 'text-need' : ''}>{r.approval ? VERDICT[r.approval.decision].toLowerCase() : 'waiting'}</span></span></button></li>
        ))}</ul>
        {!!history?.decisions.length && <div className="max-h-[40%] overflow-auto border-t max-lg:hidden"><PaneTitle>Past decisions</PaneTitle><ul className="pb-2">{history.decisions.map((d) => <li key={d.id} className="px-4 py-1.5 text-[13px]"><p className="text-soft">{d.title}</p><p className="text-[12px] text-faint">{VERDICT[d.decision]}, {dateTime(d.decided_at)}</p>{d.comment && <p className="line-clamp-2 text-soft">{d.comment}</p>}</li>)}</ul></div>}
      </div>
      <article className="flex min-h-0 min-w-0 flex-col max-lg:border-t">
        <header className="flex shrink-0 flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3">
          <div className="min-w-0 max-w-[80ch]"><h2 className="text-[16px]">{review.title}</h2><p className="text-[13px] text-faint">{botName(project, review.bot_id)}, version {review.revision}, {dateTime(review.submitted_at)}</p>{review.notes && <p className="mt-1 max-h-40 overflow-auto whitespace-pre-line text-soft">{review.notes}</p>}</div>
          {review.kind === 'before_after' && review.pairs.length > 1 && <div role="group" aria-label="Picture pair" className="flex flex-wrap gap-1">{review.pairs.map((p, i) => <Button key={i} variant={i === pair ? 'plain' : 'quiet'} aria-pressed={i === pair} onClick={() => setPair(i)}>{p.label}</Button>)}</div>}
        </header>
        {shown && <Compare before={mediaUrl(project, shown.before, review.submitted_at)} after={mediaUrl(project, shown.after, review.submitted_at)} />}
        {review.kind === 'playblast' && <Playblast src={mediaUrl(project, review.video, review.submitted_at)} fps={review.fps} />}
        <Gate review={review} />
      </article>
    </div>
  );
}
