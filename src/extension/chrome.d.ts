/** The parts of the extension API this extension uses. */
declare namespace chrome {
  export interface Event<Listener> {
    addListener(listener: Listener): void;
    removeListener(listener: Listener): void;
  }

  export namespace runtime {
    interface Port {
      name: string;
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: Event<(message: string) => void>;
      onDisconnect: Event<() => void>;
    }
    function connect(options: { name: string }): Port;
    function sendNativeMessage(host: string, message: object): Promise<import('../shared/browser.ts').Endpoint>;
    const onConnect: Event<(port: Port) => void>;
    const onStartup: Event<() => void>;
    const onInstalled: Event<() => void>;
    function openOptionsPage(): Promise<void>;
    function getManifest(): { version_name?: string };
    function reload(): void;
  }

  export namespace sidePanel {
    function setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
  }
  export namespace alarms {
    function create(name: string, options: { periodInMinutes: number }): Promise<void>;
    const onAlarm: Event<() => void>;
  }
  export namespace storage {
    interface Area {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
    }
    const session: Area;
    const local: Area;
    const onChanged: Event<(changes: Record<string, { newValue?: unknown }>, area: string) => void>;
  }

  export namespace tabs {
    interface Tab {
      id?: number;
      windowId: number;
      active: boolean;
      title?: string;
      url?: string;
      pendingUrl?: string;
      status?: 'unloaded' | 'loading' | 'complete';
    }
    function get(tabId: number): Promise<Tab>;
    function getCurrent(): Promise<Tab | undefined>;
    function query(query: { active?: boolean; lastFocusedWindow?: boolean; windowType?: 'normal' }): Promise<Tab[]>;
    function create(options: { url: string; active: boolean }): Promise<Tab>;
    function update(tabId: number, options: { url?: string; active?: boolean }): Promise<Tab | undefined>;
    function goBack(tabId: number): Promise<void>;
    function reload(tabId: number): Promise<void>;
    function remove(tabId: number): Promise<void>;
    const onActivated: Event<() => void>;
    const onCreated: Event<() => void>;
    const onRemoved: Event<() => void>;
    const onUpdated: Event<() => void>;
  }

  export namespace windows {
    const onFocusChanged: Event<() => void>;
    function update(windowId: number, options: { focused: boolean }): Promise<unknown>;
  }

  export namespace scripting {
    function executeScript<Args extends unknown[], Result>(injection: {
      target: { tabId: number };
      injectImmediately?: boolean;
      func: (...args: Args) => Result;
      args?: Args;
    }): Promise<{ result?: Awaited<Result> | null }[]>;
  }

  namespace _debugger {
    interface Debuggee {
      tabId?: number;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
    const onDetach: Event<(source: Debuggee, reason: string) => void>;
    const onEvent: Event<(source: Debuggee, method: string, params?: object) => void>;
  }
  export { _debugger as debugger };
}
