import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { CompanionActivity, CompanionBridge, CompanionMood, CompanionRow, CompanionState } from '../shared/companion.ts';
import { companionScene, companionWorkers, pickVariant, SCENES, VARIANTS, type Variant } from './companionVariants.ts';

declare global {
  interface Window {
    companion?: CompanionBridge;
  }
}

/** Pointer travel, in screen pixels, that turns a click into a drag. */
const DRAG_SLOP = 4;
const MAX_DRONES = 5;
const DRONE_SECONDS = 7;
const SLEEP_AFTER_MS = 60_000;
/** How long a part takes back to rest when a variant is cut off. */
const BLEND_MS = 260;

/** `?variant=name` pins one movement (plain browser only). */
function pinned(): { scene: string; variant: Variant } | undefined {
  if (window.companion) return undefined;
  const name = new URLSearchParams(location.search).get('variant');
  for (const scene of SCENES) {
    const variant = VARIANTS[scene]!.find(each => each.name === name);
    if (variant) return { scene, variant };
  }
  return undefined;
}

/** Without the bridge (a plain browser) the query string names the state to show. */
function preview(): CompanionState {
  const query = new URLSearchParams(location.search);
  const scene = pinned()?.scene;
  const mood = (scene === undefined ? (query.get('mood') ?? 'idle') : scene in MOODS ? scene : 'running') as CompanionMood;
  const idle = mood === 'idle';
  const progress = query.get('progress');
  return {
    mood,
    activity: mood === 'running' ? ((scene ?? query.get('activity') ?? 'thinking') as CompanionActivity) : undefined,
    title: idle ? '' : (query.get('title') ?? 'Add a companion to the desktop'),
    detail: idle ? '' : (query.get('detail') ?? 'Running npm test'),
    workers: Number(query.get('workers') ?? (scene === 'multiWorker' || scene === 'multiSessionWorkers' ? 3 : 0)),
    others: Number(query.get('others') ?? 0),
    progress: progress === null ? undefined : Number(progress),
  };
}

const MOODS: Record<CompanionMood, true> = { idle: true, running: true, waiting: true, completed: true, failed: true };

/**
 * Plays one cycle of a variant on the parts of `svg`, blending out of whatever pose the last one left.
 * The browser runs the animations; nothing here works per frame.
 */
function usePlayer(svg: React.RefObject<SVGSVGElement | null>, play: { variant: Variant; turn: number }, done: () => void) {
  const running = useRef(new Map<Element, Animation[]>());
  useLayoutEffect(() => {
    const root = svg.current!;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Where each moving part is now, read before the old animations let go of it.
    const left = new Map<Element, Keyframe>();
    for (const [part, animations] of running.current) {
      if (animations.every(animation => animation.playState === 'finished')) continue;
      const style = getComputedStyle(part);
      left.set(part, { transform: style.transform, opacity: style.opacity });
    }
    for (const animations of running.current.values()) for (const animation of animations) animation.cancel();
    running.current.clear();

    const delay = left.size ? BLEND_MS : 0;
    const duration = play.variant.seconds * 1000;
    const add = (part: Element, animation: Animation) => running.current.set(part, [...(running.current.get(part) ?? []), animation]);
    for (const [part, from] of left) {
      const style = getComputedStyle(part);
      add(part, part.animate([from, { transform: 'none', opacity: style.opacity }], { duration: BLEND_MS, easing: 'ease-out' }));
    }
    for (const [name, poses] of Object.entries(play.variant.tracks)) {
      for (const part of root.querySelectorAll(`[data-part="${name}"]`)) {
        const rest = Number(getComputedStyle(part).opacity);
        const frames = ['', ...poses, ''].map(pose => {
          const [transform, opacity] = typeof pose === 'string' ? [pose, rest] : pose;
          return { transform: transform || 'none', opacity, easing: 'ease-in-out' };
        });
        add(part, part.animate(frames, { duration, delay }));
      }
    }
    // An empty animation is the clock: it ends with the cycle and calls for the next.
    const clock = root.animate([], { duration: delay + duration });
    clock.onfinish = done;
    return () => {
      clock.onfinish = null;
    };
  }, [svg, play, done]);
}

