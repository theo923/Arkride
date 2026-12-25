import { useId } from 'react';
import { AUTO_WORKERS, MAX_WORKERS } from '../shared/limits.ts';
import type { WorkerLimit as Limit } from '../shared/types.ts';

const OPTIONS: Limit[] = ['auto', ...Array.from({ length: MAX_WORKERS }, (_, index) => index + 1)];

const hint = (limit: Limit) =>
  limit === 'auto'
    ? `The orchestrator decides for each task, using 1 to ${AUTO_WORKERS} workers at a time.`
    : limit === 1
      ? 'One worker at a time. Uses the least quota.'
      : `${limit} workers at a time when the work splits into enough parts, fewer for small tasks. Uses quota sooner.`;

/** The setting for how many workers to have at work at the same time. */
export function WorkerLimit({ value, onChange }: { value: Limit; onChange: (value: Limit) => void }) {
  const label = useId();
  return (
    <div className="worker-limit">
      <span id={label}>Workers at the same time</span>
      <div className="segmented" role="group" aria-labelledby={label}>
        {OPTIONS.map(option => (
          <button key={option} type="button" aria-pressed={value === option} onClick={() => onChange(option)}>
            {option === 'auto' ? 'Auto' : option}
          </button>
        ))}
      </div>
      <p className="faint">{hint(value)}</p>
    </div>
  );
}
