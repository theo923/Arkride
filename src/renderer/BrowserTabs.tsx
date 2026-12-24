/*
 * The browser tabs a message is about. Only the side panel has a browser around it to attach them from.
 */
import { useSyncExternalStore } from 'react';
import type { Browser, BrowserTab } from '../shared/browser.ts';
import { currentTab } from './attachments.ts';
import { editDraft } from './drafts.ts';
import { Icon } from './Icon.tsx';

interface Props {
  browser: Browser;
  draftKey: string;
  /** The draft's. */
  attached: BrowserTab[];
}

const useTabs = (browser: Browser) => useSyncExternalStore(browser.subscribe, browser.tabs);

const toggle = (draftKey: string, tab: BrowserTab) =>
  editDraft(draftKey, ({ tabs }) => ({ tabs: tabs.some(other => other.id === tab.id) ? tabs.filter(other => other.id !== tab.id) : [...tabs, tab], walk: null }));

/** Attaches the tab the user is looking at. */
export function TabButton({ browser, draftKey, attached, disabled }: Props & { disabled?: boolean }) {
  const tab = useTabs(browser).find(other => other.current);
  const on = !!tab && attached.some(other => other.id === tab.id);
  return (
    <button
      className="icon-button"
      aria-label="Attach this tab"
      aria-pressed={on}
      title={tab ? `${on ? 'Remove' : 'Attach'} this tab: ${tab.title}` : 'Agents cannot use this page'}
      disabled={disabled || !tab}
      onClick={() => toggle(draftKey, tab!)}
    >
      <Icon name="tab" />
    </button>
  );
}

/** The open tabs, in the menu of things to add. */
export function TabRows({ browser, draftKey, attached }: Props) {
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
            const on = attached.some(other => other.id === tab.id);
            return (
              <button key={tab.id} role="menuitemcheckbox" aria-checked={on} title={tab.url} onClick={() => toggle(draftKey, tab)}>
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
  const open = useTabs(browser);
  const control = useSyncExternalStore(browser.subscribe, browser.controlOn);
  return (
    <>
      {attached.map(tab => {
        const { title, url } = currentTab(tab, open);
        return (
          <div key={tab.id} className="chip" title={url}>
            <Icon name="tab" />
            <span className="ellipsis">{title}</span>
            <button className="icon-button" aria-label={`Remove tab ${title}`} title="Remove" onClick={() => toggle(draftKey, tab)}>
              <Icon name="close" />
            </button>
          </div>
        );
      })}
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
