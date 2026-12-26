/**
 * Every movement the companion knows. A variant names the parts it moves (`data-part` in the SVG) and the poses
 * each passes through. The player adds the resting pose at both ends, so any variant can follow any other.
 */

import type { CompanionState } from '../shared/companion.ts';

export function companionWorkers(state: CompanionState): number {
  return state.sessions?.reduce((total, row) => total + (row.mood === 'running' ? row.workers : 0), 0) ?? state.workers;
}

export function companionScene(state: CompanionState): string {
  if (state.mood !== 'running') return state.mood;
  const multipleSessions = state.sessions?.some((row, i) => i > 0 && row.mood === 'running') ?? state.others > 0;
  const multipleWorkers = companionWorkers(state) > 1;
  if (multipleSessions) return multipleWorkers ? 'multiSessionWorkers' : 'multiSession';
  return multipleWorkers ? 'multiWorker' : (state.activity ?? 'thinking');
}

/** A CSS transform, or one with an opacity. '' keeps the transform at rest. */
export type Pose = string | [transform: string, opacity: number];

export interface Variant {
  name: string;
  /** Length of one cycle, in seconds. */
  seconds: number;
  /** How often it is picked, against the others of its scene. */
  weight?: number;
  tracks: Record<string, Pose[]>;
}

const times = (count: number, ...poses: Pose[]) => Array.from({ length: count }, () => poses).flat();
const hold = (count: number, pose: Pose) => times(count, pose);
const move = (x: number, y: number) => `translate(${x}px, ${y}px)`;
const turn = (deg: number) => `rotate(${deg}deg)`;
const size = (x: number, y = x) => `scale(${x}, ${y})`;
const ball = (x: number, y: number): Pose => [move(x, y), 1];
const SHOWN: Pose = ['', 1];
const HIDDEN: Pose = ['', 0];
/** Closes the open eyes and shows the shut ones for as long as the other tracks' frames say. */
const asleep = { open: hold(6, HIDDEN), shut: hold(6, SHOWN) };
const smiling = { open: hold(5, HIDDEN), happy: hold(5, SHOWN) };

/** A thing thrown in a loop between the hands, starting `lag` steps in. */
function juggled(lag: number): Pose[] {
  const path: Pose[] = [
    [move(-40, 8), 1],
    [move(-24, -38), 1],
    [move(0, -54), 1],
    [move(24, -38), 1],
    [move(40, 8), 1],
    [move(0, 14), 1],
  ];
  return [HIDDEN, ...Array.from({ length: 12 }, (_, i) => path[(i + lag) % path.length]!), HIDDEN];
}

const blinks: Pose[] = ['', size(1, 0.08), '', '', '', size(1, 0.08), '', size(1, 0.08), '', ''];

// The lead's hands travel with the body. A raised hand cues the teammate on that side.
function lead(body: string, gaze: string, handL: string, handR: string) {
  return { body, gaze, handL, handR };
}

const captain = {
  ready: lead('', '', move(6, 4), move(-6, 4)),
  crouch: lead(size(1.08, 0.88), move(0, 5), move(8, 12), move(-8, 12)),
  jump: lead(move(0, -22), move(0, -6), move(-8, -18), move(8, -18)),
  reach: lead(move(0, -6), move(0, -7), move(12, -52), move(-12, -52)),
  spread: lead(size(1.04, 0.97), move(0, -2), move(-16, -10), move(16, -10)),
  gather: lead(move(0, -3), move(0, 6), move(32, 9), move(-32, 9)),
  left: lead(turn(-7), move(-8, 0), move(-8, -8), move(-12, 8)),
  right: lead(turn(7), move(8, 0), move(12, 8), move(8, -8)),
  lobL: lead(turn(-5), move(-6, -6), move(-4, -40), move(-8, 4)),
  lobR: lead(turn(5), move(6, -6), move(8, 4), move(4, -40)),
  scoopL: lead(move(-6, 2), move(-7, 5), move(-6, 16), move(-14, 8)),
  scoopR: lead(move(6, 2), move(7, 5), move(14, 8), move(6, 16)),
};

// X is inward for either teammate. The inner hand can signal independently of the hop.
const partner = {
  wait: [0, 0, 0],
  meet: [12, 0, -6],
  clap: [8, -6, -18],
  duck: [-3, 14, 6],
  back: [-15, 0, -4],
  lift: [0, -26, -12],
  peak: [4, -60, -4],
  wing: [-14, -42, -14],
  dive: [14, -32, 8],
  wave: [0, 0, -22],
} as const;

// Frequent hand-off points, relative to the balls' shared resting position.
const palmL = ball(-56, 0);
const palmR = ball(56, 0);
const highL = ball(-52, -36);
const highR = ball(52, -36);
const topL = ball(-62, -62);
const topR = ball(62, -62);
const sky = ball(0, -80);
const lowL = ball(-54, 22);
const lowR = ball(54, 22);
const basket = ball(0, 28);

type Beat = [lead: keyof typeof captain, left: keyof typeof partner, right: keyof typeof partner, first?: Pose, second?: Pose, third?: Pose];

/** One row per beat, so catches, glances and hand-offs stay on the same frame. */
function team(name: string, beats: Beat[]): Variant {
  const tracks: Variant['tracks'] = {};
  for (const part of ['body', 'gaze', 'handL', 'handR'] as const) tracks[part] = beats.map(([cue]) => captain[cue][part]);
  for (const side of ['L', 'R'] as const) {
    const index = side === 'L' ? 1 : 2;
    const inward = side === 'L' ? 1 : -1;
    tracks[`mate${side}`] = beats.map(beat => {
      const [x, y] = partner[beat[index]];
      return move(inward * x, y);
    });
    tracks[`mateHand${side}`] = beats.map(beat => move(0, partner[beat[index]][2]));
  }
  for (const index of [3, 4, 5] as const) {
    if (beats.some(beat => beat[index])) tracks[`ball${index - 2}`] = beats.map(beat => beat[index] ?? HIDDEN);
  }
  return { name, seconds: (beats.length + 1) * 0.46, tracks };
}

