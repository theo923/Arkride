import { checkRequestSize } from './bridge.ts';
/** Runtime ports have a smaller message limit than a prompt with several attachments. */
export function channel(port: chrome.runtime.Port, receive: (message: string) => void) {
  let partial = '';
  let closed = false;
  port.onDisconnect.addListener(() => {
    closed = true;
  });
  port.onMessage.addListener(chunk => {
    if (chunk.startsWith('+')) {
      partial += chunk.slice(1);
      return;
    }
    const text = partial + chunk.slice(1);
    partial = '';
    receive(text);
  });
  return (message: object) => {
    if (closed) return;
    const text = JSON.stringify(message);
    if ('method' in message) checkRequestSize(text);
    const size = 8 * 1024 * 1024;
    let start = 0;
    while (text.length - start > size) {
      port.postMessage('+' + text.slice(start, start + size));
      start += size;
    }
    port.postMessage('.' + text.slice(start));
  };
}
