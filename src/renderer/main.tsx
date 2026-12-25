import { createRoot } from 'react-dom/client';
import { mount } from './mount.tsx';
import { connectDesktopTabs } from './BrowserTabs.tsx';

import { startWeb } from './Web.tsx';
import { WEB } from './platform.ts';

const root = createRoot(document.getElementById('root')!);
if (WEB) void startWeb(root);
else {
  connectDesktopTabs();
  mount(root);
}
