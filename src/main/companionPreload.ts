import { contextBridge, ipcRenderer } from 'electron';
import type { CompanionBridge, CompanionState } from '../shared/companion.ts';

const bridge: CompanionBridge = {
  onState: listener => void ipcRenderer.on('companion:state', (_event, state: CompanionState) => listener(state)),
  ready: () => ipcRenderer.send('companion:ready'),
  open: sessionId => ipcRenderer.send('companion:open', sessionId),
  menu: () => ipcRenderer.send('companion:menu'),
  move: (dx, dy) => ipcRenderer.send('companion:move', dx, dy),
  hover: over => ipcRenderer.send('companion:hover', over),
};

contextBridge.exposeInMainWorld('companion', bridge);
