import { Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { takesAttachments, UNAVAILABLE } from '../shared/commands.ts';
import { suggestionsPrompt } from '../shared/suggestions.ts';
import type { CommandInfo, ImageAttachment, QueuedMessage } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { Menu } from './Menu.tsx';
import { commandIcon } from './commandIcons.ts';
import { attachShortcut, composerShortcut, queueShortcut } from './composerShortcuts.ts';
import { MAC } from './platform.ts';
import { outgoing, readText } from './attachments.ts';
import { isolatedRoute } from './isolatedRouting.ts';
import { desktopTabs, TabButton, TabChips, TabRows, useAttachedTabs } from './BrowserTabs.tsx';
import { beginSend, type Draft, type DraftFile, editDraft, endSend, readDraft, subscribeDrafts } from './drafts.ts';
import { step } from './recall.ts';
import { openSettings } from './Settings.tsx';
import { errorText, recallFor, recordSent, set, useStore } from './store.ts';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function readBase64(file: File) {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).slice((reader.result as string).indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
  return promise;
}

interface Completion {
  name: string;
  aliases?: string[];
  description?: string;
  hint?: string;
  icon?: string;
  skill?: boolean;
}

/** The commands, or one command's subcommands, that complete `text`. */
function completionsFor(text: string, commands: CommandInfo[]) {
  const match = /^\/(\S*)(?: (\S*))?$/.exec(text);
  if (!match) return null;
  const [, word, sub] = match as unknown as [string, string, string | undefined];
  const options: Completion[] | undefined =
    sub === undefined
      ? commands.map(command => ({
          name: command.name,
          aliases: command.aliases,
          description: command.description,
          hint: command.input?.hint,
          icon: commandIcon(command),
          skill: command.source === 'skill',
        }))
      : commands.find(command => command.name === word || command.aliases?.includes(word))?.subcommands;
  if (!options) return null;
  const partial = sub ?? word;
  const query = partial.toLowerCase();
  // Exact, then prefix, then inside the name; 3 is no match.
  const rank = ({ name, aliases = [] }: Completion) =>
    Math.min(
      ...[name, ...aliases].map(candidate => {
        const lower = candidate.toLowerCase();
        return lower === query ? 0 : lower.startsWith(query) ? 1 : lower.includes(query) ? 2 : 3;
      }),
    );
  const rows = options
    .map(option => ({ option, rank: rank(option) }))
    .filter(row => row.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map(row => row.option);
  // Skills are listed together, under their own heading; the group with the better match comes first.
  const skills = rows.filter(row => row.skill);
  const others = rows.filter(row => !row.skill);
  return { partial, prefix: sub === undefined ? '/' : `/${word} `, rows: rows[0]?.skill ? [...skills, ...others] : [...others, ...skills] };
}

interface ComposerProps {
  placeholder: string;
  sendLabel: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Whose unsent draft this shows; it outlives the composer. */
  draftKey: string;
  /** Resolves once the message is accepted; the draft comes back if it is not. */
  onSend: (text: string, images: ImageAttachment[], queue: boolean) => Promise<unknown>;
  onStop?: () => void;
  /** The agent is in a run, so a message can be queued for after it. */
  active?: boolean;
  /** Messages the agent has not taken yet. */
  queued?: QueuedMessage[];
  onUnqueue?: (message: QueuedMessage) => Promise<{ removed: boolean; images: ImageAttachment[] }>;
  /** Offered when the draft starts with a slash. */
  commands?: CommandInfo[];
  /** An Open WebUI worker's: it takes pictures and the text of files, and has no commands, search or connectors. */
  webui?: boolean;
  /** Send only what was typed, leaving attachments and search behind for a regular turn. */
  textOnly?: boolean;
  /** The agent has `browser_tab`, so tabs can be attached where there is a browser. Workers do not. */
  usesTabs?: boolean;
  /** Next-step ideas offered above the box; choosing one fills it and sends nothing. */
  suggestions?: string[];
  /** Lists the ideas under the box instead, with a heading. */
  suggestionsBelow?: boolean;
  /** Shown right under the box. */
  note?: ReactNode;
  children?: ReactNode;
}

export function Composer(props: ComposerProps) {
  const { placeholder, sendLabel, autoFocus, disabled, onSend, onStop, active, queued, onUnqueue, commands, webui, textOnly, usesTabs, draftKey, suggestions, suggestionsBelow, note, children } =
    props;
  const draft = useSyncExternalStore(subscribeDrafts, () => readDraft(draftKey));
  const { text, images, files, tabs, search } = draft;
  /** The row the arrows chose; null while the user has not moved. */
  const [highlight, setHighlight] = useState<number | null>(null);
  const [closed, setClosed] = useState(false);
  // Until focused, a restored draft must not open the command menu.
  const [blurred, setBlurred] = useState(true);
  const projectId = useStore(state => state.projectId)!;
  const profiles = useStore(state => state.app!.isolatedProviders);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId().replace(/[^\w-]/g, '');
  const { pathFor, screenshot } = window.arkride;
  const browser = usesTabs ? (window.arkride.browser ?? desktopTabs) : undefined;
  const attached = useAttachedTabs(browser, tabs);
  const anyFile = webui || !!pathFor;
  const skills = commands?.filter(command => command.source === 'skill') ?? [];

  // A composer can mount with its draft already in it; typing goes on at the end.
  useLayoutEffect(() => {
    const box = area.current!;
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);

  const completions = commands ? completionsFor(text, commands) : null;
  const rows = completions?.rows ?? [];
  const open = rows.length > 0 && !closed && !blurred && !disabled;
  const index = Math.min(highlight ?? 0, rows.length - 1);
  useEffect(() => {
    menu.current?.togglePopover(open);
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, open, index, text]);

  const edit = (value: string) => {
    editDraft(draftKey, () => ({ text: value, walk: null }));
    setHighlight(null);
    setClosed(false);
  };
  const complete = (name: string) => edit(`${completions!.prefix}${name} `);

  /** Pictures are attached as such, anything else by its path where it has one, or for Open WebUI by its text. */
  const attach = (chosen: File[]) => {
    if (textOnly) return;
    const fitting: File[] = [];
    const paths: DraftFile[] = [];
    const texts: File[] = [];
    /** A picture too big, or something else at all, with no path to give instead. */
    let oversize = false;
    let other = false;
    for (const file of chosen) {
      const picture = IMAGE_TYPES.includes(file.type);
      if (picture && file.size <= MAX_IMAGE_BYTES) {
        fitting.push(file);
        continue;
      }
      const path = webui ? '' : pathFor?.(file);
      if (path) paths.push({ name: file.name, path });
      else if (picture) oversize = true;
      else if (webui) texts.push(file);
      else other = true;
    }
    // Beside pictures, anything else is left out silently.
    if (oversize || (other && !fitting.length && !paths.length)) set({ error: 'Attach PNG, JPEG, WebP or GIF images up to 20 MB' });
    if (paths.length) editDraft(draftKey, draft => ({ files: [...draft.files, ...paths.filter(file => !draft.files.some(other => other.path === file.path))], walk: null }));
    for (const file of texts) {
      const entry: DraftFile = { name: file.name };
      editDraft(draftKey, draft => ({ files: [...draft.files, entry], walk: null }));
      readText(file).then(
        text => editDraft(draftKey, draft => ({ files: draft.files.map(other => (other === entry ? { ...entry, text } : other)) })),
        (error: Error) => {
          editDraft(draftKey, draft => ({ files: draft.files.filter(other => other !== entry) }));
          set({ error: error.message });
        },
      );
    }
    if (!fitting.length) return;
    // Placed before reading, so they keep the order they were given.
    const added = fitting.map(file => ({ file, image: { mimeType: file.type, data: '' } }));
    editDraft(draftKey, draft => ({ images: [...draft.images, ...added.map(entry => entry.image)], walk: null }));
    for (const { file, image } of added) {
      readBase64(file).then(
        data => editDraft(draftKey, draft => ({ images: draft.images.map(other => (other === image ? { ...image, data } : other)) })),
        (error: Error) => {
          editDraft(draftKey, draft => ({ images: draft.images.filter(other => other !== image) }));
          set({ error: error.message });
        },
      );
    }
  };

  /** Puts the text in the box and the caret after it. */
  const fill = (value: string) => {
    flushSync(() => edit(value));
    area.current!.focus();
    area.current!.setSelectionRange(value.length, value.length);
  };

  const canSend = ({ text, images, files, tabs }: Draft) =>
    !disabled &&
    (textOnly
      ? !!text.trim()
      : (text.trim() !== '' || images.length > 0 || files.length > 0 || tabs.length > 0) && images.every(image => image.data) && files.every(file => file.path || file.text !== undefined));
  const ready = canSend(draft);
  const send = (queue: boolean) => {
    const current = readDraft(draftKey);
    if (!canSend(current)) return;
    set({ error: '' });
    // A command that would not take the attachments goes bare, and they wait for the next message.
    const direct = isolatedRoute(current.text.trim(), profiles, projectId);
    if (direct?.error) return set({ error: direct.error });
    if (direct && (webui || textOnly)) return set({ error: 'Use /isolated in the main message box with an omp orchestrator.' });
    const bare = !!direct || textOnly || (!webui && !takesAttachments(current.text.trim(), commands ?? []));
    const message = beginSend(draftKey, bare);
    const typed = message.text.trim();
    // The current tab is added to what is sent only, so a refused message does not pin it to the draft.
    onSend(direct?.text ?? (textOnly ? typed : outgoing({ ...message, tabs: bare ? [] : attached }, search)), message.images, queue && !!active).then(
      () => {
        endSend(draftKey);
        if (typed) recordSent(projectId, typed);
      },
      () => endSend(draftKey, message),
    );
  };
  /** Puts an earlier message, or past the newest the unsent draft, in the box. */
  const recall = (by: -1 | 1, box: HTMLTextAreaElement) => {
    // A picture still being read would be lost with the draft set aside.
    if (!images.every(image => image.data)) return;
    const { walk } = readDraft(draftKey);
    const next = step(walk, by, walk ? walk.list : recallFor(projectId), { text, images });
    if (!next) return;
    // Rendered now, so the caret can be placed in it.
    flushSync(() => {
      editDraft(draftKey, () => ({ ...next.value, walk: next.walk }));
      setHighlight(null);
      // The command menu would take the arrows.
      setClosed(true);
    });
    const caret = by < 0 ? 0 : box.value.length;
    box.setSelectionRange(caret, caret);
    box.scrollTop = by < 0 ? 0 : box.scrollHeight;
  };
  const takeBack = (message: QueuedMessage) =>
    onUnqueue!(message).then(
      taken => {
        if (!taken.removed) return;
        editDraft(draftKey, draft => ({
          text: draft.text ? `${draft.text}\n${message.text}` : message.text,
          images: [...draft.images, ...taken.images],
          walk: null,
        }));
      },
      () => {}, // `call` has shown the error.
    );

  const ideas = !!suggestions?.length && (
    <div className="suggestions" role="group" aria-label="Suggestions">
      {(suggestionsBelow || suggestions.length > 1) && (
        <div className="row suggestion-heading">
          <h2>Next ideas</h2>
          {suggestions.length > 1 && (
            <button
              type="button"
              className="link"
              disabled={disabled || !!draft.sending || !!text || !!images.length || !!files.length || !!tabs.length}
              onClick={() => {
                edit(suggestionsPrompt(suggestions));
                send(false);
              }}
            >
              Send all
            </button>
          )}
        </div>
      )}
      {suggestions.map((idea, position) => (
        // Another idea replaces the one chosen before; text the user wrote stays, with the idea under it.
        <button key={position} type="button" title={idea} disabled={disabled} onClick={() => fill(!text.trim() || suggestions.includes(text) ? idea : `${text}\n${idea}`)}>
          {suggestionsBelow && <Icon name="plus" />}
          <span className="ellipsis">{idea}</span>
        </button>
      ))}
    </div>
  );

  return (
    <>
      {!suggestionsBelow && ideas}
      <div
        className="composer"
        style={{ anchorName: `--${id}` }}
        onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          if (!disabled) attach([...event.dataTransfer.files]);
        }}
      >
        {!!queued?.length && (
          <ul className="queued" aria-label="Queued messages">
            {queued.map((message, position) => (
              <li key={position}>
                <span className="faint">{message.queue === 'steering' ? 'Steering' : 'Queued'}</span>
                <span className="ellipsis" title={message.text}>
                  {message.text}
                </span>
                <button className="icon-button" aria-label="Take back" title="Take back (Alt+Up for the last one)" onClick={() => void takeBack(message)}>
                  <Icon name="undo" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!textOnly && (images.length > 0 || files.length > 0 || attached.length > 0 || search) && (
          <div className="attachments">
            {images.map((image, position) => {
              const preview = image.data && { src: `data:${image.mimeType};base64,${image.data}`, alt: `Image ${position + 1}` };
              return (
                <div key={position} className="attachment">
                  {preview && (
                    <button type="button" className="attachment-preview" aria-label={`Preview image ${position + 1}`} onClick={() => set({ enlarged: preview })}>
                      <img src={preview.src} alt={preview.alt} />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={`Remove image ${position + 1}`}
                    title="Remove"
                    onClick={() => editDraft(draftKey, draft => ({ images: draft.images.filter((_, other) => other !== position), walk: null }))}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              );
            })}
            {files.map((file, position) => (
              <div key={position} className="chip" title={file.path ?? file.name}>
                <Icon name="file" />
                <span className="ellipsis">{file.name}</span>
                <button
                  className="icon-button"
                  aria-label={`Remove ${file.name}`}
                  title="Remove"
                  onClick={() => editDraft(draftKey, draft => ({ files: draft.files.filter((_, other) => other !== position), walk: null }))}
                >
                  <Icon name="close" />
                </button>
              </div>
            ))}
            {browser && <TabChips browser={browser} draftKey={draftKey} attached={attached} />}
            {search && (
              <div className="chip">
                <Icon name="globe" />
                <span className="ellipsis">Web search</span>
                <button className="icon-button" aria-label="Turn off web search" title="Turn off" onClick={() => editDraft(draftKey, () => ({ search: false }))}>
                  <Icon name="close" />
                </button>
              </div>
            )}
          </div>
        )}
        <textarea
          ref={area}
          value={text}
          rows={1}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-controls={commands ? `${id}-menu` : undefined}
          aria-expanded={commands ? open : undefined}
          aria-activedescendant={open ? `${id}-${index}` : undefined}
          onChange={event => edit(event.target.value)}
          onFocus={() => setBlurred(false)}
          onBlur={() => setBlurred(true)}
          onPaste={event => {
            const files = [...event.clipboardData.files];
            // Office apps put a picture of the copied text beside the text; the text wins.
            if (!files.length || event.clipboardData.getData('text/plain')) return;
            event.preventDefault();
            attach(files);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            const shortcut = composerShortcut(event, MAC);
            if (shortcut) {
              event.preventDefault();
              if (textOnly) return;
              if (shortcut === 'attach') picker.current!.click();
              else send(true);
              return;
            }
            if (event.altKey && event.key === 'ArrowUp' && queued?.length) {
              event.preventDefault();
              void takeBack(queued.at(-1)!);
              return;
            }
            if (open) {
              const { name } = rows[index]!;
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                setHighlight((index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setClosed(true);
                return;
              }
              const { partial } = completions!;
              // A command typed in full, by name or alias, runs; so does one Arkride only refuses, which is not listed.
              const typedOut = partial === '' || partial === name || !!rows[index]!.aliases?.includes(partial) || (completions!.prefix === '/' && Object.hasOwn(UNAVAILABLE, partial));
              const completes = !event.shiftKey && (event.key === 'Tab' || (event.key === 'Enter' && (highlight !== null || !typedOut)));
              if (completes) {
                event.preventDefault();
                complete(name);
                return;
              }
            }
            if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
              const box = event.currentTarget;
              const { value, selectionStart, selectionEnd } = box;
              const by = event.key === 'ArrowUp' ? -1 : 1;
              // The browser moves the caret after this handler: only a key it had no use for recalls.
              setTimeout(() => {
                if (box.value === value && box.selectionStart === selectionStart && box.selectionEnd === selectionEnd) recall(by, box);
              });
              return;
            }
            if (event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            send(false);
          }}
        />
        {commands && (
          <div
            className="popover commands"
            id={`${id}-menu`}
            ref={menu}
            popover="manual"
            role="listbox"
            aria-label="Commands"
            style={{ positionAnchor: `--${id}` }}
            onMouseDown={event => event.preventDefault()}
          >
            {rows.map((row, position) => (
              <Fragment key={row.name}>
                {!!row.skill !== !!rows[position - 1]?.skill && (
                  <div className="command-group" role="presentation">
                    {row.skill ? 'Skills' : 'Commands'}
                  </div>
                )}
                <div id={`${id}-${position}`} className="command" role="option" aria-selected={position === index} onClick={() => complete(row.name)}>
                  <span className="command-icon" aria-hidden="true">
                    {row.icon}
                  </span>
                  <span className="command-name">{completions!.prefix === '/' ? `/${row.name}` : row.name}</span>
                  {row.skill && <span className="command-badge">skill</span>}
                  {row.hint && <span className="faint ellipsis">{row.hint}</span>}
                  {row.description && <span className="faint ellipsis">{row.description}</span>}
                </div>
              </Fragment>
            ))}
          </div>
        )}
        <div className="composer-bar">
          <Menu icon="plus" label="Add" title={textOnly ? 'Isolated providers take text only' : 'Add files and more'} disabled={disabled || textOnly}>
            <button role="menuitem" onClick={() => picker.current!.click()}>
              <Icon name="attach" />
              {anyFile ? 'Add photos & files' : 'Add photos'}
              <span className="faint">{attachShortcut}</span>
            </button>
            {screenshot && (
              <button
                role="menuitem"
                onClick={() =>
                  void screenshot().then(
                    // To the draft that asked, whichever is shown by now.
                    image => editDraft(draftKey, draft => ({ images: [...draft.images, image], walk: null })),
                    error => set({ error: errorText(error) }),
                  )
                }
              >
                <Icon name="screenshot" />
                Take a screenshot
              </button>
            )}
            {browser && <TabRows browser={browser} draftKey={draftKey} pinned={tabs} />}
            {skills.length > 0 && (
              <div role="group" aria-label="Skills">
                <div className="command-group" role="presentation">
                  Skills
                </div>
                <div className="add-list" role="presentation">
                  {skills.map(skill => (
                    // It replaces a skill the draft already starts with.
                    <button key={skill.name} role="menuitem" title={skill.description} onClick={() => fill(`/${skill.name} ${text.replace(/^\/skill:\S*\s*/, '')}`)}>
                      <Icon name="skill" />
                      <span className="ellipsis">{skill.name.replace(/^skill:/, '')}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!webui && (
              <>
                <hr />
                <button role="menuitem" disabled={text !== '' || !commands?.length} onClick={() => fill('/')}>
                  <Icon name="slash" />
                  Slash commands
                </button>
                <button role="menuitemcheckbox" aria-checked={search} onClick={() => editDraft(draftKey, () => ({ search: !search }))}>
                  <Icon name="globe" />
                  Web search
                  {search && <Icon name="check" />}
                </button>
                <button role="menuitem" onClick={() => openSettings('mcp')}>
                  <Icon name="plug" />
                  Connectors
                </button>
              </>
            )}
          </Menu>
          {browser && <TabButton browser={browser} draftKey={draftKey} attached={attached} disabled={disabled} />}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept={anyFile ? undefined : IMAGE_TYPES.join()}
            onChange={event => {
              attach([...event.target.files!]);
              // Lets the same file be chosen again.
              event.target.value = '';
            }}
          />
          {children}
          <div className="composer-actions">
            {onStop && (
              <button className="icon-button stop-run" onClick={onStop} aria-label="Stop" title="Stop">
                <Icon name="stop" />
              </button>
            )}
            {active && (
              <button className="icon-button" onClick={() => send(true)} disabled={!ready} aria-label="Queue message" title={`Queue (${queueShortcut})`}>
                <Icon name="queue" />
              </button>
            )}
            <button
              className="icon-button primary"
              onClick={() => send(false)}
              disabled={!ready}
              aria-label={sendLabel}
              title={active ? `Send now (Enter). Queue for when it is free: ${queueShortcut}` : sendLabel}
            >
              <Icon name="send" />
            </button>
          </div>
        </div>
      </div>
      {note}
      {suggestionsBelow && ideas}
    </>
  );
}