/** Picks variant after variant for a scene: random, no immediate repeat, asleep after a minute of idling. */
function useVariants(scene: string, fixed: Variant | undefined) {
  const since = useRef(0);
  const first = () => ({ scene, variant: fixed ?? VARIANTS[scene]![0]!, turn: 0 });
  const [play, setPlay] = useState(first);
  // A new scene starts at once, on its first variant: the celebration, the breath.
  if (play.scene !== scene) setPlay(first());
  useEffect(() => {
    since.current = performance.now();
  }, [scene]);
  const next = useCallback(
    () =>
      setPlay(now => ({
        scene: now.scene,
        variant: fixed ?? pickVariant(now.scene, now.variant.name, now.scene === 'idle' && performance.now() - since.current > SLEEP_AFTER_MS),
        turn: now.turn + 1,
      })),
    [fixed],
  );
  return [play, next] as const;
}

export function Companion() {
  if (!window.companion && new URLSearchParams(location.search).has('gallery')) return <Gallery />;
  return <Desktop />;
}

function Desktop() {
  const [state, setState] = useState<CompanionState>(() => (window.companion ? { mood: 'idle', title: '', detail: '', workers: 0, others: 0 } : preview()));
  // What the bubble last said, kept while it fades out.
  const [said, setSaid] = useState(state);
  const [expanded, setExpanded] = useState(false);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  useEffect(() => {
    window.companion?.onState(next => {
      setState(next);
      if (next.mood !== 'idle') setSaid(next);
      if (next.mood === 'idle' || !next.sessions?.length) setExpanded(false);
    });
    window.companion?.ready();
  }, []);

  // The window lets clicks through except over what is drawn; it still forwards mouse moves.
  useEffect(() => {
    let last = false;
    const set = (next: boolean) => {
      if (next === last || drag.current) return;
      last = next;
      window.companion?.hover(next);
    };
    const moved = (event: MouseEvent) => set(event.target instanceof Element && event.target.closest('button, .sessions') !== null);
    const left = () => set(false);
    document.addEventListener('mousemove', moved);
    document.documentElement.addEventListener('mouseleave', left);
    return () => {
      document.removeEventListener('mousemove', moved);
      document.documentElement.removeEventListener('mouseleave', left);
    };
  }, []);

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.screenX, y: event.screenY, moved: false };
  }

  function move(event: PointerEvent) {
    const from = drag.current;
    if (!from) return;
    const dx = event.screenX - from.x;
    const dy = event.screenY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    drag.current = { x: event.screenX, y: event.screenY, moved: true };
    window.companion?.move(dx, dy);
  }

  function release() {
    const from = drag.current;
    drag.current = null;
    if (from && !from.moved) window.companion?.open();
  }

  const fixed = pinned();
  const scene = fixed?.scene ?? companionScene(state);
  const talking = state.mood !== 'idle';

  return (
    <main
      className="companion"
      onContextMenu={event => {
        event.preventDefault();
        if (event.target instanceof Element && event.target.closest('button, .sessions')) window.companion?.menu();
      }}
    >
      <button
        type="button"
        className={talking ? 'bubble on' : 'bubble'}
        data-mood={said.mood}
        hidden={expanded}
        onClick={() => setExpanded(true)}
        disabled={!talking || !state.sessions?.length}
        aria-hidden={!talking}
        title="Show all sessions"
      >
        <Summary row={said} others={said.others} />
      </button>

      <Creature scene={scene} drones={state.mood === 'running' ? Math.min(companionWorkers(state), MAX_DRONES) : 0} fixed={fixed?.variant} />

      <button
        type="button"
        className="creature"
        hidden={expanded}
        aria-label="Open Arkride"
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={() => (drag.current = null)}
        // Keyboard activation only; the pointer is handled above.
        onClick={event => event.detail === 0 && window.companion?.open()}
      />
      {expanded && state.sessions && <Sessions rows={state.sessions} collapse={() => setExpanded(false)} />}
    </main>
  );
}

function Summary({ row, others = 0 }: { row: CompanionRow | CompanionState; others?: number }) {
  return (
    <>
      <span className="head">
        <span className="dot" />
        <span className="title">{row.title}</span>
        {row.progress !== undefined && <span className="percent">{row.progress}%</span>}
        {others > 0 && <span className="others">+{others}</span>}
      </span>
      <span className="detail">{row.detail}</span>
      {row.progress !== undefined ? (
        <span className="bar">
          <span style={{ transform: `scaleX(${Math.max(0, Math.min(100, row.progress)) / 100})` }} />
        </span>
      ) : (
        row.mood === 'running' && (
          <span className="bar unknown">
            <span />
          </span>
        )
      )}
    </>
  );
}

