import type { Status } from '../shared/types.ts';

/** omp's status glyph; the stylesheet draws it and spins the running one. */
export function StatusGlyph({ status, title }: { status: Status | 'needs'; title?: string }) {
  return <span className="status" data-status={status} title={title} />;
}

// Icons are solid and heavy: round nodes and bodies filled, joined by thick round strokes.

/** A filled round node. */
const dot = (x: number, y: number, r = 1.6) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** The part of an icon that is filled in; its stroke rounds the corners. */
const FILLS: Partial<Record<string, string>> = {
  account: dot(8, 4.75, 2.5) + 'M3 13.5c0-5.3 10-5.3 10 0z',
  archive: 'M2 2.5h12v3H2z',
  branch: dot(4.5, 3.5) + dot(4.5, 12.5) + dot(11.5, 5),
  merge: dot(3.5, 3.5) + dot(12.5, 3.5) + dot(8, 12.5),
  list: dot(3, 4, 0.6) + dot(3, 8, 0.6) + dot(3, 12, 0.6),
  more: dot(3, 8, 0.6) + dot(8, 8, 0.6) + dot(13, 8, 0.6),
  settings: dot(10, 5) + dot(6, 11),
  edit: 'M3 10l7-7 3 3-7 7-3.5.5z',
  pin: 'M6 2.5h4v4l2 3H4l2-3z',
  folder: 'M2 4h4l1.5 1.5H14V13H2z',
  file: 'M3.5 2.5h5V6H12v7.5H3.5z',
  screenshot: 'M2 3h12v8.5H2z',
  tab: 'M2 3h5v3H2z',
  skill: 'M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z',
  plug: 'M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0z',
  stop: 'M4.5 4.5h7v7h-7z',
  viewMain: 'M2 3h6v10H2z',
  viewWorkers: 'M8 3h6v10H8z',
  sidebar: 'M2 3h4v10H2z',
};

const PATHS = {
  viewMain: 'M2 3h12v10H2z',
  viewSplit: 'M2 3h12v10H2zM8 3v10M5 6v4M11 6v4',
  viewWorkers: 'M2 3h12v10H2z',
  sidebar: 'M2 3h12v10H2zM6 3v10',
  plus: 'M8 3v10M3 8h10',
  list: 'M6.5 4h7M6.5 8h7M6.5 12h7',
  more: '',
  terminal: 'M3 4l4 4-4 4M9 12h4',
  account: '',
  edit: '',
  pin: 'M8 9.5v4',
  archive: 'M3 6.5v7h10v-7M6.5 9h3',
  close: 'M4 4l8 8M12 4l-8 8',
  chevron: 'M6 4l4 4-4 4',
  back: 'M10 4L6 8l4 4',
  undo: 'M6 3L3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H7',
  send: 'M8 13V3.5M4 7.5l4-4 4 4',
  stop: '',
  settings: 'M2 5h12M2 11h12',
  folder: '',
  expand: 'M9.5 3H13v3.5M13 3L9 7M6.5 13H3V9.5M3 13l4-4',
  external: 'M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.5L13 6M13 3v3h-3',
  attach: 'M12.5 7.5L8 12a3 3 0 0 1-4.2-4.2L8.5 3a2 2 0 0 1 2.8 2.8L6.7 10.5a1 1 0 0 1-1.4-1.4L9.5 5',
  file: 'M10.5 2.5L12 4',
  screenshot: 'M5.5 14h5M8 11.5V14',
  tab: 'M2 3h12v10H2zM7 6h7',
  skill: '',
  slash: 'M10 3L6 13',
  globe: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c-3 3.5-3 8.5 0 12M8 2c3 3.5 3 8.5 0 12',
  plug: 'M6 2v3M10 2v3M8 11v3',
  check: 'M3 8.5L6.5 12 13 4.5',
  queue: 'M3 4h10M3 8h5M3 12h5M11.5 8v6M8.5 11h6',
  merge: 'M3.5 3.5C3.5 8 8 7.5 8 12.5C8 7.5 12.5 8 12.5 3.5',
  branch: 'M4.5 3.5v9M11.5 5c0 4.5-7 2.5-7 6',
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      className="icon"
      data-icon={name}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
      {FILLS[name] && <path d={FILLS[name]} fill="currentColor" />}
    </svg>
  );
}
