import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IsolatedProvider } from '../shared/isolated.ts';
import type { Project } from '../shared/types.ts';
import { Frame } from './CommandDialogs.tsx';
import { askDialog } from './dialogQueue.ts';
import { Icon } from './Icon.tsx';
import { errorText } from './store.ts';

export function IsolatedSettings({ profiles, projects }: { profiles: IsolatedProvider[]; projects: Project[] }) {
  const [editor, setEditor] = useState<IsolatedProvider | 'new' | null>(null);
  return (
    <section className="mcp" aria-label="Isolated providers">
      <div className="mcp-toolbar">
        <div>
          <strong>Isolated providers</strong>
          <p className="faint">One model and one approved project per entry. Saved on this desktop only.</p>
        </div>
        <button type="button" className="primary" disabled={!projects.length} onClick={() => setEditor('new')}>
          <Icon name="plus" /> Add provider
        </button>
      </div>
      <p className="faint">Folder missing? Add it to Arkride from the project list, then choose it here.</p>
      {!!profiles.length && (
        <ul className="mcp-list">
          {profiles.map(profile => (
            <li key={profile.id}>
              <button type="button" className="mcp-edit" onClick={() => setEditor(profile)}>
                <span className="mcp-info">
                  <strong className="ellipsis">
                    {profile.name} · {profile.modelName}
                    {profile.alias && ` · /${profile.alias}`}
                  </strong>
                  <span className="faint">{projects.find(project => project.id === profile.projectId)?.path ?? 'Project unavailable. Edit to choose another folder.'}</span>
                </span>
                Edit
              </button>
            </li>
          ))}
        </ul>
      )}
      <p>Choose a provider under Orchestrator or Workers in the approved project. Saving does not contact the provider. Runs may incur charges.</p>
      <p className="faint">Tasks start with text only. Built-in file tools are restricted to the approved folder. Enabled MCP servers can reach beyond it.</p>
      {editor && <Editor profile={editor === 'new' ? undefined : editor} projects={projects} close={() => setEditor(null)} />}
    </section>
  );
}

function Editor({ profile, projects, close }: { profile?: IsolatedProvider; projects: Project[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [projectId, setProjectId] = useState(profile?.projectId ?? '');
  const project = projects.find(entry => entry.id === projectId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const submit = async (form: HTMLFormElement, remove = false) => {
    if (busy) return;
    setBusy(true);
    try {
      if (remove && profile) {
        if (
          (await askDialog({
            message: `Disconnect “${profile.name}” from Arkride? This does not revoke the API key or delete local encrypted credentials or MCP files.`,
            buttons: ['Cancel', 'Disconnect'],
            primary: 0,
          })) !== 1
        ) {
          setBusy(false);
          return;
        }
        await window.arkride.call('removeIsolated', profile.id);
      } else {
        if (!form.reportValidity()) {
          setBusy(false);
          return;
        }
        const data = new FormData(form);
        const value = (key: string) => String(data.get(key)).trim();
        await window.arkride.call('saveIsolated', {
          id: profile?.id,
          name: value('name'),
          model: value('model'),
          modelName: value('modelName'),
          baseUrl: value('baseUrl'),
          projectId: value('projectId'),
          workerAccess: value('workerAccess') === 'read-write' ? 'read-write' : 'read-only',
          alias: value('alias') || undefined,
          apiKey: value('apiKey'),
        });
      }
      dialog.current!.close();
    } catch (error) {
      setProblem(errorText(error));
      setBusy(false);
    }
  };
  return createPortal(
    <Frame
      dialog={dialog}
      title={profile ? 'Edit isolated provider' : 'Add isolated provider'}
      className="mcp-editor"
      mayClose={() => !busy}
      onClose={close}
      onSubmit={form => void submit(form)}
      footer={
        <>
          {problem && (
            <p className="error-text" role="alert">
              {problem}
            </p>
          )}
          {profile && (
            <button type="button" className="link mcp-remove" disabled={busy} onClick={event => void submit(event.currentTarget.form!, true)}>
              Disconnect
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => dialog.current!.close()}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {profile ? 'Save changes' : 'Add provider'}
          </button>
        </>
      }
    >
      <div className="settings-panel">
        <label>
          Provider name
          <input type="text" required name="name" defaultValue={profile?.name} />
        </label>
        <label>
          OpenAI-compatible base URL
          <input type="url" required name="baseUrl" spellCheck={false} autoComplete="off" defaultValue={profile?.baseUrl} />
          <span className="faint">Use HTTPS or local loopback HTTP. Enter the API root without credentials, a query, a fragment or /chat/completions.</span>
        </label>
        <label>
          Model ID
          <input type="text" required name="model" spellCheck={false} defaultValue={profile?.model} />
        </label>
        <label>
          Model display name
          <input type="text" required name="modelName" defaultValue={profile?.modelName} />
        </label>
        <label>
          Allowed project
          <select required name="projectId" value={project?.id ?? ''} onChange={event => setProjectId(event.target.value)}>
            <option value="">Choose a project</option>
            {projects.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.name} · {entry.path}
              </option>
            ))}
          </select>
        </label>
        {project && <code style={{ overflowWrap: 'anywhere' }}>{project.path}</code>}
        <p className="faint">
          {project
            ? 'Changing the allowed project revokes access to the previous folder. Changing the project or API address archives the previous MCP list and starts with no servers.'
            : 'Add missing folders from Arkride’s project list.'}
        </p>
        <label>
          Worker access
          <select name="workerAccess" defaultValue={profile?.workerAccess ?? 'read-only'}>
            <option value="read-only">Read-only</option>
            <option value="read-write">Read-write (review each file)</option>
          </select>
        </label>
        <p className="faint">
          Only when an omp orchestrator sends work to this provider. These workers cannot use MCP. Ask before any change keeps them read-only. This setting does not affect /isolated, isolated
          orchestrators or their workers.
        </p>
        <label>
          Slash alias (optional, without /)
          <input type="text" name="alias" spellCheck={false} defaultValue={profile?.alias} />
        </label>
        <label>
          API key
          <input type="password" required={!profile} name="apiKey" autoComplete="new-password" />
          {profile && <span className="faint">Leave blank to keep the saved key. A new address requires a new key.</span>}
        </label>
      </div>
    </Frame>,
    document.body,
  );
}