function Sessions({ rows, collapse }: { rows: CompanionRow[]; collapse: () => void }) {
  const [id, select] = useState<string>();
  const selected = rows.find(row => row.id === id);
  if (id !== undefined && !selected) select(undefined);

  return (
    <section
      className="sessions"
      aria-label="Session progress"
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        if (selected) select(undefined);
        else collapse();
      }}
    >
      <header>
        {selected ? (
          <button type="button" onClick={() => select(undefined)}>
            Back
          </button>
        ) : (
          <strong>Sessions ({rows.length})</strong>
        )}
        <button type="button" onClick={collapse}>
          Collapse
        </button>
      </header>
      <div className="session-scroll" hidden={!!selected}>
        {rows.map(row => (
          <button type="button" className="session-row" key={row.id} data-mood={row.mood} onClick={() => select(row.id)}>
            <Summary row={row} />
            {row.workerDetails.map((worker, index) => (
              <span className="worker" key={index}>
                {worker}
              </span>
            ))}
            <span className="session-links">
              {row.verify.length > 0 && <span>Verify {row.verify.length}</span>}
              {row.todos.length > 0 && <span>To-do {row.todos.length}</span>}
              {row.suggestions.length > 0 && <span>Suggestions {row.suggestions.length}</span>}
              {row.report && <span>Report</span>}
              <span>Details ›</span>
            </span>
          </button>
        ))}
      </div>
      {selected && (
        <>
          <div className="session-scroll session-details" data-mood={selected.mood} tabIndex={0}>
            <Summary row={selected} />
            <Items label="Verify" items={selected.verify} />
            <Items label="To-dos" items={selected.todos} />
            <Items label="Suggestions" items={selected.suggestions} />
            <Items label="Workers" items={selected.workerDetails} />
            {selected.report && (
              <>
                <h3>Progress report</h3>
                {selected.report}
              </>
            )}
          </div>
          <button type="button" className="open-session" onClick={() => window.companion?.open(selected.id)}>
            Open in Arkride
          </button>
        </>
      )}
    </section>
  );
}

function Items({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <>
      <h3>{label}</h3>
      <ul>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </>
  );
}

/** Every variant side by side, each looping (plain browser only). */
function Gallery() {
  return (
    <div className="gallery">
      {SCENES.flatMap(scene =>
        VARIANTS[scene]!.map(variant => (
          <figure key={variant.name} data-variant={variant.name}>
            <Creature scene={scene} drones={scene === 'delegating' || scene === 'multiWorker' || scene === 'multiSessionWorkers' ? 3 : 0} fixed={variant} />
            <figcaption>
              {scene} / {variant.name}
            </figcaption>
          </figure>
        )),
      )}
    </div>
  );
}

/** Where the confetti comes to hang; `--x`/`--y` lead from there back to where it bursts from. */
const CONFETTI = Array.from({ length: 16 }, (_, i) => {
  const angle = Math.PI * (1.02 + (i / 15) * 0.96);
  const reach = 56 + (i % 3) * 17;
  const x = 130 + Math.round(Math.cos(angle) * reach * 1.4);
  const y = 96 + Math.round(Math.sin(angle) * reach);
  return { x, y, style: { '--x': `${130 - x}px`, '--y': `${96 - y}px` } as CSSProperties };
});

