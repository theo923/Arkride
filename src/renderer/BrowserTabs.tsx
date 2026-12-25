/*
 * Both composers follow the current tab or pin individual tabs to a draft.
 */
import { useSyncExternalStore } from 'react';
import { tabStore, type Browser, type BrowserTab } from '../shared/browser.ts';
import { attachedTabs } from './attachments.ts';
import { editDraft } from './drafts.ts';
import { Icon } from './Icon.tsx';
import { setFollowTab, useStore } from './store.ts';

export let desktopTabs: Browser | undefined;
export function connectDesktopTabs() {
  const { browserAccess, onBrowserTabs } = window.arkride;
  if (!browserAccess || !onBrowserTabs) return;
  const { browser, update } = tabStore((on, id) => void browserAccess(on ? 'on' : 'off', id));
  onBrowserTabs(update);
  desktopTabs = browser;
}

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
function useDetach(browser: Browser, draftKey: string) {
  const current = useTabs(browser).find(tab => tab.current);
  const follow = useStore(state => state.followTab);
  return (tab: BrowserTab) => {
    if (follow && tab.id === current?.id) setFollowTab(false);
    unpin(draftKey, tab.id);
  };
}

/** Turns attaching the tab the user is looking at on and off. */
export function TabButton({ browser, disabled }: Props & { disabled?: boolean }) {
  const tab = useTabs(browser).find(other => other.current);
  const on = useStore(state => state.followTab);
  return (
    <button
      className="icon-button"
      aria-label="Follow the active browser tab"
      aria-pressed={on}
      title={on ? 'Stop following the active tab' : tab ? `Follow the active tab: ${tab.title}` : 'Select a connected browser in Settings → omp and open a web page'}
      disabled={disabled || (!tab && !on)}
      onClick={() => setFollowTab(!on)}
    >
      <Icon name="tab" />
    </button>
  );
}

/** The open tabs, in the menu of things to add. */
export function TabRows({ browser, draftKey, pinned }: Omit<Props, 'attached'> & { pinned: BrowserTab[] }) {
  const tabs = useTabs(browser);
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
            const on = pinned.some(other => other.id === tab.id);
            return (
              <button
                key={tab.id}
                role="menuitemcheckbox"
                aria-checked={on}
                title={`${on ? 'Unpin' : 'Pin'}: ${tab.url}`}
                onClick={() => (on ? unpin(draftKey, tab.id) : editDraft(draftKey, ({ tabs }) => ({ tabs: [...tabs, tab], walk: null })))}
              >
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
  const open = useTabs(browser);
  const missing = attached.some(tab => !open.some(other => other.id === tab.id));
  const detach = useDetach(browser, draftKey);
  return (
    <>
      {attached.map(tab => (
        <div key={tab.id} className="chip" title={tab.url}>
          <Icon name="tab" />
          <span className="ellipsis">{tab.title}</span>
          <button className="icon-button" aria-label={`Remove tab ${tab.title}`} title="Remove" onClick={() => detach(tab)}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      {missing && (
        <p className="tab-note faint" role="status">
          A pinned tab is closed or belongs to another profile. Its title and address will still be sent.
        </p>
      )}
      {attached.length > 0 && !missing && !control && (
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