export const VARIANTS: Record<string, Variant[]> = {
  idle: [
    {
      name: 'breathe',
      seconds: 6,
      weight: 6,
      tracks: {
        body: [size(1.035, 0.965), '', size(1.035, 0.965)],
        shadow: [size(1.08, 1), '', size(1.08, 1)],
        handL: [move(0, 3), '', move(0, 3)],
        handR: [move(0, 3), '', move(0, 3)],
        antenna: [turn(5), '', turn(-5)],
      },
    },
    { name: 'blink', seconds: 4, weight: 6, tracks: { lids: blinks, body: [move(0, -2), '', move(0, -2)] } },
    {
      name: 'lookAround',
      seconds: 6,
      weight: 5,
      tracks: {
        gaze: [...hold(3, move(-8, 0)), '', ...hold(3, move(8, -2)), ''],
        body: [...hold(3, turn(-5)), '', ...hold(3, turn(5)), ''],
        antenna: [...hold(3, turn(-10)), '', ...hold(3, turn(10)), ''],
      },
    },
    {
      name: 'stretch',
      seconds: 4.5,
      weight: 2,
      tracks: {
        handL: [move(-10, 4), ...hold(3, move(-14, -48)), move(-18, -10)],
        handR: [move(10, 4), ...hold(3, move(14, -48)), move(18, -10)],
        body: [size(1.08, 0.9), ...hold(3, size(0.92, 1.14)), size(1.05, 0.95)],
        ...smiling,
      },
    },
    {
      name: 'yawn',
      seconds: 4,
      weight: 2,
      tracks: {
        mouth: ['', [size(1.6, 2), 1], [size(2, 2.6), 1], [size(2, 2.6), 1], [size(1.2), 1], ''],
        lids: [size(1, 0.5), ...hold(3, size(1, 0.08)), size(1, 0.6)],
        handR: ['', ...hold(3, move(-34, -10)), ''],
        body: [turn(-4), ...hold(3, `${move(0, -3)} ${turn(-9)}`), ''],
      },
    },
    {
      name: 'hum',
      seconds: 5,
      weight: 3,
      tracks: {
        body: times(3, turn(-7), turn(7)),
        mouth: times(3, [size(1, 0.7), 1], [size(1.2, 1.3), 1]),
        note1: ['', [move(-4, -6), 1], [move(2, -18), 1], [move(-6, -30), 0], '', ''],
        note2: ['', '', '', [move(4, -6), 1], [move(-2, -18), 1], [move(6, -30), 0]],
        ...smiling,
      },
    },
    {
      name: 'juggle',
      seconds: 4.8,
      weight: 1,
      tracks: {
        ball1: juggled(0),
        ball2: juggled(2),
        ball3: juggled(4),
        handL: times(5, move(3, -8), move(-2, 3)),
        handR: times(5, move(2, 3), move(-3, -8)),
        gaze: times(4, move(-5, -5), move(0, -7), move(5, -5)),
      },
    },
    {
      name: 'hop',
      seconds: 2.4,
      weight: 1,
      tracks: {
        body: [size(1.14, 0.84), `${move(0, -26)} ${size(0.93, 1.08)}`, size(1.16, 0.82), `${move(0, -14)} ${size(0.96, 1.04)}`, size(1.08, 0.92)],
        shadow: [size(1.2, 1), size(0.55, 1), size(1.2, 1), size(0.75, 1), size(1.1, 1)],
        handL: ['', move(-8, -14), move(-2, 6), move(-5, -7), ''],
        handR: ['', move(8, -14), move(2, 6), move(5, -7), ''],
      },
    },
    {
      name: 'twirl',
      seconds: 2.2,
      weight: 1,
      tracks: {
        body: [size(1.1, 0.9), `${move(0, -18)} ${size(0.08, 1.05)}`, `${move(0, -24)} ${size(-1, 1)}`, `${move(0, -18)} ${size(0.08, 1.05)}`, size(1.08, 0.92)],
        ring: ['', turn(-14), turn(18), turn(-8), ''],
        shadow: ['', size(0.7, 1), size(0.6, 1), size(0.7, 1), ''],
      },
    },
    {
      name: 'peek',
      seconds: 5,
      weight: 2,
      tracks: {
        body: [size(1.05, 0.9), ...hold(3, `${move(0, 46)} ${size(1)}`), ...hold(2, move(0, 22)), `${move(0, 22)} ${turn(-6)}`, move(0, -8)],
        handL: ['', ...hold(6, move(12, -30)), ''],
        handR: ['', ...hold(6, move(-12, -30)), ''],
        gaze: [...hold(4, ''), move(-8, 0), move(8, 0), '', ''],
        shadow: ['', ...hold(5, size(1.3, 1)), ''],
      },
    },
    {
      name: 'wave',
      seconds: 3.6,
      weight: 2,
      tracks: { handR: [move(14, -34), ...times(3, `${move(22, -44)} ${turn(-20)}`, `${move(6, -48)} ${turn(20)}`), move(14, -30)], body: ['', ...hold(5, turn(6)), ''], ...smiling },
    },
    {
      name: 'kickPebble',
      seconds: 3.4,
      weight: 1,
      tracks: {
        pebble: [SHOWN, SHOWN, SHOWN, [`${move(30, -26)} ${turn(180)}`, 1], [`${move(62, 0)} ${turn(360)}`, 1], [`${move(84, -9)} ${turn(470)}`, 1], [`${move(110, 0)} ${turn(600)}`, 0]],
        footR: ['', move(-9, -3), move(12, -8), move(6, -3), '', '', ''],
        body: ['', turn(8), turn(-10), turn(-3), '', '', ''],
        gaze: [move(4, 6), move(4, 6), move(6, 4), move(8, -2), move(9, 4), move(9, 2), ''],
      },
    },
    {
      name: 'chaseSpark',
      seconds: 5,
      weight: 1,
      tracks: {
        spark: [
          [move(-70, 30), 1],
          [move(-40, -4), 1],
          [move(10, 12), 1],
          [move(66, -2), 1],
          [move(48, 44), 1],
          [move(-20, 20), 1],
          [move(0, -6), 1],
          [move(0, 16), 0],
        ],
        gaze: [move(-8, 0), move(-6, -5), move(2, -3), move(8, -4), move(7, 3), move(-4, 0), move(0, -7), ''],
        body: [move(-6, 0), move(-20, -4), move(0, 0), move(22, -6), move(18, 0), move(-6, 0), move(0, -16), size(1.08, 0.92)],
        handR: ['', '', '', move(8, -34), '', '', move(-34, -52), ''],
        handL: ['', move(-8, -30), '', '', '', '', move(34, -52), ''],
      },
    },
    {
      name: 'meditate',
      seconds: 7,
      weight: 1,
      tracks: {
        body: [move(0, -14), move(0, -20), move(0, -14), move(0, -20), move(0, -14)],
        shadow: hold(5, size(0.65, 1)),
        handL: hold(5, move(18, 8)),
        handR: hold(5, move(-18, 8)),
        footL: hold(5, `${move(8, -6)} ${turn(70)}`),
        footR: hold(5, `${move(-8, -6)} ${turn(-70)}`),
        aura: [
          [size(0.8), 0.7],
          [size(1.25), 0.1],
          [size(0.8), 0.7],
          [size(1.25), 0.1],
          [size(0.9), 0.4],
        ],
        ...asleep,
      },
    },
    {
      name: 'doze',
      seconds: 6,
      weight: 0,
      tracks: {
        ...asleep,
        body: [`${turn(8)} ${move(0, 3)}`, `${turn(10)} ${size(1.05, 0.95)}`, `${turn(8)} ${move(0, 3)}`, `${turn(10)} ${size(1.05, 0.95)}`, turn(8)],
        antenna: hold(5, turn(38)),
        z1: ['', [move(0, -4), 1], [move(5, -12), 0.6], [move(8, -18), 0], '', ''],
        z2: ['', '', [move(0, -4), 1], [move(5, -12), 0.6], [move(8, -18), 0], ''],
        z3: ['', '', '', [move(0, -4), 1], [move(5, -12), 0.6], [move(8, -18), 0]],
      },
    },
    {
      name: 'dream',
      seconds: 7,
      weight: 0,
      tracks: {
        ...asleep,
        body: [`${turn(-9)} ${move(0, 4)}`, `${turn(-11)} ${size(1.06, 0.94)}`, `${turn(-9)} ${move(0, 4)}`, `${turn(-11)} ${size(1.06, 0.94)}`, turn(-9)],
        dreamCloud: [[size(0.3), 0], SHOWN, [move(0, -4), 1], SHOWN, [size(0.6), 0]],
        footR: ['', '', move(5, -5), '', move(5, -5), '', ''],
      },
    },
  ],

  thinking: [
    {
      name: 'orbit',
      seconds: 4,
      tracks: {
        d0: [...times(2, [move(34, 8), 1], [move(0, 16), 1], [move(-34, 8), 1], [move(0, 0), 1])],
        d1: [...times(2, [move(-34, 8), 1], [move(0, 0), 1], [move(34, 8), 1], [move(0, 16), 1])],
        d2: [...times(2, [move(0, 16), 1], [move(-34, 8), 1], [move(0, 0), 1], [move(34, 8), 1])],
        gaze: times(2, move(6, -3), move(0, 2), move(-6, -3), move(0, -6)),
        body: times(2, turn(-6), turn(6)),
      },
    },
    {
      name: 'ponder',
      seconds: 5,
      tracks: {
        handR: hold(8, move(-36, 4)),
        body: [turn(-12), turn(-12), turn(-8), turn(-12), turn(-12), turn(-8), turn(-12)],
        gaze: [...hold(3, move(-5, -6)), ...hold(3, move(5, -6))],
        footR: times(5, move(0, -5), ''),
        d0: times(3, [size(1.5), 1], [size(0.7), 0.4]),
        d1: times(3, [size(0.7), 0.4], [size(1.5), 1]),
      },
    },
    {
      name: 'eureka',
      seconds: 3.6,
      tracks: {
        d0: hold(6, HIDDEN),
        d1: hold(6, HIDDEN),
        d2: hold(6, HIDDEN),
        bulbIdea: ['', '', [size(0.2), 0], [size(1.35), 1], SHOWN, [move(0, -4), 1], HIDDEN],
        body: [size(1.06, 0.92), size(1.08, 0.9), size(1.08, 0.9), `${move(0, -22)} ${size(0.94, 1.08)}`, size(1.1, 0.9), '', ''],
        handR: [move(-36, 4), move(-36, 4), move(-36, 4), move(6, -52), move(6, -52), move(6, -52), ''],
        lids: ['', size(1, 0.3), size(1, 0.3), size(1.25), size(1.25), '', ''],
      },
    },
    {
      name: 'pace',
      seconds: 5,
      tracks: {
        body: [`${move(-12, -3)} ${turn(-6)}`, move(-24, 0), `${move(-12, -3)} ${turn(-6)}`, '', `${move(12, -3)} ${turn(6)}`, move(24, 0), `${move(12, -3)} ${turn(6)}`],
        footL: times(4, move(-5, -7), move(5, 0)),
        footR: times(4, move(5, 0), move(-5, -7)),
        handL: hold(6, move(22, 12)),
        handR: hold(6, move(-22, 12)),
        gaze: hold(6, move(0, 6)),
      },
    },
  ],

  writing: [
    {
      name: 'type',
      seconds: 2.4,
      tracks: {
        handL: [...times(5, move(20, 14), move(18, 22))],
        handR: [...times(5, move(-18, 22), move(-20, 14))],
        gaze: times(2, move(-4, 6), move(4, 6)),
        k0: times(5, HIDDEN, SHOWN),
        k1: times(5, SHOWN, HIDDEN),
        i1: [HIDDEN, SHOWN, [move(0, -12), 0.8], [move(0, -24), 0]],
        i2: [HIDDEN, HIDDEN, SHOWN, [move(0, -12), 0]],
        i3: [HIDDEN, HIDDEN, HIDDEN, SHOWN, [move(0, -16), 0]],
      },
    },
    {
      name: 'burst',
      seconds: 3,
      tracks: {
        handL: [...times(8, move(14, 10), move(24, 24)), move(-10, -20), ''],
        handR: [...times(8, move(-24, 24), move(-14, 10)), move(10, -20), ''],
        body: [...times(6, move(0, 3), move(0, 1)), move(0, -8), ''],
        antenna: times(8, turn(14), turn(-14)),
        k2: times(8, HIDDEN, SHOWN),
        k3: times(8, SHOWN, HIDDEN),
        lids: hold(8, size(1, 0.55)),
      },
    },
    {
      name: 'peck',
      seconds: 4,
      tracks: {
        handR: [move(-4, 2), move(-4, 22), move(-4, 2), move(-22, 2), move(-22, 22), move(-22, 2), move(-36, 2), move(-36, 22), move(-30, -12), move(-30, -12)],
        handL: hold(10, move(30, -18)),
        body: ['', turn(6), '', turn(2), turn(7), '', turn(-3), turn(4), turn(-8), turn(-8)],
        gaze: [move(6, 5), move(6, 7), move(6, 5), move(0, 5), move(0, 7), move(0, 5), move(-6, 5), move(-6, 7), move(0, -6), move(0, -6)],
      },
    },
    {
      name: 'scribble',
      seconds: 3.5,
      tracks: {
        pencil: [SHOWN, [move(10, -3), 1], [move(2, 2), 1], [move(16, -2), 1], [move(8, 3), 1], [move(24, -3), 1], [move(16, 2), 1], [move(34, -2), 1], SHOWN],
        handR: [move(-46, 14), move(-36, 11), move(-44, 16), move(-30, 12), move(-38, 17), move(-22, 11), move(-30, 16), move(-12, 12), move(-46, 14)],
        handL: hold(9, move(18, 20)),
        body: hold(9, `${turn(-8)} ${move(0, 4)}`),
        gaze: [move(-6, 7), move(-3, 6), move(-5, 7), move(-1, 6), move(-2, 7), move(2, 6), move(1, 7), move(5, 6), move(-6, 7)],
        mouth: hold(9, ['translate(5px, 1px) scale(0.8, 0.5)', 1]),
      },
    },
  ],

  reading: [
    {
      name: 'pageFlip',
      seconds: 4,
      tracks: {
        gaze: [move(-7, 5), move(7, 5), move(-7, 7), move(7, 7), move(8, 6), move(-7, 5)],
        leaf: ['', '', '', SHOWN, size(0.05, 1.08), size(-1, 1), size(-1, 1)],
        handR: ['', '', '', move(-10, -6), move(-40, -12), move(-60, 0), ''],
        handL: hold(6, move(12, 8)),
      },
    },
    {
      name: 'deepRead',
      seconds: 5,
      tracks: {
        book: hold(6, move(0, -20)),
        handL: hold(6, move(12, -12)),
        handR: hold(6, move(-12, -12)),
        body: [move(0, 4), move(0, 7), move(0, 4), move(0, 7), move(0, 4), move(0, 7)],
        gaze: [move(-8, 4), move(8, 4), move(-8, 7), move(8, 7), move(-8, 9), move(8, 9)],
        antenna: times(3, turn(-16), turn(16)),
      },
    },
    {
      name: 'skim',
      seconds: 3,
      tracks: {
        leaf: times(3, SHOWN, size(0.05, 1.1), size(-1, 1), HIDDEN),
        handR: times(6, move(-14, -8), move(-50, -4)),
        handL: hold(12, move(12, 8)),
        body: times(3, turn(-4), turn(4)),
        gaze: times(6, move(0, 2), move(0, 8)),
        lids: hold(12, size(1.15)),
      },
    },
  ],

  editing: [
    {
      name: 'wrench',
      seconds: 2.4,
      tracks: {
        handR: times(3, `${move(2, -16)} ${turn(-45)}`, `${move(12, 2)} ${turn(20)}`),
        burst: times(3, HIDDEN, [size(1.3), 1]),
        block: times(3, '', move(3, 2)),
        body: times(3, turn(-5), turn(7)),
        gaze: hold(6, move(7, 4)),
      },
    },
    {
      name: 'hammer',
      seconds: 3.2,
      tracks: {
        handR: [...times(2, `${move(-4, -40)} ${turn(-80)}`, `${move(-4, -40)} ${turn(-90)}`, `${move(14, 4)} ${turn(35)}`, `${move(14, 4)} ${turn(35)}`)],
        burst: times(2, HIDDEN, HIDDEN, [size(1.8), 1], HIDDEN),
        block: times(2, '', '', size(1.2, 0.7), size(0.95, 1.08)),
        body: times(2, turn(-10), turn(-13), `${turn(12)} ${size(1.08, 0.92)}`, turn(6)),
        shadow: times(2, '', '', size(1.2, 1), ''),
      },
    },
    {
      name: 'polish',
      seconds: 3,
      tracks: {
        handR: times(4, move(30, -6), move(46, 6), move(30, 18), move(16, 6)),
        block: times(4, turn(-2), turn(2)),
        body: times(4, `${move(8, 0)} ${turn(8)}`, `${move(12, 3)} ${turn(10)}`),
        burst: [...hold(5, HIDDEN), [size(0.5), 1], [size(1.2), 1], HIDDEN],
        handL: hold(16, move(6, 14)),
        mouth: hold(8, [size(1.3, 0.5), 1]),
        gaze: hold(8, move(8, 5)),
      },
    },
  ],

  command: [
    {
      name: 'sprint',
      seconds: 2.4,
      tracks: {
        footL: times(6, move(-12, -10), move(10, 0)),
        footR: times(6, move(10, 0), move(-12, -10)),
        handL: times(6, move(14, -8), move(-8, 8)),
        handR: times(6, move(-8, 8), move(14, -8)),
        body: times(6, move(0, -5), ''),
        speed: times(6, [move(14, 0), 1], [move(-20, 0), 0.1]),
        antenna: times(6, turn(-22), turn(-32)),
        l1: [HIDDEN, size(0.1, 1), '', '', ''],
        l2: ['', HIDDEN, size(0.1, 1), '', ''],
      },
    },
    {
      name: 'liftoff',
      seconds: 3.6,
      tracks: {
        body: [size(1.15, 0.82), `${move(0, -24)} ${turn(10)}`, move(8, -32), `${move(-4, -26)} ${turn(-6)}`, move(6, -32), move(0, -24), size(1.14, 0.84)],
        footL: ['', ...hold(5, turn(30)), ''],
        footR: ['', ...hold(5, turn(-30)), ''],
        flame: ['', ...times(2, [size(1, 1.4), 1], [size(0.7, 0.8), 1]), [size(1, 1.2), 1], ''],
        shadow: ['', ...hold(5, size(0.45, 1)), ''],
        cursor: times(4, HIDDEN, SHOWN),
      },
    },
    {
      name: 'hackKeys',
      seconds: 3,
      tracks: {
        handR: times(7, move(16, -40), move(22, -30)),
        handL: times(7, move(92, -30), move(86, -42)),
        body: hold(8, `${move(10, 0)} ${turn(9)}`),
        gaze: times(4, move(8, -6), move(8, -2)),
        term: times(7, move(1, -1), move(-1, 1)),
        l1: times(3, size(0.1, 1), '', HIDDEN),
        l2: times(3, '', HIDDEN, size(0.1, 1)),
        prompt: times(5, HIDDEN, SHOWN),
      },
    },
    {
      name: 'progressWait',
      seconds: 4,
      tracks: {
        footR: times(8, turn(-22), ''),
        handL: hold(16, move(26, 10)),
        handR: hold(16, move(-26, 10)),
        gaze: hold(10, move(8, -6)),
        body: hold(10, turn(4)),
        l1: [size(0.1, 1), size(0.3, 1), size(0.35, 1), size(0.6, 1), size(0.95, 1), ''],
        cursor: times(5, HIDDEN, SHOWN),
        lids: [...hold(6, ''), size(1, 0.1), '', ''],
      },
    },
  ],

  searching: [
    {
      name: 'sweep',
      seconds: 4,
      tracks: {
        sweep: [move(-44, -4), move(-22, 14), move(0, -2), move(22, 14), move(44, -4), move(0, -12)],
        gaze: [move(-8, 0), move(-4, 5), move(0, 0), move(4, 5), move(8, 0), move(0, -4)],
        body: [turn(-8), turn(-4), '', turn(4), turn(8), ''],
        handR: [move(-44, -4), move(-22, 14), move(0, -2), move(22, 14), move(44, -4), move(0, -12)],
      },
    },
    {
      name: 'inspectGround',
      seconds: 4.5,
      tracks: {
        sweep: [...hold(2, move(-30, 34)), move(-10, 40), move(10, 34), move(30, 40), ...hold(2, move(36, 32))],
        body: hold(7, `${move(0, 8)} ${size(1.08, 0.9)}`),
        handR: [move(-24, 34), move(-24, 34), move(-4, 40), move(16, 34), move(36, 40), move(42, 32), move(42, 32)],
        gaze: [move(-6, 8), move(-6, 8), move(-2, 9), move(2, 8), move(6, 9), move(7, 8), move(7, 8)],
      },
    },
    {
      name: 'found',
      seconds: 3.8,
      tracks: {
        sweep: [move(40, -10), move(-40, 0), move(30, 20), size(1.5), size(1.6), size(1.5), ''],
        mark: ['', '', HIDDEN, [`${move(0, -6)} ${size(1.4)}`, 1], SHOWN, SHOWN, HIDDEN],
        body: [turn(6), turn(-8), turn(4), `${move(0, -18)} ${size(0.94, 1.08)}`, size(1.1, 0.9), move(0, -7), ''],
        lids: ['', '', '', size(1.35), size(1.35), size(1.35), ''],
        handL: ['', '', '', move(-10, -40), move(-4, -28), move(-10, -40), ''],
      },
    },
  ],

  browsing: [
    {
      name: 'spinGlobe',
      seconds: 3,
      tracks: {
        m1: times(3, size(0.05, 1), size(-1, 1), size(0.05, 1)),
        m2: times(3, size(-0.6, 1), size(0.3, 1), size(0.8, 1)),
        m3: times(3, size(0.5, 1), size(-0.8, 1), size(-0.2, 1)),
        handR: times(3, move(8, -30), move(14, -6)),
        gaze: hold(9, move(8, -4)),
        body: times(3, turn(5), ''),
      },
    },
    {
      name: 'surf',
      seconds: 3.6,
      tracks: {
        board: hold(8, SHOWN),
        body: [
          `${move(-14, -12)} ${turn(-14)}`,
          `${move(-22, -6)} ${turn(-18)}`,
          move(-4, -14),
          `${move(14, -12)} ${turn(14)}`,
          `${move(22, -6)} ${turn(18)}`,
          move(4, -14),
          `${move(-10, -10)} ${turn(-10)}`,
        ],
        handL: times(3, move(-14, -28), move(-10, 6)),
        handR: times(3, move(10, 6), move(14, -28)),
        globe: times(3, move(0, -7), ''),
        shadow: hold(7, size(0.7, 1)),
      },
    },
    {
      name: 'clickAround',
      seconds: 4,
      tracks: {
        pointer: [SHOWN, [move(-12, -10), 1], [`${move(-12, -10)} ${size(0.7)}`, 1], [move(-12, -10), 1], [move(10, 8), 1], [`${move(10, 8)} ${size(0.7)}`, 1], [move(-2, 16), 1], SHOWN],
        globe: ['', '', size(0.88), size(1.06), '', size(0.88), size(1.06), ''],
        handL: ['', move(2, -6), move(8, 6), '', move(2, -6), move(8, 6), '', ''],
        gaze: [move(8, -4), move(6, -6), move(6, -6), move(6, -6), move(9, -2), move(9, -2), move(7, 1), ''],
        antenna: ['', '', turn(20), '', '', turn(20), '', ''],
      },
    },
  ],

  delegating: [
    {
      name: 'conduct',
      seconds: 3.2,
      tracks: {
        handR: [...times(3, `${move(6, -40)} ${turn(-40)}`, `${move(-12, -18)} ${turn(5)}`, `${move(14, -20)} ${turn(30)}`)],
        handL: times(4, move(-6, -34), move(-12, -8)),
        body: times(3, turn(-6), '', turn(6)),
        note1: [HIDDEN, [move(-6, -10), 1], [move(0, -22), 0], HIDDEN, [move(-6, -10), 1], [move(0, -22), 0]],
        note2: ['', HIDDEN, [move(6, -10), 1], [move(0, -22), 0], HIDDEN, [move(6, -10), 1]],
        ...smiling,
      },
    },
    {
      name: 'rally',
      seconds: 3.6,
      tracks: {
        swarm: [size(1.12), size(0.7), size(0.66), size(1.2), size(1.15), size(0.9)],
        handL: [move(-18, -36), move(30, -6), move(30, -6), move(-22, -46), move(-20, -44), ''],
        handR: [move(18, -36), move(-30, -6), move(-30, -6), move(22, -46), move(20, -44), ''],
        body: [move(0, -4), size(1.1, 0.9), size(1.12, 0.88), `${move(0, -20)} ${size(0.93, 1.08)}`, size(1.08, 0.92), ''],
      },
    },
    {
      name: 'pointOrders',
      seconds: 4,
      tracks: {
        handR: [...hold(2, `${move(20, -26)} ${turn(35)}`), move(0, -6), ...hold(2, `${move(-4, -48)} ${turn(-35)}`), ''],
        handL: ['', '', move(-18, -28), '', move(12, 4), ''],
        body: [turn(13), turn(10), turn(-4), turn(-10), turn(-10), ''],
        gaze: [move(9, 0), move(9, 0), move(-9, 0), move(-2, -8), move(-2, -8), ''],
        swarm: [move(14, 0), move(14, 0), move(-14, 0), move(0, -10), move(0, -10), ''],
        mouth: times(6, [size(1.1, 1.1), 1], [size(1, 0.4), 1]),
      },
    },
  ],

  multiWorker: [
    team('relayLaunch', [
      ['left', 'meet', 'wait', ball(-56, 0)],
      ['lobL', 'clap', 'duck', ball(-50, -38)],
      ['reach', 'lift', 'wave', ball(0, -76)],
      ['lobR', 'wait', 'dive', ball(50, -38)],
      ['right', 'wave', 'meet', ball(56, 0)],
      ['spread', 'clap', 'clap'],
    ]),
    team('crewHighFive', [
      ['left', 'clap', 'back'],
      ['ready', 'back', 'wait'],
      ['right', 'wait', 'clap'],
      ['gather', 'duck', 'duck'],
      ['spread', 'meet', 'meet'],
      ['jump', 'lift', 'lift'],
    ]),
    team('staircaseAscent', [
      ['left', 'lift', 'wait'],
      ['lobL', 'peak', 'wait'],
      ['jump', 'peak', 'duck'],
      ['lobR', 'dive', 'lift'],
      ['right', 'meet', 'peak'],
      ['crouch', 'duck', 'dive'],
      ['ready', 'wave', 'meet'],
    ]),
    team('safetyNet', [
      ['reach', 'wing', 'wing', ball(0, -78)],
      ['spread', 'dive', 'dive', ball(44, -44)],
      ['scoopR', 'meet', 'duck', ball(54, 13)],
      ['gather', 'clap', 'meet', ball(0, 30)],
      ['crouch', 'duck', 'duck', ball(0, 36)],
      ['jump', 'lift', 'lift', ball(0, 8)],
    ]),
    team('swingBridge', [
      ['lobL', 'wing', 'meet'],
      ['left', 'dive', 'back'],
      ['crouch', 'meet', 'meet'],
      ['right', 'back', 'dive'],
      ['lobR', 'meet', 'wing'],
      ['spread', 'lift', 'lift'],
    ]),
    team('twinBoosters', [
      ['crouch', 'meet', 'meet'],
      ['gather', 'clap', 'clap'],
      ['jump', 'dive', 'dive'],
      ['reach', 'peak', 'peak'],
      ['spread', 'wing', 'wing'],
      ['crouch', 'back', 'back'],
    ]),
    team('rollCall', [
      ['left', 'wave', 'wait'],
      ['left', 'lift', 'wait'],
      ['ready', 'meet', 'wait'],
      ['right', 'wait', 'wave'],
      ['right', 'wait', 'lift'],
      ['gather', 'meet', 'meet'],
      ['spread', 'wave', 'wave'],
    ]),
    team('bucketBrigade', [
      ['scoopL', 'duck', 'wait', ball(-70, 20)],
      ['left', 'meet', 'wait', ball(-54, 4)],
      ['gather', 'wave', 'meet', ball(-14, 24)],
      ['gather', 'back', 'wave', ball(14, 24)],
      ['right', 'wait', 'meet', ball(54, 4)],
      ['lobR', 'wait', 'dive', ball(56, -30)],
      ['reach', 'lift', 'peak', ball(64, -64)],
    ]),
    team('wingInspection', [
      ['scoopL', 'meet', 'back'],
      ['left', 'lift', 'duck'],
      ['lobL', 'wing', 'wait'],
      ['reach', 'peak', 'peak'],
      ['lobR', 'wait', 'wing'],
      ['right', 'duck', 'lift'],
      ['scoopR', 'back', 'meet'],
    ]),
    team('teamBow', [
      ['spread', 'wave', 'wave'],
      ['gather', 'clap', 'clap'],
      ['crouch', 'duck', 'duck'],
      ['crouch', 'duck', 'duck'],
      ['ready', 'meet', 'meet'],
      ['reach', 'lift', 'lift'],
    ]),
    team('leapfrogLine', [
      ['crouch', 'lift', 'duck'],
      ['left', 'peak', 'duck'],
      ['jump', 'dive', 'meet'],
      ['jump', 'duck', 'dive'],
      ['right', 'duck', 'peak'],
      ['crouch', 'duck', 'lift'],
    ]),
    team('splitSearch', [
      ['gather', 'meet', 'meet'],
      ['spread', 'back', 'back'],
      ['scoopL', 'duck', 'wing'],
      ['lobR', 'wait', 'peak', ball(64, -62)],
      ['right', 'wave', 'dive', ball(54, -28)],
      ['gather', 'clap', 'meet', ball(12, 24)],
    ]),
    team('pushAndPull', [
      ['left', 'meet', 'back'],
      ['scoopL', 'clap', 'back'],
      ['gather', 'meet', 'meet'],
      ['scoopR', 'back', 'clap'],
      ['right', 'back', 'meet'],
      ['spread', 'back', 'back'],
      ['gather', 'meet', 'meet'],
    ]),
    team('beaconSweep', [
      ['lobL', 'peak', 'duck', ball(-64, -64)],
      ['reach', 'wing', 'wait', ball(-34, -78)],
      ['reach', 'lift', 'lift', ball(0, -84)],
      ['reach', 'wait', 'wing', ball(34, -78)],
      ['lobR', 'duck', 'peak', ball(64, -64)],
      ['right', 'wave', 'clap', ball(60, -14)],
    ]),
    team('pendulumCrew', [
      ['left', 'back', 'meet'],
      ['lobL', 'wing', 'dive'],
      ['jump', 'lift', 'lift'],
      ['lobR', 'dive', 'wing'],
      ['right', 'meet', 'back'],
      ['crouch', 'duck', 'duck'],
      ['left', 'back', 'meet'],
    ]),
    team('doubleDrum', [
      ['scoopL', 'duck', 'wave'],
      ['lobL', 'clap', 'wait'],
      ['scoopR', 'wave', 'duck'],
      ['lobR', 'wait', 'clap'],
      ['crouch', 'duck', 'duck'],
      ['spread', 'wave', 'wave'],
      ['crouch', 'duck', 'duck'],
    ]),
    team('rescueLift', [
      ['scoopR', 'wait', 'duck'],
      ['right', 'meet', 'duck'],
      ['gather', 'clap', 'meet'],
      ['lobR', 'dive', 'lift'],
      ['jump', 'peak', 'wing'],
      ['spread', 'dive', 'dive'],
    ]),
    team('victoryArch', [
      ['crouch', 'back', 'back'],
      ['spread', 'wing', 'wing'],
      ['reach', 'peak', 'peak'],
      ['jump', 'peak', 'peak'],
      ['ready', 'dive', 'dive'],
      ['left', 'wave', 'meet'],
      ['right', 'meet', 'wave'],
    ]),
    {
      name: 'bankFormation',
      seconds: 3.6,
      tracks: {
        swarm: [turn(-10), turn(-18), turn(-12), '', turn(10), turn(18), turn(12)],
        body: [turn(5), turn(9), turn(6), '', turn(-5), turn(-9), turn(-6)],
        handL: [move(-9, -20), move(-14, -32), move(-9, -20), '', move(-6, 6), move(-10, 8), ''],
        handR: [move(6, 6), move(10, 8), '', '', move(9, -20), move(14, -32), move(9, -20)],
        gaze: [move(5, -2), move(8, -5), move(7, -3), '', move(-5, -2), move(-8, -5), move(-7, -3)],
      },
    },
    {
      name: 'liftOffTogether',
      seconds: 3.2,
      tracks: {
        body: [size(1.1, 0.88), move(0, -18), move(0, -24), move(0, -18), move(0, -21), move(0, -12), size(1.08, 0.92)],
        swarm: ['', move(0, -6), move(0, -24), move(0, -28), move(0, -20), move(0, -23), move(0, -8)],
        flame: ['', [size(1, 1.2), 1], [size(0.8, 0.8), 1], SHOWN, [size(1, 0.7), 1], HIDDEN, ''],
        shadow: ['', size(0.7, 1), size(0.5, 1), size(0.7, 1), size(0.6, 1), size(0.8, 1), ''],
        ...smiling,
      },
    },
  ],

  multiSession: [
    team('crossDesk', [
      ['spread', 'meet', 'meet', palmL, palmR],
      ['lobL', 'dive', 'duck', highL, lowR],
      ['reach', 'lift', 'wave', sky, basket],
      ['lobR', 'duck', 'dive', highR, lowL],
      ['spread', 'meet', 'meet', palmR, palmL],
      ['gather', 'clap', 'clap'],
    ]),
    team('mergeNotes', [
      ['reach', 'peak', 'peak', topL, topR],
      ['spread', 'dive', 'dive', highL, highR],
      ['crouch', 'meet', 'meet', lowL, lowR],
      ['gather', 'wave', 'wave', ball(-12, 24), ball(12, 24)],
      ['gather', 'clap', 'clap', basket],
      ['scoopR', 'wait', 'duck', lowR],
    ]),
    team('splitTicket', [
      ['scoopL', 'duck', 'wait', lowL],
      ['gather', 'meet', 'meet', basket],
      ['crouch', 'clap', 'clap', ball(-14, 30), ball(14, 30)],
      ['spread', 'meet', 'meet', palmL, palmR],
      ['jump', 'dive', 'dive', highL, highR],
      ['reach', 'peak', 'peak', topL, topR],
    ]),
    team('loopBack', [
      ['right', 'wait', 'meet', palmR],
      ['lobR', 'wave', 'wing', topR],
      ['reach', 'lift', 'lift', sky],
      ['lobL', 'dive', 'back', highL],
      ['left', 'meet', 'wait', palmL],
      ['gather', 'wave', 'meet', basket],
      ['right', 'wait', 'meet', palmR],
    ]),
    team('twinElevators', [
      ['scoopL', 'duck', 'peak', lowL, topR],
      ['left', 'meet', 'dive', palmL, highR],
      ['lobL', 'dive', 'meet', highL, palmR],
      ['reach', 'peak', 'duck', topL, lowR],
      ['spread', 'dive', 'dive', highL, highR],
      ['crouch', 'meet', 'meet', palmL, palmR],
    ]),
    team('volleyReturn', [
      ['left', 'meet', 'back', palmL],
      ['lobL', 'clap', 'wait', highL],
      ['reach', 'lift', 'wave', sky],
      ['lobR', 'wait', 'peak', topR],
      ['reach', 'wave', 'wing', ball(16, -72)],
      ['lobL', 'dive', 'wait', highL],
      ['scoopL', 'duck', 'clap', lowL],
    ]),
    team('deskSort', [
      ['gather', 'meet', 'meet', ball(-12, 24), ball(12, 24)],
      ['scoopL', 'duck', 'wait', lowL, basket],
      ['left', 'meet', 'wave', palmL, basket],
      ['scoopR', 'clap', 'duck', palmL, lowR],
      ['right', 'wait', 'meet', palmL, palmR],
      ['spread', 'back', 'back', ball(-80, 0), ball(80, 0)],
    ]),
    team('tapToSync', [
      ['left', 'clap', 'meet', highL, palmR],
      ['scoopL', 'duck', 'wait', lowL, palmR],
      ['right', 'meet', 'clap', palmL, highR],
      ['scoopR', 'wait', 'duck', palmL, lowR],
      ['jump', 'lift', 'lift', highL, highR],
      ['crouch', 'duck', 'duck', lowL, lowR],
    ]),
    team('skyMeeting', [
      ['lobL', 'lift', 'back', highL],
      ['reach', 'peak', 'dive', topL, highR],
      ['reach', 'peak', 'peak', ball(-24, -76), ball(24, -76)],
      ['jump', 'wing', 'wing', sky],
      ['lobR', 'wave', 'dive', highR],
      ['right', 'wait', 'meet', palmR],
    ]),
    team('sidePocket', [
      ['scoopR', 'wave', 'duck', lowR],
      ['gather', 'meet', 'meet', basket],
      ['scoopL', 'duck', 'wait', lowL],
      ['left', 'back', 'wave', ball(-84, 4)],
      ['lobL', 'wing', 'lift', ball(-84, -48)],
      ['reach', 'peak', 'clap', topL],
    ]),
    team('overUnder', [
      ['lobL', 'peak', 'wait', topL, palmR],
      ['reach', 'wing', 'dive', sky, highR],
      ['lobR', 'wait', 'peak', topR, ball(22, -74)],
      ['right', 'clap', 'meet', palmR, ball(-34, -70)],
      ['gather', 'dive', 'wave', basket, highL],
      ['scoopL', 'meet', 'wait', lowL, palmL],
    ]),
    team('catchUp', [
      ['left', 'meet', 'duck', palmL],
      ['lobL', 'dive', 'wave', highL, palmL],
      ['reach', 'peak', 'lift', sky, highL],
      ['lobR', 'wave', 'peak', topR, sky],
      ['right', 'wait', 'meet', palmR, highR],
      ['scoopR', 'clap', 'duck', lowR, palmR],
    ]),
    team('threeWayCheck', [
      ['gather', 'meet', 'meet', palmL, basket, palmR],
      ['lobL', 'dive', 'wait', highL, basket, palmR],
      ['crouch', 'meet', 'meet', palmL, ball(0, 40), palmR],
      ['lobR', 'wait', 'dive', palmL, basket, highR],
      ['spread', 'clap', 'clap', palmL, basket, palmR],
    ]),
    team('risingQueue', [
      ['scoopL', 'duck', 'wait', lowL],
      ['left', 'meet', 'wait', palmL, lowL],
      ['lobL', 'dive', 'wave', highL, palmL, lowL],
      ['reach', 'peak', 'lift', topL, highL, palmL],
      ['reach', 'wing', 'peak', sky, topL, highL],
      ['lobR', 'lift', 'wing', topR, sky, topL],
    ]),
    team('unpackPair', [
      ['reach', 'peak', 'peak', sky],
      ['reach', 'wing', 'wing', ball(-28, -74), ball(28, -74)],
      ['lobR', 'peak', 'dive', topL, highR],
      ['right', 'dive', 'meet', highL, palmR],
      ['left', 'meet', 'back', palmL, ball(82, 0)],
      ['spread', 'back', 'wave', ball(-82, 0), ball(82, 0)],
    ]),
    team('roundRobin', [
      ['reach', 'meet', 'meet', sky, palmL, palmR],
      ['lobR', 'dive', 'duck', highR, highL, lowR],
      ['right', 'peak', 'meet', palmR, sky, basket],
      ['scoopL', 'duck', 'dive', lowR, highR, lowL],
      ['gather', 'meet', 'meet', basket, palmR, palmL],
      ['lobL', 'dive', 'wave', lowL, lowR, highL],
      ['reach', 'meet', 'duck', palmL, basket, sky],
    ]),
    team('stackReview', [
      ['right', 'wait', 'meet', palmR],
      ['lobR', 'wave', 'dive', highR, palmR],
      ['reach', 'lift', 'peak', topR, highR, palmR],
      ['lobR', 'clap', 'dive', highR, palmR, lowR],
      ['gather', 'meet', 'duck', palmR, lowR, basket],
      ['scoopL', 'duck', 'wait', lowR, basket, lowL],
    ]),
    team('bounceMail', [
      ['left', 'meet', 'wait', palmL],
      ['scoopL', 'duck', 'wave', ball(-44, 40)],
      ['gather', 'clap', 'meet', ball(0, 20)],
      ['scoopR', 'back', 'duck', ball(44, 40)],
      ['right', 'wave', 'meet', palmR],
      ['lobR', 'lift', 'wing', topR],
    ]),
    {
      name: 'bounceBetween',
      seconds: 3.6,
      tracks: {
        ball1: [ball(-48, -12), ball(-48, -55), ball(-48, -64), ball(-48, -52), ball(-48, -12), ball(-48, -10), ball(-48, -12)],
        ball2: [ball(48, -12), ball(48, -10), ball(48, -12), ball(48, -52), ball(48, -64), ball(48, -55), ball(48, -12)],
        handL: [move(-6, -6), move(-6, -28), move(-6, -16), move(-6, -10), move(-6, -6), move(-6, -4), move(-6, -6)],
        handR: [move(6, -6), move(6, -4), move(6, -6), move(6, -10), move(6, -16), move(6, -28), move(6, -6)],
        gaze: [move(-6, 0), move(-8, -5), move(-6, -6), move(0, -6), move(6, -6), move(8, -5), move(6, 0)],
        antenna: [turn(-10), turn(-24), turn(-16), '', turn(16), turn(24), turn(10)],
      },
    },
    {
      name: 'swapSides',
      seconds: 3.2,
      tracks: {
        ball1: [ball(-52, -8), ball(-58, -42), ball(-36, -70), ball(0, -80), ball(36, -70), ball(58, -42), ball(52, -8)],
        ball2: [ball(52, -8), ball(62, 10), ball(40, 28), ball(0, 34), ball(-40, 28), ball(-62, 10), ball(-52, -8)],
        body: [size(1.08, 0.92), move(0, -4), move(0, -12), move(0, -16), move(0, -12), move(0, -4), size(1.08, 0.92)],
        shadow: ['', '', size(0.8, 1), size(0.6, 1), size(0.8, 1), '', ''],
        gaze: [move(-6, 0), move(-8, -3), move(-5, -6), move(0, -6), move(5, -6), move(8, -3), move(6, 0)],
      },
    },
  ],

  multiSessionWorkers: [
    team('tripleLaunch', [
      ['gather', 'meet', 'meet', palmL, basket, palmR],
      ['crouch', 'duck', 'duck', lowL, ball(0, 38), lowR],
      ['jump', 'dive', 'dive', highL, ball(0, 12), highR],
      ['reach', 'peak', 'peak', topL, basket, topR],
      ['spread', 'wing', 'wing', ball(-86, -46), basket, ball(86, -46)],
      ['gather', 'wave', 'wave', HIDDEN, basket],
    ]),
    team('orbitExchange', [
      ['left', 'meet', 'peak', palmL, topR],
      ['lobL', 'dive', 'wing', highL, sky],
      ['reach', 'peak', 'lift', ball(-26, -80), topL],
      ['lobR', 'dive', 'peak', topR, highL],
      ['spread', 'meet', 'meet', palmR, palmL],
      ['crouch', 'duck', 'duck', lowR, lowL],
    ]),
    team('roofTruss', [
      ['spread', 'back', 'back', ball(-84, 0), ball(84, 0)],
      ['jump', 'wing', 'wing', ball(-84, -42), ball(84, -42)],
      ['reach', 'peak', 'peak', topL, topR, sky],
      ['lobL', 'dive', 'peak', highL, topR, ball(-20, -76)],
      ['lobR', 'peak', 'dive', topL, highR, ball(20, -76)],
      ['reach', 'peak', 'peak', topL, topR, sky],
    ]),
    team('conveyorCrew', [
      ['scoopL', 'duck', 'wait', lowL],
      ['gather', 'meet', 'wave', basket, lowL],
      ['scoopR', 'duck', 'duck', lowR, basket, lowL],
      ['right', 'meet', 'meet', palmR, lowR, basket],
      ['lobR', 'lift', 'dive', highR, palmR, lowR],
      ['reach', 'clap', 'peak', topR, highR, palmR],
    ]),
    team('cascadeCatch', [
      ['reach', 'peak', 'peak', sky, topL, topR],
      ['lobL', 'dive', 'peak', ball(-24, -74), highL, topR],
      ['left', 'meet', 'dive', topL, palmL, highR],
      ['scoopL', 'duck', 'meet', highL, lowL, palmR],
      ['gather', 'meet', 'duck', palmL, basket, lowR],
      ['spread', 'clap', 'clap', palmL, basket, palmR],
    ]),
    team('tandemSlingshot', [
      ['gather', 'meet', 'meet', basket],
      ['crouch', 'back', 'back', ball(0, 42)],
      ['scoopL', 'duck', 'wave', lowL],
      ['lobL', 'wing', 'lift', topL],
      ['jump', 'peak', 'peak', sky],
      ['lobR', 'lift', 'wing', topR],
      ['right', 'clap', 'meet', palmR],
    ]),
    team('alternatingStacks', [
      ['left', 'meet', 'wait', palmL, highL, topL],
      ['lobL', 'dive', 'wave', palmL, highL, sky],
      ['lobR', 'lift', 'peak', palmL, topL, topR],
      ['reach', 'meet', 'dive', palmL, sky, highR],
      ['right', 'dive', 'meet', highL, topR, palmR],
      ['reach', 'peak', 'clap', sky, highR, palmR],
      ['lobR', 'wave', 'peak', topR, highR, palmR],
    ]),
    team('anchorAndScout', [
      ['scoopL', 'duck', 'wait', lowL, palmR],
      ['lobR', 'duck', 'wing', lowL, highR],
      ['reach', 'meet', 'peak', lowL, sky],
      ['lobL', 'lift', 'wave', palmL, topL],
      ['left', 'clap', 'meet', palmL, highL],
      ['gather', 'meet', 'clap', basket, palmL],
    ]),
    team('parachuteDrop', [
      ['reach', 'peak', 'peak', topL, sky, topR],
      ['lobL', 'wing', 'dive', ball(-84, -48), topL, highR],
      ['left', 'dive', 'meet', highL, ball(-78, -34), palmR],
      ['scoopL', 'duck', 'back', lowL, palmL, ball(78, 4)],
      ['gather', 'clap', 'duck', basket, lowL, lowR],
    ]),
    team('doubleGate', [
      ['crouch', 'duck', 'duck', lowL, lowR],
      ['lobL', 'peak', 'duck', highL, lowR],
      ['left', 'wing', 'wave', palmL, basket],
      ['right', 'wave', 'wing', basket, palmR],
      ['lobR', 'duck', 'peak', lowL, highR],
      ['spread', 'meet', 'meet', palmL, palmR],
    ]),
    team('followTheLeader', [
      ['lobR', 'meet', 'dive', highR],
      ['reach', 'dive', 'peak', topR, highR],
      ['jump', 'peak', 'wing', sky, topR, highR],
      ['lobL', 'wing', 'peak', topL, sky, topR],
      ['left', 'dive', 'lift', highL, topL, sky],
      ['scoopL', 'meet', 'wave', palmL, highL, topL],
    ]),
    team('cornerKicks', [
      ['scoopL', 'duck', 'back', lowL],
      ['lobL', 'dive', 'wait', highL],
      ['reach', 'peak', 'lift', sky],
      ['lobR', 'wave', 'dive', highR, palmR],
      ['scoopR', 'meet', 'duck', palmR, lowR],
      ['gather', 'clap', 'wave', lowR, basket],
      ['scoopL', 'duck', 'meet', basket, lowL],
    ]),
    team('twoWayRadio', [
      ['lobL', 'wing', 'meet', topL],
      ['reach', 'peak', 'wave', sky],
      ['lobR', 'wait', 'peak', topR],
      ['right', 'duck', 'clap', palmR, highR],
      ['reach', 'lift', 'wing', palmR, sky],
      ['lobL', 'peak', 'meet', palmR, topL],
      ['spread', 'clap', 'clap', palmR, palmL],
    ]),
    team('balanceScale', [
      ['spread', 'meet', 'meet', palmL, palmR, basket],
      ['scoopL', 'duck', 'lift', lowL, highR, ball(-22, 28)],
      ['lobR', 'duck', 'peak', lowL, topR, ball(-32, 32)],
      ['gather', 'meet', 'meet', palmL, palmR, basket],
      ['scoopR', 'lift', 'duck', highL, lowR, ball(22, 28)],
      ['lobL', 'peak', 'duck', topL, lowR, ball(32, 32)],
    ]),
    team('fanOut', [
      ['reach', 'lift', 'lift', sky],
      ['jump', 'peak', 'peak', sky, ball(-22, -74), ball(22, -74)],
      ['reach', 'wing', 'wing', sky, topL, topR],
      ['spread', 'back', 'back', sky, ball(-84, -24), ball(84, -24)],
      ['crouch', 'duck', 'duck', HIDDEN, lowL, lowR],
      ['gather', 'clap', 'clap', HIDDEN, ball(-14, 26), ball(14, 26)],
    ]),
    team('switchbackRun', [
      ['right', 'wait', 'meet', palmR],
      ['scoopR', 'wave', 'duck', lowR, palmR],
      ['gather', 'meet', 'lift', basket, highR],
      ['scoopL', 'duck', 'peak', lowL, topR],
      ['left', 'meet', 'wing', palmL, sky],
      ['lobL', 'dive', 'wave', highL, topL],
    ]),
    team('signalEcho', [
      ['left', 'clap', 'back', palmL],
      ['lobL', 'dive', 'wait', highL],
      ['jump', 'lift', 'lift', topL, topR],
      ['lobR', 'wait', 'dive', HIDDEN, highR],
      ['right', 'back', 'clap', HIDDEN, palmR],
      ['spread', 'wave', 'wave', palmL, palmR],
      ['jump', 'wing', 'wing', highL, highR],
    ]),
    team('bringItHome', [
      ['reach', 'peak', 'peak', topL, sky, topR],
      ['lobR', 'wing', 'dive', topL, topR, highR],
      ['right', 'dive', 'meet', highL, highR, palmR],
      ['scoopR', 'meet', 'duck', palmL, palmR, lowR],
      ['gather', 'clap', 'clap', lowL, lowR, basket],
      ['gather', 'wave', 'wave', ball(-16, 26), ball(16, 26), basket],
      ['jump', 'lift', 'lift'],
    ]),
    {
      name: 'dispatchPairs',
      seconds: 3.6,
      tracks: {
        ball1: [ball(-44, -8), ball(-56, -26), ball(-82, -44), ball(-103, -38), [move(-110, -28), 0], HIDDEN, HIDDEN],
        ball2: [ball(44, -8), ball(44, -6), ball(44, -8), ball(56, -26), ball(82, -44), ball(103, -38), [move(110, -28), 0]],
        handL: [move(-2, -4), move(-14, -20), move(-24, -24), move(-12, -12), '', '', ''],
        handR: [move(2, -4), move(2, -2), move(2, -4), move(14, -20), move(24, -24), move(12, -12), ''],
        gaze: [move(-6, 0), move(-8, -4), move(-8, -6), move(6, 0), move(8, -4), move(8, -6), ''],
        swarm: [size(0.9), '', move(-8, -6), move(-16, -10), move(8, -6), move(16, -10), size(1.12, 1)],
      },
    },
    {
      name: 'signalTowers',
      seconds: 4,
      tracks: {
        ball1: times(2, ball(-74, -48), ball(-74, -72), ball(-74, -48), ball(-74, -42)),
        ball2: times(2, ball(74, -48), ball(74, -42), ball(74, -48), ball(74, -72)),
        swarm: times(2, move(0, -8), `${move(0, -12)} ${turn(14)}`, move(0, -8), `${move(0, -12)} ${turn(-14)}`),
        antenna: times(2, '', turn(-42), '', turn(42)),
        body: times(2, '', turn(-5), '', turn(5)),
        gaze: times(2, move(0, -4), move(-8, -6), move(0, -4), move(8, -6)),
      },
    },
  ],

  waiting: [
    {
      name: 'hopWave',
      seconds: 2.4,
      tracks: {
        body: times(2, size(1.12, 0.86), `${move(0, -22)} ${size(0.94, 1.08)}`, size(1.08, 0.92), ''),
        handR: times(4, `${move(20, -48)} ${turn(-25)}`, `${move(4, -52)} ${turn(25)}`),
        shadow: times(2, size(1.15, 1), size(0.6, 1), size(1.1, 1), ''),
        badge: times(4, size(1.25), ''),
      },
    },
    {
      name: 'semaphore',
      seconds: 3,
      tracks: {
        handL: times(3, move(-18, -52), move(-22, 4)),
        handR: times(3, move(22, 4), move(18, -52)),
        body: times(3, turn(-10), turn(10)),
        badge: times(3, turn(-22), turn(22)),
        mouth: hold(6, [size(1.4, 1.5), 1]),
      },
    },
    {
      name: 'tapFoot',
      seconds: 4,
      tracks: {
        footR: times(7, `${move(3, -2)} ${turn(-28)}`, ''),
        handL: hold(14, move(30, 10)),
        handR: hold(14, move(-30, 10)),
        body: [turn(-6), turn(-6), turn(-6), turn(6), turn(6), turn(6)],
        gaze: [move(0, -5), move(0, -5), move(7, -5), move(7, -5), '', ''],
        badge: [...times(3, move(0, -7), ''), size(1.3), ''],
        lids: [...hold(8, size(1, 0.55)), ''],
      },
    },
  ],

  completed: [
    {
      name: 'confetti',
      seconds: 3.4,
      tracks: {
        confetti: [
          ['translate(var(--x), var(--y)) scale(0.3)', 0],
          ['translate(var(--x), var(--y)) scale(0.5)', 1],
          ['translate(calc(var(--x) * 0.25), calc(var(--y) * 0.1)) rotate(120deg)', 1],
          ['translate(0px, 0px) rotate(240deg)', 1],
          ['translate(0px, 14px) rotate(330deg)', 1],
          ['translate(0px, 34px) rotate(420deg)', 0],
        ],
        body: [size(1.15, 0.82), `${move(0, -28)} ${size(0.92, 1.1)}`, size(1.14, 0.84), move(0, -10), '', ''],
        handL: [move(4, 6), move(-14, -52), move(-10, -40), move(-14, -48), move(-4, -16), ''],
        handR: [move(-4, 6), move(14, -52), move(10, -40), move(14, -48), move(4, -16), ''],
        shadow: [size(1.2, 1), size(0.55, 1), size(1.2, 1), size(0.8, 1), '', ''],
      },
    },
    {
      name: 'victoryDance',
      seconds: 3.2,
      tracks: {
        body: times(4, `${move(-12, -8)} ${turn(-14)}`, size(1.08, 0.92), `${move(12, -8)} ${turn(14)}`, size(1.08, 0.92)),
        footL: times(4, move(-6, -9), '', '', ''),
        footR: times(4, '', '', move(6, -9), ''),
        handL: times(4, move(-10, -42), '', move(6, 6), ''),
        handR: times(4, move(-6, 6), '', move(10, -42), ''),
        twinkle: times(4, size(1.5), size(0.4)),
      },
    },
    {
      name: 'proudGlow',
      seconds: 5,
      tracks: {
        body: hold(6, `${move(0, -5)} ${size(1.05)}`),
        handL: hold(6, move(18, 12)),
        handR: hold(6, move(-18, 12)),
        trophy: [[`${move(0, 14)} ${size(0.3)}`, 0], [size(1.2), 1], SHOWN, [move(0, -4), 1], SHOWN, [move(0, -8), 0]],
        aura: [HIDDEN, [size(1.2), 0.6], [size(0.9), 0.3], [size(1.3), 0.6], [size(1), 0.2], HIDDEN],
        twinkle: times(3, [turn(90), 1], [turn(180), 0.2]),
      },
    },
  ],

  failed: [
    {
      name: 'droopRain',
      seconds: 4,
      tracks: {
        body: [`${move(0, 6)} ${size(1.06, 0.92)}`, `${move(0, 8)} ${size(1.08, 0.9)}`, `${move(0, 6)} ${size(1.06, 0.92)}`, `${move(0, 8)} ${size(1.08, 0.9)}`, move(0, 5)],
        antenna: hold(5, turn(75)),
        handL: hold(5, move(6, 24)),
        handR: hold(5, move(-6, 24)),
        cloud: [move(-10, 0), move(0, -3), move(10, 0), move(0, -3), move(-6, 0)],
        drop: times(5, [move(0, 0), 1], [move(-4, 16), 0]),
      },
    },
    {
      name: 'shortCircuit',
      seconds: 3,
      tracks: {
        body: ['', move(-7, 0), move(7, 0), move(-5, 0), move(5, 0), '', turn(-12), turn(-14), turn(-12), ''],
        open: ['', HIDDEN, SHOWN, HIDDEN, SHOWN, '', HIDDEN, HIDDEN, SHOWN, ''],
        sad: ['', SHOWN, HIDDEN, SHOWN, HIDDEN, '', SHOWN, SHOWN, HIDDEN, ''],
        antenna: ['', turn(-30), turn(35), turn(-20), turn(20), '', turn(60), turn(65), turn(40), ''],
        smoke: ['', '', '', '', '', HIDDEN, [move(0, -6), 0.9], [move(4, -18), 0.7], [move(-3, -30), 0], ''],
        burst: ['', [size(1), 1], HIDDEN, [size(1.3), 1], HIDDEN, '', '', '', '', ''],
      },
    },
  ],
};

export const SCENES = Object.keys(VARIANTS);

/** A random variant of the scene, never `last` while there is another; `sleeping` asks for the sleeping ones. */
export function pickVariant(scene: string, last: string, sleeping: boolean): Variant {
  const all = VARIANTS[scene]!;
  // Weight 0 marks the variants only a sleeper plays.
  const pool = all.filter(variant => (variant.weight === 0) === sleeping && variant.name !== last);
  let roll = Math.random() * pool.reduce((sum, variant) => sum + (variant.weight || 1), 0);
  return pool.find(variant => (roll -= variant.weight || 1) < 0) ?? pool[pool.length - 1] ?? all[0]!;
}