function Teammate({ side }: { side: 'L' | 'R' }) {
  const left = side === 'L';
  return (
    <g className={left ? 'mate-gold' : 'mate-mint'} transform={left ? 'translate(42 100)' : 'translate(218 100)'}>
      <g data-part={`mate${side}`}>
        <path className="solid" d={left ? 'M0-11l-5-10' : 'M0-11l5-10'} />
        {left ? <circle className="bulb" cx="-5" cy="-22" r="3" /> : <path className="eye" d="M5-26l4 4-4 4-4-4z" />}
        <rect className="solid" x="-11" y="15" width="8" height="10" rx="4" />
        <rect className="solid" x="3" y="15" width="8" height="10" rx="4" />
        <ellipse className="solid" cx={left ? -17 : 17} cy="9" rx="4" ry="5" />
        <rect className="shell" x="-17" y="-14" width="34" height="34" rx={left ? 17 : 11} />
        <path className="shine" d="M-12-5q2-5 8-6" />
        <rect className="face" x="-13" y="-7" width="26" height="17" rx="8" />
        <g data-part={`mateEyes${side}`}>
          {left ? (
            <path className="stroke" d="M-7 2q2-6 5 0M4 2q2-6 5 0" />
          ) : (
            <>
              <ellipse className="eye" cx="-6" cy="0" rx="2" ry="3" />
              <ellipse className="eye" cx="4" cy="0" rx="2" ry="3" />
            </>
          )}
        </g>
        <path className="stroke" d="M-2 5q2 2 4 0" />
        <g data-part={`mateHand${side}`}>
          <rect className="solid" x={left ? 13 : -21} y="-1" width="8" height="11" rx="4" />
        </g>
      </g>
    </g>
  );
}

