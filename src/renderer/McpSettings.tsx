import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { McpList, McpServer, McpTransport } from '../shared/types.ts';
import { Frame } from './CommandDialogs.tsx';
import { askDialog } from './dialogQueue.ts';
import { Icon } from './Icon.tsx';
import { serverInput } from './mcpForm.ts';
import { errorText, useStore } from './store.ts';

const scopeLabels = (providerId?: string) => ({ user: providerId ? 'Isolated provider' : 'All projects', project: 'This project' });
const TRANSPORT = { stdio: 'stdio', http: 'HTTP', sse: 'SSE' };

function Credentials({ local, keys }: { local: boolean; keys: string[] }) {
  const title = local ? 'Environment variables' : 'HTTP headers';
  return (
    <div className="mcp-credentials">
      {keys.length > 0 && (
        <fieldset>
          <legend>Keep saved {title.toLowerCase()}</legend>
          {keys.map(key => (
            <label key={key} className="check">
              <input type="checkbox" name={local ? 'keepEnv' : 'keepHeaders'} value={key} defaultChecked />
              <code>{key}</code>
            </label>
          ))}
        </fieldset>
      )}
      <label>
        <span>
          {keys.length ? 'Add or replace' : title} <span className="faint">· KEY=VALUE per line</span>
        </span>
        <textarea name={local ? 'env' : 'headers'} rows={2} spellCheck={false} autoComplete="off" placeholder={local ? 'API_KEY=…' : 'Authorization=Bearer …'} />
      </label>
    </div>
  );
}

interface EditorProps {
  providerId?: string;
  server?: McpServer;
  servers: McpServer[];
  projectId: string | null;
  onSaved: (list: McpList) => void;
  onClose: () => void;
}

function ServerEditor({ server, servers, projectId, providerId, onSaved, onClose }: EditorProps) {
  const labels = scopeLabels(providerId);
  const dialog = useRef<HTMLDialogElement>(null);
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? 'stdio');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const local = transport === 'stdio';
  const changesKind = server && local !== (server.transport === 'stdio');

  const submit = async (form: HTMLFormElement, remove = false) => {
    if (busy) return;
    try {
      if (remove && server) {
        const choice = await askDialog({ message: `Remove “${server.name}” from ${labels[server.scope]}?`, buttons: ['Cancel', 'Remove'], primary: 1 });
        if (choice !== 1) return;
        setBusy(true);
        onSaved(await window.arkride.call('mcpRemove', projectId, server.scope, server.name, providerId));
      } else {
        const input = serverInput(new FormData(form), transport, server);
        if (!server && servers.some(other => other.name === input.name && other.scope === input.scope)) throw new Error(`“${input.name}” already exists in ${labels[input.scope]}. Edit it instead.`);
        setBusy(true);
        onSaved(await window.arkride.call('mcpSave', projectId, input, providerId));
      }
      dialog.current!.close();
    } catch (error) {
      setProblem(errorText(error));
      setBusy(false);
    }
  };

  // A separate form: Enter saves only this server, never the surrounding settings.
  return createPortal(
    <Frame
      dialog={dialog}
      title={server ? 'Edit MCP server' : 'Add MCP server'}
      className="mcp-editor"
      mayClose={() => !busy}
      onClose={onClose}
      onSubmit={form => void submit(form)}
      footer={
        <>
          {problem && (
            <p role="alert" className="error-text">
              {problem}
            </p>
          )}
          {server && (
            <button type="button" className="link mcp-remove" disabled={busy} onClick={event => void submit(event.currentTarget.form!, true)}>
              Remove
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => dialog.current!.close()}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {server ? 'Save changes' : 'Add server'}
          </button>
        </>
      }
    >
      <div className="settings-panel">
        {server ? (
          <div className="row">
            <strong className="ellipsis" title={server.name}>
              {server.name}
            </strong>
            <span className="faint">{labels[server.scope]}</span>
          </div>
        ) : (
          <div className="mcp-kind">
            <label>
              Server name
              <input name="name" type="text" maxLength={providerId ? 64 : 100} placeholder="e.g. docs" />
              {providerId && <span className="faint">Start with A–Z or a–z. Use letters, digits and underscores only.</span>}
            </label>
            <label>
              Scope
              <select name="scope">
                <option value="user">{labels.user}</option>
                {projectId && <option value="project">This project</option>}
              </select>
            </label>
          </div>
        )}
        {providerId && server?.enabled && <p className="warn-text">Changing this server’s configuration turns it off. Review it before enabling it again.</p>}
        <div className="segmented" role="group" aria-label="Transport">
          {(['stdio', 'http', 'sse'] as const).map(type => (
            <button key={type} type="button" aria-pressed={type === transport} onClick={() => setTransport(type)}>
              {type === 'stdio' ? 'Local · stdio' : TRANSPORT[type]}
            </button>
          ))}
        </div>
        {changesKind && <p className="warn-text">Saving replaces the {local ? 'URL and headers' : 'command, arguments, working directory and environment variables'}.</p>}
        <div className="settings-panel" hidden={!local}>
          <label>
            Command
            <input name="command" type="text" defaultValue={server?.command} spellCheck={false} placeholder="npx" />
          </label>
          <label>
            <span>
              Arguments <span className="faint">· one per line</span>
            </span>
            <textarea name="args" rows={3} spellCheck={false} defaultValue={server?.args?.join('\n')} placeholder={'-y\n@playwright/mcp@latest'} />
          </label>
          <label>
            Working directory
            <input name="cwd" type="text" defaultValue={server?.cwd} spellCheck={false} placeholder="Optional" />
          </label>
          <Credentials local keys={server?.envKeys ?? []} />
        </div>
        <div className="settings-panel" hidden={local}>
          <label>
            Server URL
            <input name="url" type="text" defaultValue={server?.url} spellCheck={false} placeholder="https://example.com/mcp" />
          </label>
          <Credentials local={false} keys={server?.headerKeys ?? []} />
        </div>
      </div>
    </Frame>,
    document.body,
  );
}

