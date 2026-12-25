import type { Root } from 'react-dom/client';
import { App } from './App.tsx';
import { DialogHost } from './Dialogs.tsx';
import { call, start } from './store.ts';
import './styles.css';

export function mount(root: Root) {
  // Markdown handles local paths. Web links open in the user's browser, never in this window.
  document.addEventListener('click', event => {
    if (event.defaultPrevented) return;
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (!link) return;
    event.preventDefault();
    void call('openLink', link.href);
  });

  // Beside the app, not in it: a question can come while it shows nothing yet, or onboarding.
  root.render(
    <>
      <App />
      <DialogHost />
    </>,
  );
  void start();
}