function Creature({ scene, drones, fixed }: { scene: string; drones: number; fixed: Variant | undefined }) {
  const svg = useRef<SVGSVGElement>(null);
  const [play, next] = useVariants(scene, fixed);
  usePlayer(svg, play, next);
  const on = (name: string) => (play.scene === name ? 'prop on' : 'prop');
  const team = play.scene === 'multiWorker' || play.scene === 'multiSession' || play.scene === 'multiSessionWorkers';
  return (
    <svg ref={svg} className="stage" viewBox="0 0 260 150" aria-hidden="true" data-scene={play.scene} data-playing={play.variant.name}>
      <ellipse data-part="shadow" className="shadow" cx="130" cy="142" rx="30" ry="4.5" />
      <circle data-part="aura" className="aura" cx="130" cy="94" r="46" />

      <g className={on('command')}>
        <g data-part="speed">
          <path className="speed" d="M40 82h30M28 100h38M46 118h26" />
        </g>
      </g>

      <g data-part="body">
        <g className="pose">
          <path data-part="flame" className="flame hidden" d="M119 134q11 28 22 0z" />
          <g data-part="ring">
            <path className="ring" d="M84 100a46 11 0 0 1 92 0" />
          </g>
          <g data-part="footL">
            <rect className="solid" x="112" y="124" width="14" height="14" rx="6" />
          </g>
          <g data-part="footR">
            <rect className="solid" x="134" y="124" width="14" height="14" rx="6" />
          </g>
          <g data-part="antenna">
            <path className="solid" d="M130 60V45" />
            <circle className="bulb" cx="130" cy="43" r="5" />
          </g>
          <circle className="shell" cx="130" cy="94" r="35" />
          <path className="shine" d="M103 82a30 30 0 0 1 17-20" />
          <rect className="face" x="105" y="75" width="50" height="31" rx="14" />
          <g data-part="gaze">
            <g className="eyes-open">
              <g data-part="lids">
                <g data-part="open">
                  <ellipse className="eye" cx="119" cy="89" rx="4.5" ry="6" />
                  <ellipse className="eye" cx="141" cy="89" rx="4.5" ry="6" />
                </g>
              </g>
            </g>
            <g data-part="happy" className="eyes-happy">
              <path className="stroke" d="M113 92q6-9 12 0M135 92q6-9 12 0" />
            </g>
            <g data-part="shut" className="hidden">
              <path className="stroke" d="M113 89q6 5 12 0M135 89q6 5 12 0" />
            </g>
            <g data-part="sad" className="eyes-sad">
              <path className="stroke" d="M114 93l10-4M146 93l-10-4" />
            </g>
          </g>
          <ellipse data-part="mouth" className="mouth hidden" cx="130" cy="100" rx="3.5" ry="2.5" />
          <path data-part="ring" className="ring" d="M84 100a46 11 0 0 0 92 0" />
        </g>
      </g>

      <g className={on('writing')}>
        <rect className="solid" x="98" y="121" width="64" height="18" rx="4" />
        {[0, 1, 2, 3, 4, 5, 6].map(i => (
          <rect key={i} data-part={`k${i % 4}`} className="key" x={103 + i * 8} y="125" width="6" height="4" rx="1" />
        ))}
        <rect data-part="k2" className="key" x="115" y="132" width="30" height="3.5" rx="1" />
        <path data-part="i1" className="stroke hidden" d="M182 106h16" />
        <path data-part="i2" className="stroke hidden" d="M186 112h11" />
        <path data-part="i3" className="stroke hidden" d="M178 118h20" />
        <g data-part="pencil" className="hidden">
          <path className="tool" d="M106 121l14-22" />
          <path className="stroke" d="M106 121l2-4" />
        </g>
      </g>

      <g className={on('reading')}>
        <g data-part="book">
          <path className="solid" d="M94 112q18-8 36 2q18-10 36-2v24q-18-8-36 2q-18-10-36-2z" />
          <path className="paper" d="M98 113q16-6 32 3v19q-16-8-32-3zM162 113q-16-6-32 3v19q16-8 32-3z" />
          <g data-part="leaf" className="leaf">
            <path className="paper" d="M130 116q16-9 32-3v19q-16-5-32 3z" />
          </g>
          <path className="print" d="M103 119q10-2 21 3M103 125q10-2 21 3M157 119q-10-2-21 3M157 125q-10-2-21 3" />
        </g>
      </g>

      <g data-part="body">
        <g className="pose">
          <g data-part="handL">
            <circle className="shell" cx="88" cy="106" r="8.5" />
          </g>
          <g data-part="handR">
            <g className={on('editing')}>
              <path className="tool" d="M171 108l16-16m0 0a7 7 0 0 1 1-11l1 7 6 1 3-6a7 7 0 0 1-11 9" />
            </g>
            <g className={on('delegating')}>
              <path className="tool" d="M173 104l24-24" />
            </g>
            <circle className="shell" cx="172" cy="106" r="8.5" />
          </g>
        </g>
      </g>

      <g className={on('thinking')}>
        {[0, 1, 2].map(i => (
          <circle key={i} data-part={`d${i}`} className="idea" cx={112 + i * 18} cy={i === 1 ? 24 : 36} r={5 - i * 0.7} />
        ))}
        <g data-part="bulbIdea" className="hidden">
          <path className="bulb" d="M124 30a11 11 0 1 1 12 0v5h-12zM125 39h10" />
          <path className="stroke" d="M112 20l-8-3M148 20l8-3M130 6v-5" />
        </g>
      </g>

      <g className={on('editing')}>
        <g data-part="block">
          <rect className="solid" x="190" y="100" width="34" height="30" rx="5" />
          <path className="print" d="M196 108h14M200 115h18M196 122h10" />
        </g>
      </g>
      <g data-part="burst" className="hidden">
        <path className="spark" d="M192 94l-7-9M197 92v-12M202 95l9-8M188 100l-12-2" />
      </g>

      <g className={on('command')}>
        <g data-part="term">
          <rect className="solid" x="182" y="42" width="58" height="42" rx="6" />
          <path className="print" d="M182 52h58" />
          <path data-part="prompt" className="stroke" d="M189 58l5 4-5 4" />
          <path data-part="l1" className="line" d="M198 62h30" />
          <path data-part="l2" className="line" d="M189 71h38" />
          <rect data-part="cursor" className="eye" x="189" y="75" width="8" height="3.5" />
        </g>
      </g>

      <g className={on('searching')}>
        <g data-part="sweep">
          <circle className="lens" cx="130" cy="92" r="19" />
          <path className="shine" d="M119 87a13 13 0 0 1 9-8" />
          <path className="tool" d="M144 106l15 16" />
        </g>
        <g data-part="mark" className="hidden">
          <path className="bang" d="M180 40v14M180 62v1" />
        </g>
      </g>

      <g className={on('browsing')}>
        <g data-part="board" className="hidden">
          <path className="solid" d="M84 139q46 16 92 0q-46-8-92 0z" />
        </g>
        <g data-part="globe">
          <circle className="solid" cx="204" cy="72" r="22" />
          <ellipse data-part="m1" className="meridian" cx="204" cy="72" rx="9" ry="21" />
          <ellipse data-part="m2" className="meridian" cx="204" cy="72" rx="15" ry="21" />
          <ellipse data-part="m3" className="meridian" cx="204" cy="72" rx="21" ry="21" />
          <path className="print" d="M182 72h44M186 61h36M186 83h36" />
        </g>
        <g data-part="pointer" className="hidden">
          <path className="paper" d="M208 74l13 8-6 1 4 8-4 2-3-8-5 4z" />
        </g>
      </g>

      {['idle', 'delegating'].map(name => (
        <g key={name} className={on(name)}>
          <g data-part="note1" className="hidden">
            <path className="stroke" d="M66 76v-14l9 3M66 76a3.5 3 0 1 1-.1 0" />
          </g>
          <g data-part="note2" className="hidden">
            <path className="stroke" d="M194 64v-14l9 3M194 64a3.5 3 0 1 1-.1 0" />
          </g>
        </g>
      ))}

      <g className={on('waiting')}>
        <g data-part="badge">
          <circle className="badge" cx="176" cy="52" r="14" />
          <path className="badge-mark" d="M176 44v9M176 59.5v.5" />
        </g>
      </g>

      <g className={on('completed')}>
        {CONFETTI.map(({ x, y, style }, i) => (
          <rect key={i} data-part="confetti" className={`confetti c${i % 4}`} style={style} x={x} y={y} width="6" height="9" rx="1.5" />
        ))}
        {[
          [72, 66],
          [196, 54],
          [200, 112],
        ].map(([x, y]) => (
          <path key={x} data-part="twinkle" className="eye" d={`M${x} ${y! - 9}l2.5 6.5 6.5 2.5-6.5 2.5-2.5 6.5-2.5-6.5-6.5-2.5 6.5-2.5z`} />
        ))}
        <g data-part="trophy" className="hidden">
          <path className="trophy" d="M120 16h20v8a10 10 0 0 1-20 0zM120 19h-6q0 9 8 9M140 19h6q0 9-8 9M130 34v5M122 41h16" />
        </g>
      </g>

      <g className={on('failed')}>
        <g data-part="cloud">
          <path className="puff" d="M108 34a11 11 0 0 1 5-20a16 16 0 0 1 30-3a12 12 0 0 1 10 23z" />
          <path data-part="drop" className="drop" d="M116 37l-2 5M132 37l-2 5M148 37l-2 5" />
        </g>
        <g data-part="smoke" className="hidden">
          <circle className="puff" cx="152" cy="56" r="6" />
          <circle className="puff" cx="161" cy="49" r="4" />
        </g>
      </g>

      {team && (
        <>
          <Teammate side="L" />
          <Teammate side="R" />
        </>
      )}

      <g className={team ? 'prop on' : on('idle')}>
        {[1, 2, 3].map(i => (
          <text key={i} data-part={`z${i}`} className="z hidden" x={150 + i * 12} y={72 - i * 14} fontSize={9 + i * 3}>
            z
          </text>
        ))}
        {[1, 2, 3].map(i => (
          <circle key={i} data-part={`ball${i}`} className="ball hidden" cx="130" cy="96" r="6" />
        ))}
        <g data-part="pebble" className="hidden">
          <path className="solid" d="M147 141l2-6 6-2 5 4-2 5z" />
        </g>
        <g data-part="spark" className="hidden">
          <path className="bulb" d="M130 36l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />
        </g>
        <g data-part="dreamCloud" className="hidden">
          <circle className="paper" cx="164" cy="60" r="3" />
          <circle className="paper" cx="173" cy="49" r="5" />
          <path className="paper" d="M176 36a10 10 0 0 1 6-17a13 13 0 0 1 24 1a9 9 0 0 1-2 17z" />
          <path className="dream" d="M186 27l5-7 5 7-5 4z" />
        </g>
      </g>

      {/* Compress the orbit above the team, not the drones themselves. */}
      <g transform={team ? 'translate(130 24) scale(.45 .24) translate(-130 -86)' : undefined}>
        {Array.from({ length: drones }, (_, i) => {
          const angle = (i / drones) * Math.PI * 2;
          const style = {
            '--x': `${Math.round(Math.cos(angle) * 82)}px`,
            '--y': `${Math.round(Math.sin(angle) * 36)}px`,
            animationDelay: `${(-DRONE_SECONDS * i) / drones}s`,
          } as CSSProperties;
          return (
            <g key={i} data-part="swarm">
              <g transform="translate(130 86)">
                <g className="drone" style={style}>
                  <g transform={team ? 'scale(1.3 2.44)' : undefined}>
                    <path className="print" d="M-8-9H8M0-9v3" />
                    <circle className="solid" r="7" />
                    <circle className="eye" r="2.5" />
                  </g>
                </g>
              </g>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
