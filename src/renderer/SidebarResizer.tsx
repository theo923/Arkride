import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_SIDEBAR, MIN_SIDEBAR, sidebarWidth } from './sidebarWidth.ts';

const KEY = 'sidebarWidth';

function apply(width: number | null) {
  if (width === null) document.documentElement.style.removeProperty('--side-user');
  else document.documentElement.style.setProperty('--side-user', `${width}px`);
}

apply(sidebarWidth(Number(localStorage.getItem(KEY) ?? NaN)));

/** The sidebar's right edge: drag or use the arrow keys to set its width, double-click for the default. Kept in localStorage. */
export function SidebarResizer() {
  const handle = useRef<HTMLDivElement>(null);
  /** How far right of the edge the drag was picked up. */
  const grab = useRef(0);
  const [shown, setShown] = useState(0);
  // The handle sits on the edge, so its position is the width the window actually allows.
  const measure = () => setShown(handle.current!.offsetLeft + handle.current!.offsetWidth / 2);
  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const resize = (value: number | null) => {
    const width = sidebarWidth(value);
    apply(width);
    if (width === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(width));
    measure();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const width = { ArrowLeft: shown - 16, ArrowRight: shown + 16, Home: MIN_SIDEBAR, End: MAX_SIDEBAR }[event.key];
    if (width === undefined) return;
    event.preventDefault();
    resize(width);
  };
  return (
    <div
      ref={handle}
      className="sidebar-resizer"
      role="separator"
      tabIndex={0}
      aria-label="Sidebar width"
      aria-orientation="vertical"
      aria-valuemin={MIN_SIDEBAR}
      aria-valuemax={MAX_SIDEBAR}
      aria-valuenow={shown}
      title="Drag to resize; double-click to reset"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        grab.current = event.clientX - shown;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX - grab.current);
      }}
      onDoubleClick={() => resize(null)}
      onKeyDown={onKeyDown}
    />
  );
}
