import type { PreviewStatus } from './workspaceTools.ts';

export const previewCommand = 'npm run dev -- --host {host} --port {port}';

interface PreviewHost {
  cwd(id: string): string;
  confirm(message: string, detail: string): Promise<boolean>;
  start(id: string, command: string): Promise<PreviewStatus>;
}

/** Only the desktop decides what to execute. The requester can disappear while the native dialog is open. */
export function remotePreview(host: PreviewHost) {
  let asking = false;
  return async (args: unknown[], profile?: () => string | undefined) => {
    const id = args[0];
    const source = profile?.();
    if (!source) throw new Error('Preview access is no longer available.');
    if (typeof id !== 'string' || !id || args.length !== 1) throw new Error('Choose a session. Remote preview commands cannot be customized.');
    if (asking) throw new Error('Another preview request is awaiting desktop approval.');
    const cwd = host.cwd(id);
    asking = true;
    try {
      const approved = await host.confirm(
        `Allow ${source} to start a preview?`,
        [
          'This runs a project script with your desktop permissions. Only allow trusted projects.',
          `${cwd}\n${previewCommand}`,
          'Arkride substitutes 127.0.0.1 and an assigned port. ' +
            (source === 'Orbit' ? 'Orbit will share static resources from this port with paired devices while the preview runs.' : 'The browser profile can view preview output.'),
        ].join('\n\n'),
      );
      if (!approved) throw new Error('Preview declined on the desktop.');
      if (source !== profile?.() || cwd !== host.cwd(id)) throw new Error('Preview access or session changed. Request a new preview.');
      return await host.start(id, previewCommand);
    } finally {
      asking = false;
    }
  };
}
