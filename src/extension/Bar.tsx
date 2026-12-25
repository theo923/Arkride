import { useEffect, useState, useSyncExternalStore } from 'react';
import { Icon } from '../renderer/Icon.tsx';

/** Above the workspace: the tab the agent acts on by default, and whether it may. */
export function Bar() {
  const { subscribe, controlOn, setControl, tabs } = window.arkride.browser!;
  const on = useSyncExternalStore(subscribe, controlOn);
  const title = useSyncExternalStore(subscribe, tabs).find(tab => tab.current)?.title;
  const [inTab, setInTab] = useState(true);
  useEffect(() => {
    void chrome.tabs.getCurrent().then(tab => setInTab(!!tab));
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
