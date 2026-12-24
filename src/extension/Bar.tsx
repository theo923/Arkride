import { useEffect, useState, useSyncExternalStore } from 'react';
import { Icon } from '../renderer/Icon.tsx';
import { controlOn, setControl, subscribe } from './tools.ts';

/** Above the workspace: the tab the agent acts on by default, and whether it may. */
export function Bar() {
  const on = useSyncExternalStore(subscribe, controlOn);
  const [title, setTitle] = useState('');
  const [inTab, setInTab] = useState(true);

  useEffect(() => {
    const read = async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      setTitle(tab?.title || tab?.url || '');
    };
    void read();
    void chrome.tabs.getCurrent().then(tab => setInTab(!!tab));
    chrome.tabs.onActivated.addListener(read);
    chrome.tabs.onUpdated.addListener(read);
    return () => {
      chrome.tabs.onActivated.removeListener(read);
      chrome.tabs.onUpdated.removeListener(read);
    };
  }, []);

  return (
    <header className="bar">
      <span className="ellipsis" title={title}>
        <span className="faint">Tab: </span>
        {title || 'none'}
      </span>
      <label title="Lets Arkride's agents see and control the tabs of this browser">
        <input type="checkbox" role="switch" checked={on} onChange={event => setControl(event.target.checked)} />
        Page control
      </label>
      {!inTab && (
        <button className="icon-button" aria-label="Open in tab" title="Open in tab" onClick={() => void chrome.runtime.openOptionsPage()}>
          <Icon name="external" />
        </button>
      )}
    </header>
  );
}
