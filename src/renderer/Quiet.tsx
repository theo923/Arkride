import { useMemo } from 'react';
import type { Item } from '../shared/types.ts';
import { formatElapsed, useNow } from './store.ts';

/** How long a running agent sends nothing before this shows. */
const QUIET_MS = 8000;

/** Where the three beetles hover, across a 320 wide scene whose drone rests in the middle. */
const BEETLES = [60, 160, 260];

/** Shown while a running agent has sent nothing for a while, so that the transcript does not look frozen. */
export function Quiet({ items, memory }: { items: Item[]; memory: string }) {
  const last = items.at(-1);
  // Not `items`: a change to the agent alone makes a new array of the same items.
  const heard = useMemo(() => ({ at: Date.now(), what: [memory, items.length, last] }), [memory, items.length, last]);
  const ms = useNow(true) - heard.at;
  if (ms < QUIET_MS) return null;
  return (
    <div className="sweep">
      <div className="sweep-scene">
        {/* Behind the game, and the one thing announced: the count below changes every second. */}
        <div className="sweep-word" role="status">
          Work in progress
        </div>
        <BugSweep />
      </div>
      <div className="sweep-since">quiet for {formatElapsed(ms)}</div>
    </div>
  );
}

/** A hover drone slides under three beetles and pops them in turn. */
function BugSweep() {
  return (
    <svg viewBox="0 0 320 100" aria-hidden="true">
      {BEETLES.map(x => (
        <g key={x} className="sweep-lane" transform={`translate(${x} 0)`}>
          <path className="sweep-pulse" d="M0 68v8" />
          <g transform="translate(0 36)">
            <g className="sweep-bob">
              <g className="sweep-beetle">
                <path d="M-7-3l-5-3M-8 1h-6M-7 5l-5 3M7-3l5-3M8 1h6M7 5l5 3M-2-9l-3-4M2-9l3-4" />
                <circle cy="-7" r="3.5" />
                <ellipse cy="2" rx="8" ry="8.5" />
                <path d="M0-6v16" />
              </g>
              <path className="sweep-burst" d="M0-9v-6M0 9v6M-9 0h-6M9 0h6M-7-7l-4-4M7-7l4-4M-7 7l-4 4M7 7l4 4" />
            </g>
          </g>
        </g>
      ))}
      <g transform="translate(160 86)">
        <g className="sweep-drone">
          <ellipse className="sweep-rotor" cx="-17" cy="-3" rx="8" ry="2" />
          <ellipse className="sweep-rotor" cx="17" cy="-3" rx="8" ry="2" />
          <path d="M-17-1l8 5M17-1l-8 5M0-5v-5" />
          <rect x="-10" y="-5" width="20" height="13" rx="6.5" />
          <circle className="sweep-lens" cy="1.5" r="2.5" />
        </g>
      </g>
    </svg>
  );
}
