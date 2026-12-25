/**
 * Every movement the companion knows. A variant names the parts it moves (`data-part` in the SVG) and the poses
 * each passes through. The player adds the resting pose at both ends, so any variant can follow any other.
 */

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
