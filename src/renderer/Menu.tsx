import { type KeyboardEvent, type MouseEvent, type ReactNode, useId } from 'react';
import { Icon } from './Icon.tsx';

interface MenuProps {
  icon: 'plus' | 'more';
  label: string;
  title: string;
  /** Added to the button's class. */
  className?: string;
  disabled?: boolean;
  /** Buttons with a `menuitem` role, each with its own `onClick`. */
  children: ReactNode;
}

function onKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(at + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]!.focus();
}

/** Closes before the item's own handler runs: closing gives the focus back to the button, which the choice may move on. */
function onChoose(event: MouseEvent<HTMLElement>) {
  if ((event.target as Element).closest('button:not(:disabled)')) event.currentTarget.hidePopover();
}

/** An icon button and the menu it opens. */
export function Menu({ icon, label, title, className = '', disabled, children }: MenuProps) {
  const id = `menu-${useId().replace(/[^\w-]/g, '')}`;
  return (
    <>
      <button className={`icon-button ${className}`} disabled={disabled} popoverTarget={id} style={{ anchorName: `--${id}` }} aria-label={label} aria-haspopup="menu" title={title}>
        <Icon name={icon} />
      </button>
      <div
        className="popover menu"
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        style={{ positionAnchor: `--${id}` }}
        onKeyDown={onKeyDown}
        onClickCapture={onChoose}
        onToggle={event => {
          if (event.newState === 'open') event.currentTarget.querySelector('button')!.focus();
        }}
      >
        {children}
      </div>
    </>
  );
}
