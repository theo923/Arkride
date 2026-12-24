/*
 * The browser tabs a message is about. Only the side panel has a browser around it to attach them from.
 * The tab the user is looking at is attached by itself until they turn that off; others are pinned to the draft.
 */
import { useSyncExternalStore } from 'react';
import type { Browser, BrowserTab } from '../shared/browser.ts';
import { attachedTabs } from './attachments.ts';
import { editDraft } from './drafts.ts';
import { Icon } from './Icon.tsx';
import { setFollowTab, useStore } from './store.ts';

interface Props {
  browser: Browser;
  draftKey: string;
  /** What the message goes with, from `useAttachedTabs`. */
  attached: BrowserTab[];
}

const useTabs = (browser: Browser) => useSyncExternalStore(browser.subscribe, browser.tabs);

const NONE: BrowserTab[] = [];
const never = () => () => {};
const none = () => NONE;

/** The draft's pinned tabs and the current one; none where there is no browser. */
export function useAttachedTabs(browser: Browser | undefined, pinned: BrowserTab[]) {
  const open = useSyncExternalStore(browser?.subscribe ?? never, browser?.tabs ?? none);
  const follow = useStore(state => state.followTab);
  return attachedTabs(pinned, open, follow);
}

const unpin = (draftKey: string, id: number) => editDraft(draftKey, ({ tabs }) => ({ tabs: tabs.filter(tab => tab.id !== id), walk: null }));

/** Removing the current tab while it attaches by itself turns that off. */
function useToggle(browser: Browser, draftKey: string, attached: BrowserTab[]) {
  const current = useTabs(browser).find(tab => tab.current);
  const follow = useStore(state => state.followTab);
  return (tab: BrowserTab) => {
    if (!attached.some(other => other.id === tab.id)) return editDraft(draftKey, ({ tabs }) => ({ tabs: [...tabs, tab], walk: null }));
    if (follow && tab.id === current?.id) setFollowTab(false);
    unpin(draftKey, tab.id);
  };
}

/** Turns attaching the tab the user is looking at on and off. */
export function TabButton({ browser, draftKey, attached, disabled }: Props & { disabled?: boolean }) {
  const tab = useTabs(browser).find(other => other.current);
  const on = !!tab && attached.some(other => other.id === tab.id);
  return (
    <button
      className="icon-button"
      aria-label="Attach the current tab"
      aria-pressed={on}
      title={tab ? `${on ? 'Stop attaching' : 'Attach'} the current tab: ${tab.title}` : 'Agents cannot use this page'}
      disabled={disabled || !tab}
      onClick={() => {
        setFollowTab(!on);
        if (on) unpin(draftKey, tab!.id);
      }}
    >
      <Icon name="tab" />
    </button>
  );
}

/** The open tabs, in the menu of things to add. */
export function TabRows({ browser, draftKey, attached }: Props) {
  const tabs = useTabs(browser);
  const toggle = useToggle(browser, draftKey, attached);
  if (!tabs.length) return null;
  return (
    <div role="group" aria-label="Browser tabs">
      <div className="command-group" role="presentation">
        Browser tabs
      </div>
      <div className="add-list" role="presentation">
        {tabs
          .toSorted((a, b) => Number(b.current) - Number(a.current))
          .map(tab => {
            const on = attached.some(other => other.id === tab.id);
            return (
              <button key={tab.id} role="menuitemcheckbox" aria-checked={on} title={tab.url} onClick={() => toggle(tab)}>
                <Icon name="tab" />
                <span className="ellipsis">{tab.title}</span>
                {on && <Icon name="check" />}
              </button>
            );
          })}
      </div>
    </div>
  );
}

export function TabChips({ browser, draftKey, attached }: Props) {
  const control = useSyncExternalStore(browser.subscribe, browser.controlOn);
  const toggle = useToggle(browser, draftKey, attached);
  return (
    <>
      {attached.map(tab => (
        <div key={tab.id} className="chip" title={tab.url}>
          <Icon name="tab" />
          <span className="ellipsis">{tab.title}</span>
          <button className="icon-button" aria-label={`Remove tab ${tab.title}`} title="Remove" onClick={() => toggle(tab)}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      {attached.length > 0 && !control && (
        <p className="tab-note faint" role="status">
          Page control is off, so the agent cannot see {attached.length > 1 ? 'these tabs' : 'this tab'}.{' '}
          <button type="button" className="link" onClick={() => browser.setControl(true)}>
            Turn on
          </button>
        </p>
      )}
    </>
  );
}
