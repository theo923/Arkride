import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { OpenItem, SessionInfo } from '../shared/types.ts';
import { useKept } from './chatMemory.ts';
import { Frame } from './CommandDialogs.tsx';
import { editDraft } from './drafts.ts';
import { Icon } from './Icon.tsx';
import { Menu } from './Menu.tsx';
import { call, notify, openSession, set, useStore } from './store.ts';

const labels = { unfinished: 'Unfinished', blocked: 'Blocked', unverified: 'Unverified' };
const countText = (count: number) => `${count} open ${count === 1 ? 'item' : 'items'}`;

export function OpenCount({ count }: { count: number }) {
  return count ? (
    <span className="open-count" role="img" title={countText(count)} aria-label={countText(count)}>
      <Icon name="list" />
      {count}
    </span>
  ) : null;
}

function Description({ item }: { item: OpenItem }) {
  return (
    <span className="open-description">
      {!item.deferred && <strong>{labels[item.kind]}</strong>} {item.text}
    </span>
  );
}

function showSource(source: string) {
  const element = document.getElementById(`origin-${source}`);
  if (!element) return notify('The original message is no longer in this transcript.');
  element.scrollIntoView({ block: 'center' });
  element.focus({ preventScroll: true });
}

type Draft = { source: string; text: string };

