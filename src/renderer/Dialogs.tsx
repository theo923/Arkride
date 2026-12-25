import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { answerDialog, currentDialog, type QueuedDialog, subscribeDialogs } from './dialogQueue.ts';
import { Icon } from './Icon.tsx';

function AppDialog({ entry }: { entry: QueuedDialog }) {
  const { title = 'Arkride', message, detail, buttons, primary = 0, cancelId = 0 } = entry.request;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const choice = useRef(cancelId);

  useEffect(() => {
    dialog.current!.showModal();
    first.current!.focus();
  }, []);

  // Closed before it leaves the queue, so that focus goes back where it was.
  const choose = (index: number) => {
    choice.current = index;
    dialog.current!.close();
  };

  return (
    <dialog
      ref={dialog}
      className="app-dialog"
      aria-labelledby={`${id}title`}
      aria-describedby={`${id}message`}
      // Caught at the key: Chromium lets a second Esc through a cancelled `cancel`.
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        choose(cancelId);
      }}
      onCancel={event => {
        event.preventDefault();
        choose(cancelId);
      }}
      onClose={() => answerDialog(entry, choice.current)}
    >
      <header>
        <span id={`${id}title`}>{title}</span>
        <button className="icon-button" type="button" aria-label="Close" onClick={() => choose(cancelId)}>
          <Icon name="close" />
        </button>
      </header>
      <p id={`${id}message`}>{message}</p>
      {detail && <p className="faint">{detail}</p>}
      <footer>
        {buttons.map((label, index) => (
          <button key={label} ref={index === primary ? first : undefined} className={index === primary ? 'primary' : undefined} type="button" onClick={() => choose(index)}>
            {label}
          </button>
        ))}
      </footer>
    </dialog>
  );
}

/** The app's own message boxes, one at a time. */
export function DialogHost() {
  const entry = useSyncExternalStore(subscribeDialogs, currentDialog);
  return entry ? <AppDialog key={entry.request.id} entry={entry} /> : null;
}
