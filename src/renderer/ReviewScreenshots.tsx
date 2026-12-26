import { useEffect, useState } from 'react';
import { errorText } from './store.ts';

type Side = 'Before' | 'After';
interface Shot {
  file: Blob;
  name: string;
  revision: string;
  width: number;
  height: number;
}
type Pair = Partial<Record<Side, Shot>>;
const sides: Side[] = ['Before', 'After'];

/** Keep full-size images out of localStorage. Reading one session never reads other sessions' blobs. */
function screenshots(id: string, change?: { side: Side; shot?: Shot }) {
  const { promise, resolve, reject } = Promise.withResolvers<Pair>();
  const request = indexedDB.open('arkride-review', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('screenshots');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction('screenshots', change ? 'readwrite' : 'readonly');
    const store = tx.objectStore('screenshots');
    const pair: Pair = {};
    tx.oncomplete = () => resolve(pair);
    tx.onabort = () => reject(tx.error);
    if (change) {
      const key = [id, change.side];
      if (change.shot) store.put(change.shot, key);
      else store.delete(key);
    }
    for (const side of sides) {
      const read = store.get([id, side]);
      read.onsuccess = () => {
        pair[side] = read.result;
      };
    }
    db.close();
  };
  return promise;
}

function Picture({ shot, side }: { shot: Shot; side: Side }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(shot.file);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [shot.file]);
  return <img src={src} alt={`${side}: ${shot.name}`} />;
}

export function ReviewScreenshots({ id, revision }: { id: string; revision: string }) {
  const [pair, set] = useState<Pair>({});
  const [busy, working] = useState(true);
  const [failure, fail] = useState('');
  const [split, move] = useState(50);
  useEffect(() => {
    let current = true;
    screenshots(id)
      .then(
        result => {
          if (current) set(result);
        },
        error => {
          if (current) fail(errorText(error));
        },
      )
      .finally(() => {
        if (current) working(false);
      });
    return () => {
      current = false;
    };
  }, [id]);
  async function update(side: Side, input: File | 'capture' | 'remove') {
    working(true);
    fail('');
    try {
      let shot: Shot | undefined;
      if (input !== 'remove') {
        let file: Blob;
        if (input === 'capture') {
          const image = await window.arkride.screenshot!();
          file = new Blob([Uint8Array.from(atob(image.data), char => char.charCodeAt(0))], { type: image.mimeType });
        } else file = input;
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
        const bitmap = await createImageBitmap(file);
        shot = { file, name: input === 'capture' ? 'Screen capture' : input.name, revision, width: bitmap.width, height: bitmap.height };
        bitmap.close();
      }
      set(await screenshots(id, { side, shot }));
    } catch (reason) {
      fail(errorText(reason));
    } finally {
      working(false);
    }
  }
  const { Before, After } = pair;
  return (
    <section className="review-pictures" aria-label="Screenshot comparison">
      <h3>Screenshot comparison</h3>
      <p className="faint">Saved on this device only. Use the same viewport and page state for both images.</p>
      <div className="review-imports">
        {sides.map(side => {
          const shot = pair[side];
          return (
            <div key={side}>
              <label>
                {side}
                <input
                  aria-label={`${side} screenshot`}
                  type="file"
                  disabled={busy || !revision}
                  accept="image/png,image/jpeg,image/webp"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (file) void update(side, file);
                    event.target.value = '';
                  }}
                />
              </label>
              {shot && (
                <p>
                  {shot.name} · {shot.width} × {shot.height} {revision && shot.revision !== revision && <span className="warn-text">Earlier revision</span>}
                </p>
              )}
              <div className="row">
                {window.arkride.screenshot && (
                  <button type="button" disabled={busy || !revision} onClick={() => void update(side, 'capture')}>
                    Capture {side.toLowerCase()}
                  </button>
                )}
                {shot && (
                  <button type="button" disabled={busy} aria-label={`Remove ${side.toLowerCase()} screenshot`} onClick={() => void update(side, 'remove')}>
                    Remove
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {failure && (
        <p role="alert" className="error-text">
          {failure}
        </p>
      )}
      {Before && After && (
        <>
          {(Before.width !== After.width || Before.height !== After.height) && <p className="warn-text">Different dimensions. Images are fitted without stretching.</p>}
          <label className="row">
            Before
            <input type="range" aria-label="Reveal before" aria-valuetext={`${split}% before`} min={0} max={100} value={split} onChange={event => move(Number(event.target.value))} />
            After
          </label>
        </>
      )}
      {(Before || After) && (
        <div className="review-comparison">
          {After && <Picture shot={After} side="After" />}
          {Before && (
            <div style={After ? { position: 'absolute', inset: 0, clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}>
              <Picture shot={Before} side="Before" />
            </div>
          )}
          {Before && After && <span style={{ left: `${split}%` }} />}
        </div>
      )}
    </section>
  );
}