/** MCP writes go straight to omp's files, independently of the settings form. */
export function McpSettings() {
  const projectId = useStore(state => state.projectId);
  const profiles = useStore(state => state.app!.isolatedProviders);
  const [selected, setSelected] = useState<string>();
  const profile = profiles?.find(entry => entry.id === selected);
  const providerId = profile?.id;
  return (
    <>
      {!!profiles?.length && (
        <label>
          MCP profile
          <select value={providerId ?? ''} onChange={event => setSelected(event.target.value)}>
            <option value="">omp</option>
            {profiles.map(profile => (
              <option key={profile.id} value={profile.id}>
                {profile.name} (isolated) · {profile.modelName}
              </option>
            ))}
          </select>
        </label>
      )}
      <ServerList key={profile ? `${profile.id}:${profile.projectId}:${profile.baseUrl}` : 'omp'} projectId={providerId ? null : projectId} providerId={providerId} />
    </>
  );
}

function ServerList({ projectId, providerId }: { projectId: string | null; providerId?: string }) {
  const labels = scopeLabels(providerId);
  const [list, setList] = useState<McpList | null>(null);
  const [editor, setEditor] = useState<McpServer | 'new' | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (request: Promise<McpList>) => {
    setProblem('');
    setBusy(true);
    try {
      setList(await request);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(window.arkride.call('mcpList', projectId, providerId)), [projectId, providerId]);

  const servers = list?.servers ?? [];
  const groups = Map.groupBy(servers, server => server.scope);
  return (
    <section className="mcp" aria-label="MCP servers">
      {providerId && (
        <p className="faint">Only servers you enable here are available on this provider’s next run. Enable only trusted servers: they may access files or services outside the project.</p>
      )}
      {problem && (
        <div className="row" role="alert">
          <p className="error-text spacer">{problem}</p>
          <button type="button" disabled={busy} onClick={() => void run(window.arkride.call('mcpList', projectId, providerId))}>
            Reload
          </button>
        </div>
      )}
      {!list && !problem && <p role="status">Loading servers…</p>}
      {list && (
        <>
          <div className="mcp-toolbar">
            <div>
              <strong>{servers.length ? `${servers.filter(server => server.enabled).length} of ${servers.length} enabled` : 'No MCP servers yet'}</strong>
              <p className="faint">{providerId ? 'New servers start disabled.' : servers.length ? 'Changes are saved immediately.' : 'Add a local command or a remote URL to give omp more tools.'}</p>
            </div>
            <button type="button" className="primary" disabled={busy} onClick={() => setEditor('new')}>
              <Icon name="plus" /> Add server
            </button>
          </div>
          {list.effect && !problem && (
            <p className="faint" role="status">
              {list.effect}
            </p>
          )}
          {Array.from(groups, ([scope, entries]) => (
            <div key={scope}>
              <h3 className="row">
                <Icon name={scope === 'user' ? 'globe' : 'folder'} /> {labels[scope]}
              </h3>
              <ul className="mcp-list" aria-label={labels[scope]}>
                {entries.map(server => {
                  const target = server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url;
                  return (
                    <li key={server.name} data-enabled={server.enabled}>
                      <button type="button" className="mcp-edit" aria-label={`Edit ${server.name} (${labels[scope]})`} disabled={busy} onClick={() => setEditor(server)}>
                        <span className="mcp-icon">
                          <Icon name={server.transport === 'stdio' ? 'terminal' : 'globe'} />
                        </span>
                        <span className="mcp-info">
                          <span className="row">
                            <strong className="ellipsis" title={server.name}>
                              {server.name}
                            </strong>
                            <span className="settings-tag">{TRANSPORT[server.transport]}</span>
                          </span>
                          <code className="ellipsis" title={target}>
                            {target}
                          </code>
                        </span>
                        <Icon name="edit" />
                      </button>
                      <input
                        type="checkbox"
                        role="switch"
                        className="settings-switch"
                        aria-label={`Enable ${server.name} (${labels[scope]})`}
                        title={server.enabled ? 'Enabled' : 'Disabled'}
                        checked={server.enabled}
                        disabled={busy}
                        onChange={event => void run(window.arkride.call('mcpSetEnabled', projectId, scope, server.name, event.target.checked, providerId))}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {editor && (
            <ServerEditor
              providerId={providerId}
              server={editor === 'new' ? undefined : editor}
              servers={servers}
              projectId={projectId}
              onSaved={result => {
                setProblem('');
                setList(result);
              }}
              onClose={() => setEditor(null)}
            />
          )}
        </>
      )}
    </section>
  );
}
