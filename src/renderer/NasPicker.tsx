import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import { nas } from './nas.ts';
import { addProject, errorText } from './store.ts';

type Listing = { path: string; available: number; writable: boolean; entries: { name: string; folder: boolean }[] };
type Preview = { name: string; url?: string; text?: string; pdf?: boolean };
function useFolders(key: string) {
  const [items, set] = useState<string[]>(() => JSON.parse(localStorage.getItem(key) ?? '[]'));
  const save = (next: string[]) => {
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  return [items, save] as const;
}

export function NasPicker({ close, opened }: { close: () => void; opened?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState('');
  const [listing, setListing] = useState<Listing>();
  const [recent, saveRecent] = useFolders('arkride-recent-folders');
  const [pins, savePins] = useFolders('arkride-pinned-folders');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [mode, setMode] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [copied, setCopied] = useState('');
  const files = useRef<HTMLInputElement>(null),
    folders = useRef<HTMLInputElement>(null);
  const child = (name: string) => (path ? path + '/' + name : name);
  const full = (name: string) => listing!.path + '/' + name;
  async function run(label: string, task: () => Promise<void>) {
    setBusy(label);
    setError('');
    setCopied('');
    try {
      await task();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy('');
    }
  }
  async function browse(next: string) {
    const data: Listing = await (await nas('list', next)).json();
    setListing(data);
    setPath(next);
    setPreview(undefined);
    setMode('');
  }
  const visit = (next: string) => void run('Loading…', () => browse(next));
  useEffect(() => {
    dialog.current!.showModal();
    folders.current!.setAttribute('webkitdirectory', '');
    visit('');
  }, []);
  useEffect(
    () => () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  function upload(input: HTMLInputElement) {
    const selection = Array.from(input.files ?? []);
    input.value = '';
    void run('Uploading…', async () => {
      try {
        for (const [i, file] of selection.entries()) {
          setBusy(`Uploading ${i + 1} of ${selection.length} · ${file.name}`);
          await nas('upload', child(file.webkitRelativePath || file.name), {}, file);
        }
      } finally {
        await browse(path);
      }
    });
  }
  function read(name: string, download = false) {
    void run(download ? 'Downloading…' : 'Loading…', async () => {
      const response = await nas(download ? 'file' : 'preview', child(name));
      if (download) {
        const link = document.createElement('a');
        link.download = name;
        link.href = URL.createObjectURL(await response.blob());
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        return;
      }
      const ext = name.split('.').pop()!.toLowerCase();
      const pdf = ext === 'pdf';
      if (pdf || ['png', 'jpeg', 'jpg', 'webp', 'gif', 'avif', 'bmp'].includes(ext)) {
        const blob = await response.blob();
        setPreview({ name, pdf, url: URL.createObjectURL(blob.slice(0, blob.size, pdf ? 'application/pdf' : `image/${ext === 'jpg' ? 'jpeg' : ext}`)) });
      } else {
        const text = await response.text();
        if (text.includes('\0')) throw new Error('No preview for this format. Download the file instead.');
        setPreview({ name, text });
      }
    });
  }
  function copy(value: string) {
    void run('Copying…', async () => {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    });
  }
  const parts = path ? path.split('/') : [];
  const pinned = pins.includes(path);
  return (
    <dialog ref={dialog} onClose={close} className="app-dialog nas-picker" aria-label="Open project">
      <header>
        <strong>Open project</strong>
        <span className="faint">My Unraid</span>
      </header>
      <input hidden type="file" multiple ref={files} onChange={e => upload(e.currentTarget)} />
      <input hidden type="file" multiple ref={folders} onChange={e => upload(e.currentTarget)} />
      <fieldset disabled={!!busy}>
        <nav aria-label="Project path">
          <button onClick={() => visit('')}>Projects</button>
          {parts.map((part, i) => (
            <button key={i} onClick={() => visit(parts.slice(0, i + 1).join('/'))}>
              <Icon name="chevron" />
              {part}
            </button>
          ))}
          <button onClick={() => visit(path)}>Refresh</button>
        </nav>
        <div className="nas-content">
          <aside>
            {(
              [
                ['Pinned', pins],
                ['Recent', recent],
              ] as const
            ).map(([title, items]) => (
              <section key={title}>
                <strong>{title}</strong>
                {!items.length && <span className="faint">None yet</span>}
                {items.map(item => (
                  <div key={item}>
                    <button title={item} onClick={() => visit(item)}>
                      <span className="ellipsis">{item}</span>
                    </button>
                    {title === 'Pinned' && (
                      <button title="Unpin" onClick={() => savePins(pins.filter(p => p !== item))}>
                        <Icon name="pin" />
                      </button>
                    )}
                  </div>
                ))}
              </section>
            ))}
          </aside>
          <section className="nas-entries" key={path}>
            {preview ? (
              <>
                <div>
                  <button onClick={() => setPreview(undefined)}>Back</button>
                  <strong className="ellipsis">{preview.name}</strong>
                  <button onClick={() => read(preview.name, true)}>Download</button>
                </div>
                {preview.pdf ? <iframe title={preview.name} src={preview.url} /> : preview.url ? <img alt={preview.name} src={preview.url} /> : <pre>{preview.text}</pre>}
              </>
            ) : (
              <>
                {listing?.entries.map(({ name, folder }) => (
                  <div key={name}>
                    <button title={name} onClick={() => (folder ? visit(child(name)) : read(name))}>
                      <Icon name={folder ? 'folder' : 'file'} />
                      <span className="ellipsis">{name}</span>
                    </button>
                    <button onClick={() => copy(full(name))}>{copied === full(name) ? 'Copied' : 'Copy path'}</button>
                    {!folder && <button onClick={() => read(name, true)}>Download</button>}
                  </div>
                ))}
                {listing && !listing.entries.length && <p className="faint">This folder is empty.</p>}
              </>
            )}
          </section>
        </div>
        {listing && (
          <>
            <div className="nas-location">
              <code>{listing.path}</code>
              <button onClick={() => copy(listing.path)}>{copied === listing.path ? 'Copied' : 'Copy path'}</button>
              {path && (
                <button aria-pressed={pinned} onClick={() => savePins(pinned ? pins.filter(p => p !== path) : [path, ...pins])}>
                  <Icon name="pin" />
                  {pinned ? 'Unpin' : 'Pin'}
                </button>
              )}
              <span className="faint">{(listing.available / 2 ** 30).toFixed(2)} GiB free</span>
            </div>
            {!listing.writable ? (
              <span className="error-text">Read-only folder. Check share permissions and container UID/GID.</span>
            ) : mode ? (
              <form
                onSubmit={event => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  const next = child(String(data.get('name')));
                  void run(mode === 'clone' ? 'Cloning…' : 'Creating…', async () => {
                    await nas(mode, next, mode === 'clone' ? { 'X-Repository': encodeURIComponent(String(data.get('url'))) } : {});
                    await browse(next);
                  });
                }}
              >
                {mode === 'clone' && <input required type="url" name="url" aria-label="Repository URL" placeholder="https://host/repository.git" />}
                <input required name="name" aria-label="Folder name" placeholder="New folder name" pattern="[^/]+" />
                <button type="button" onClick={() => setMode('')}>
                  Cancel
                </button>
                <button className="primary">{mode === 'clone' ? 'Clone' : 'Create'}</button>
              </form>
            ) : (
              <div className="nas-tools">
                <button onClick={() => setMode('mkdir')}>New folder</button>
                <button onClick={() => setMode('clone')}>Clone repository</button>
                <button onClick={() => files.current!.click()}>Upload files</button>
                <button onClick={() => folders.current!.click()}>Upload folder</button>
              </div>
            )}
          </>
        )}
        {error && (
          <span className="error-text" role="alert">
            {error}
          </span>
        )}
        {busy && <span role="status">{busy}</span>}
      </fieldset>
      <footer>
        <button onClick={close}>Cancel</button>
        <button
          className="primary"
          disabled={!!busy || !listing || !!mode}
          onClick={() =>
            void run('Opening…', async () => {
              if (await addProject(listing!.path)) {
                if (path) saveRecent([path, ...recent.filter(item => item !== path)].slice(0, 10));
                close();
                opened?.();
              }
            })
          }
        >
          Open
        </button>
      </footer>
    </dialog>
  );
}