function Choices({ info, task, cancel }: { info: SessionInfo; task: Draft | OpenItem; cancel?(): void }) {
  const draft = !('version' in task);
  const [text, edit] = useState(task.text);
  const [sending, send] = useState(false);
  const disabled = sending || info.mergingFiles || (draft && (!text.trim() || text.length > 500));
  const choose = async (action: 'todo' | 'now') => {
    send(true);
    try {
      await call('chooseItem', info.id, draft ? { source: task.source, text } : task.version, action);
      cancel?.();
      if (action === 'todo') notify('Saved as a to-do');
    } catch {
      // `call` shows the error. Keep the draft editable.
    } finally {
      send(false);
    }
  };
  return (
    <>
      {draft && (
        <>
          <textarea
            autoFocus
            rows={3}
            aria-label="New to-do"
            placeholder="What needs doing?"
            value={text}
            disabled={sending}
            onChange={event => edit(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') cancel?.();
            }}
          />
          {text.length > 500 && <p className="warn-text">Shorten the task to 500 characters.</p>}
        </>
      )}
      <div className="work-actions">
        {(draft || !task.deferred) && (
          <button type="button" disabled={disabled} onClick={() => void choose('todo')}>
            Save as to-do
          </button>
        )}
        <button type="button" className="link" disabled={disabled} onClick={() => void choose('now')}>
          Do now
        </button>
        {draft && (
          <button type="button" className="link" disabled={sending} onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
    </>
  );
}

export function OpenItems({ info, draft, cancel }: { info: SessionInfo; draft?: Draft; cancel(): void }) {
  const { id, openItems = [], mergingFiles } = info;
  const [collapsed, collapse] = useKept<string[]>(`${id}:open-items`, []);
  const expanded = !!draft || openItems.some(item => !collapsed.includes(item.version));
  // Adding an item opens the whole list, even after that item is closed.
  useEffect(() => {
    if (expanded && collapsed.length) collapse([]);
  }, [expanded, collapsed, collapse]);
  const { pending = [], saved = [] } = Object.groupBy(openItems, item => (item.deferred ? 'saved' : 'pending'));
  const resume = (chosen: OpenItem[]) => {
    const message = `Resume and verify the following open work. Report each item that stays unfinished by its existing id:\n${chosen.map(item => `- ${item.id}: ${item.text}`).join('\n')}`;
    flushSync(() => editDraft(id, ({ text }) => ({ text: text.trim() ? `${text}\n${message}` : message, walk: null })));
    const box = document.querySelector<HTMLTextAreaElement>('.orchestrator .composer textarea')!;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    for (const item of chosen) void call('chooseItem', id, item.version, 'draft');
  };
  const close = (item: OpenItem, resolved: boolean) => {
    void call('closeItem', id, item.version, resolved).then(() => notify(resolved ? 'Marked resolved' : 'Dismissed without marking done'));
  };
  const row = (item: OpenItem) => (
    <li key={item.id}>
      <div className="work-text">
        <Description item={item} />
        <Menu icon="more" label={`Actions for ${item.text}`} title="Item actions" disabled={mergingFiles}>
          {item.source && (
            <button role="menuitem" onClick={() => showSource(item.source!)}>
              Go to message
            </button>
          )}
          <button role="menuitem" onClick={() => resume([item])}>
            Resume in message box
          </button>
          <button role="menuitem" onClick={() => close(item, true)}>
            Mark resolved
          </button>
          <button role="menuitem" onClick={() => close(item, false)}>
            Dismiss
          </button>
        </Menu>
      </div>
      <Choices info={info} task={item} />
    </li>
  );
  return (
    <aside className="open-work" aria-label="Open items">
      <div className="open-heading">
        <button type="button" aria-expanded={expanded} disabled={!!draft} onClick={() => collapse(expanded ? openItems.map(item => item.version) : [])}>
          <Icon name="chevron" />
          <span aria-live="polite">{pending.length || draft ? `Draft to-dos · ${pending.length + Number(!!draft)}` : `To-dos · ${saved.length}`}</span>
        </button>
        {pending.length > 1 && (
          <button type="button" className="link" disabled={mergingFiles} onClick={() => resume(pending)}>
            Resume all
          </button>
        )}
      </div>
      {expanded && (
        <div className="work-list">
          {draft && <Choices key={draft.source} info={info} task={draft} cancel={cancel} />}
          {!!pending.length && <ul>{pending.map(row)}</ul>}
          {!!saved.length && (
            <>
              {(!!pending.length || draft) && <h3>To-dos · {saved.length}</h3>}
              <ul>{saved.map(row)}</ul>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

/** Only the pending versions shown in the second dialog can be acknowledged. */
export function useWorkReview(ids: string[], close: () => void, finalize: (reviewed: string[]) => void, action: string, disabled: boolean) {
  const sessions = useStore(state => state.app!.sessions);
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirming, confirm] = useState<string>();
  const groups = sessions.flatMap(entry => {
    if (!ids.includes(entry.id)) return [];
    const items = entry.openItems?.filter(item => !item.deferred);
    return items?.length ? [{ entry, items }] : [];
  });
  const versions = groups.flatMap(({ entry, items }) => items.map(item => `${entry.id}/${item.version}`));
  const key = versions.join(',');
  const review = (entry: SessionInfo) => {
    dialog.current!.close();
    close();
    void openSession(entry.id);
    set({ layout: 'main', workerId: null });
  };
  const submit = () => {
    if (disabled) return;
    if (versions.length) confirm(key);
    else finalize([]);
  };
  const confirmation =
    confirming !== undefined &&
    createPortal(
      <Frame
        dialog={dialog}
        title="Work is still pending"
        className="work-confirm"
        onClose={() => confirm(undefined)}
        onSubmit={() => {
          if (disabled || confirming !== key) return;
          dialog.current!.close();
          finalize(versions);
        }}
        footer={
          <>
            <button type="button" onClick={() => dialog.current!.close()}>
              Go back
            </button>
            <button type="submit" className="primary" disabled={disabled || confirming !== key}>
              {action} anyway
            </button>
          </>
        }
      >
        {confirming !== key ? (
          <p role="alert">The pending items changed. Go back and review them again.</p>
        ) : (
          <>
            <p>Finalizing won’t complete these items. They’ll stay open in their sessions.</p>
            {groups.map(({ entry, items }) => (
              <section key={entry.id} className="open-warning">
                <button type="button" className="link" onClick={() => review(entry)}>
                  Review {entry.title || 'New session'}
                </button>
                <ul>
                  {items.map(item => (
                    <li key={item.id}>
                      <Description item={item} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </Frame>,
      document.body,
    );
  return { submit, confirmation, label: versions.length ? `${action} · ${versions.length} pending` : action };
}
