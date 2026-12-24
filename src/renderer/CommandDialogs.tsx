import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { MAC } from './platform.ts';
import { openSession, set, useStore } from './store.ts';

interface FrameProps {
  dialog: RefObject<HTMLDialogElement | null>;
  title: string;
  className?: string;
  /** Under the title. */
  header?: ReactNode;
  footer: ReactNode;
  /** Asked before Esc closes. */
  mayClose?: () => boolean;
  onSubmit?: (form: HTMLFormElement) => void;
  onClose?: () => void;
  children: ReactNode;
}

/** A command's dialog, framed as Settings. */
export function Frame({ dialog, title, className = '', header, footer, mayClose, onSubmit, onClose = () => set({ dialog: null }), children }: FrameProps) {
  const id = useId();
  useEffect(() => dialog.current!.showModal(), []);
  const dismiss = () => {
    if (mayClose?.() ?? true) dialog.current!.close();
  };
  return (
    <dialog
      ref={dialog}
      className={`settings ${className}`}
      aria-labelledby={id}
      // Caught at the key: Chromium lets a second Esc through a cancelled `cancel`.
      onKeyDown={event => {
        // In a select's open menu or a model picker, which has handled it, Esc closes that alone.
        if (event.key !== 'Escape' || event.defaultPrevented || event.target instanceof HTMLOptionElement) return;
        event.preventDefault();
        dismiss();
      }}
      onCancel={event => {
        event.preventDefault();
        dismiss();
      }}
      onClose={event => {
        // React bubbles dialog events through portals to the parent settings form.
        event.stopPropagation();
        onClose();
      }}
    >
      <form
        method="dialog"
        noValidate
        onSubmit={event => {
          event.preventDefault();
          event.stopPropagation();
          onSubmit?.(event.currentTarget);
        }}
      >
        <header>
          <h2 id={id}>{title}</h2>
          {header}
        </header>
        <div className="settings-body">{children}</div>
        <footer className="dialog-actions">{footer}</footer>
      </form>
    </dialog>
  );
}

/** The project's sessions, newest first. */
export function ResumeDialog() {
  const sessions = useStore(state => state.app!.sessions);
  const projectId = useStore(state => state.projectId);
  const dialog = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState('');
  const [index, setIndex] = useState(0);
  const query = filter.trim().toLowerCase();
  const rows = sessions.filter(entry => entry.projectId === projectId && (entry.title || 'New session').toLowerCase().includes(query)).toSorted((a, b) => b.updatedAt - a.updatedAt);
  const at = Math.min(index, rows.length - 1);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current!.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const open = (id: string) => {
    dialog.current!.close();
    void openSession(id);
  };
  return (
    <Frame
      dialog={dialog}
      title="Resume a session"
      header={
        <input
          type="search"
          className="resume-filter"
          aria-label="Filter sessions"
          placeholder="Filter sessions"
          value={filter}
          onChange={event => {
            setFilter(event.target.value);
            setIndex(0);
          }}
          onKeyDown={event => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              if (rows.length) setIndex((at + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (rows[at]) open(rows[at].id);
            }
          }}
        />
      }
      footer={
        <button type="button" onClick={() => dialog.current!.close()}>
          Cancel
        </button>
      }
    >
      <div ref={list} className="resume-list" role="listbox" aria-label="Sessions">
        {rows.map((entry, position) => (
          <button key={entry.id} type="button" role="option" aria-selected={position === at} onClick={() => open(entry.id)}>
            <span className="ellipsis">{entry.title || 'New session'}</span>
            <span className="faint">{new Date(entry.updatedAt).toLocaleString()}</span>
          </button>
        ))}
      </div>
      {!rows.length && <p className="faint">No session matches</p>}
    </Frame>
  );
}

/** Every shortcut Arkride answers, as the components that do define them. */
const HOTKEYS: [group: string, keys: [key: string, does: string][]][] = [
  ['Window', [[`${MAC ? 'Cmd' : 'Ctrl'}+B`, 'Show or hide the sidebar']]],
  [
    'Message box',
    [
      ['Enter', 'Send'],
      ['Shift+Enter', 'New line'],
      ['Ctrl+Enter, Ctrl+Q', 'Queue until the current work is done'],
      ['Up, Down', 'Recall earlier messages, from the first or last line'],
      ['Alt+Up', 'Take back the last queued message'],
      ['/', 'List the commands'],
    ],
  ],
  [
    'Command list',
    [
      ['Up, Down', 'Choose a command'],
      ['Tab', 'Complete it'],
      ['Enter', 'Complete it, or run one typed in full'],
      ['Esc', 'Close the list'],
    ],
  ],
  [
    'Model picker',
    [
      ['Up, Down', 'Move through providers or models'],
      ['Left, Right', 'Switch between providers and models'],
      ['Enter', 'Choose; from the search field, the first match'],
      ['Esc', 'Close'],
    ],
  ],
  [
    'Elsewhere',
    [
      ['Left, Right, Home, End', 'Switch tabs in a dialog'],
      ['Enter', 'Enlarge the focused picture'],
      ['Esc', 'Close a dialog or an enlarged picture'],
      ...(MAC ? [['Cmd+Q', 'Quit Arkride'] as [string, string]] : []),
    ],
  ],
];

export function HotkeysDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <Frame
      dialog={dialog}
      title="Keyboard shortcuts"
      footer={
        <button type="button" onClick={() => dialog.current!.close()}>
          Close
        </button>
      }
    >
      {HOTKEYS.map(([group, keys]) => (
        <section key={group}>
          <h3>{group}</h3>
          <dl className="hotkeys">
            {keys.map(([key, does]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Frame>
  );
}
