export interface Spot {
  x: number;
  y: number;
  /** What is there, for the result line. */
  label: string;
}

export interface PageApi {
  read(): string;
  viewport(): { width: number; height: number };
  /** Scrolls the element into view; throws when a click would not reach it. */
  locate(ref: string): Promise<Spot>;
  /** Focuses the field and selects its text, so that typing replaces it. */
  selectText(ref: string): void;
  /** Picks an option of a native dropdown, whose list is not part of the page. Returns what is chosen now. */
  choose(ref: string, option: string): string;
  moveCursor(x: number, y: number): Promise<void>;
  pressCursor(): void;
  showCursor(shown: boolean): void;
  removeCursor(): void;
  fieldValue(element: Element): string | undefined;
}

declare global {
  var arkridePage: PageApi | undefined;
}

/**
 * Runs in the page's isolated world through chrome.scripting, which sends this function's source alone:
 * everything it uses must be declared inside it.
 */
export function installPage() {
  if (globalThis.arkridePage) return;

  const MAX_TEXT = 20_000;
  const MAX_ELEMENTS = 300;
  const INTERACTIVE = [
    'a[href]',
    'button',
    'input:not([type=hidden])',
    'select',
    'textarea',
    'summary',
    '[contenteditable]:not([contenteditable=false])',
    ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem'].map(
      role => `[role=${role}]`,
    ),
    '[onclick]',
    '[tabindex]:not([tabindex^="-"])',
  ].join();
  const INPUT_ROLES: Record<string, string> = {
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    file: 'file',
  };
  const TAG_ROLES: Record<string, string> = { a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button' };

  const refs = new Map<string, WeakRef<Element>>();
  const refOf = new WeakMap<Element, string>();
  let lastRef = 0;

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const short = (text: string | null | undefined, limit = 100) => {
    const line = (text ?? '').replace(/\s+/g, ' ').trim();
    return line.length > limit ? `${line.slice(0, limit)}…` : line;
  };
  const tagOf = (element: Element) => element.localName;
  const isEditable = (element: Element) => (element as HTMLElement).isContentEditable === true;
  const isSecret = (element: Element) => tagOf(element) === 'input' && ((element as HTMLInputElement).type === 'password' || /password/i.test(element.getAttribute('autocomplete') ?? ''));

  function visible(element: Element) {
    if (!element.checkVisibility({ checkVisibilityCSS: true })) return false;
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0;
  }

  /** Every element in document order, open shadow roots included. */
  function* walk(root: ParentNode): Generator<Element> {
    for (const element of root.children) {
      if (element === cursor?.host) continue;
      yield element;
      if (element.shadowRoot) yield* walk(element.shadowRoot);
      yield* walk(element);
    }
  }

  function roleOf(element: Element) {
    const tag = tagOf(element);
    return element.getAttribute('role') || (tag === 'input' ? (INPUT_ROLES[(element as HTMLInputElement).type] ?? 'textbox') : (TAG_ROLES[tag] ?? (isEditable(element) ? 'textbox' : 'clickable')));
  }

  function nameOf(element: Element) {
    const field = element as HTMLInputElement;
    const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map(id => id && ((element.getRootNode() as Document).getElementById(id)?.textContent ?? ''))
      .join(' ');
    const isButton = tagOf(element) === 'input' && ['button', 'submit', 'reset'].includes(field.type);
    const isField = isEditable(element) || ['input', 'select', 'textarea'].includes(tagOf(element));
    return short(
      labelledBy.trim() ||
        element.getAttribute('aria-label') ||
        [...(field.labels ?? [])]
          .map(label => label.innerText)
          .join(' ')
          .trim() ||
        (isButton && field.value) ||
        (!isField && (element as HTMLElement).innerText?.trim()) ||
        element.querySelector('img[alt]')?.getAttribute('alt') ||
        element.getAttribute('alt') ||
        element.getAttribute('placeholder') ||
        element.getAttribute('title') ||
        element.getAttribute('name'),
    );
  }

  /** What a field holds; a password is only said to be there. */
  function fieldValue(element: Element) {
    const tag = tagOf(element);
    if (isSecret(element)) return (element as HTMLInputElement).value ? '(hidden)' : '';
    if (tag === 'select') return [...(element as HTMLSelectElement).selectedOptions].map(option => option.label).join(', ');
    if (tag === 'textarea') return (element as HTMLTextAreaElement).value;
    if (tag === 'input') return ['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes((element as HTMLInputElement).type) ? undefined : (element as HTMLInputElement).value;
    return isEditable(element) ? (element as HTMLElement).innerText : undefined;
  }

  function optionsOf(element: Element, limit = 40) {
    const options = [...(element as HTMLSelectElement).options].map(option => JSON.stringify(short(option.label)));
    return `${options.slice(0, limit).join(', ')}${options.length > limit ? `, and ${options.length - limit} more` : ''}`;
  }

  function statesOf(element: Element) {
    const field = element as HTMLInputElement;
    const checkable = tagOf(element) === 'input' && (field.type === 'checkbox' || field.type === 'radio');
    const states = [];
    if (element.matches(':disabled, [aria-disabled=true]')) states.push('disabled');
    if (field.readOnly === true) states.push('readonly');
    if (checkable ? field.checked : element.getAttribute('aria-checked') === 'true') states.push('checked');
    if (element.getAttribute('aria-selected') === 'true') states.push('selected');
    if (element.getAttribute('aria-pressed') === 'true') states.push('pressed');
    const expanded = tagOf(element) === 'summary' ? String((element.parentElement as HTMLDetailsElement).open) : element.getAttribute('aria-expanded');
    if (expanded) states.push(expanded === 'true' ? 'expanded' : 'collapsed');
    if (element.matches(':focus')) states.push('focused');
    return states;
  }

  function describe(element: Element) {
    let ref = refOf.get(element);
    if (!ref) {
      ref = `e${++lastRef}`;
      refOf.set(element, ref);
      refs.set(ref, new WeakRef(element));
    }
    const value = fieldValue(element);
    const states = statesOf(element);
    const options = tagOf(element) === 'select' ? ` options=(${optionsOf(element)})` : '';
    return `${ref} ${roleOf(element)} ${JSON.stringify(nameOf(element))}${value === undefined ? '' : ` value=${JSON.stringify(short(value, 200))}`}${options}${states.length ? ` [${states.join(', ')}]` : ''}`;
  }

  function read() {
    const texts = [document.body?.innerText ?? ''];
    const elements: string[] = [];
    const frames: string[] = [];
    let found = 0;
    for (const element of walk(document)) {
      // innerText leaves shadow trees out.
      for (const child of element.shadowRoot?.children ?? []) {
        if (child instanceof HTMLElement && !['style', 'script', 'template'].includes(tagOf(child)) && child.checkVisibility()) texts.push(child.innerText);
      }
      if (tagOf(element) === 'iframe') {
        if (visible(element)) frames.push(short(element.getAttribute('title') || element.getAttribute('name') || (element as HTMLIFrameElement).src || 'unnamed', 200));
      } else if (element.matches(INTERACTIVE) && visible(element) && ++found <= MAX_ELEMENTS) {
        elements.push(describe(element));
      }
    }
    const text = texts
      .filter(part => part.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
    return [
      `Title: ${short(document.title, 300)}`,
      `URL: ${location.href}`,
      `Viewport: ${innerWidth}x${innerHeight}, scrolled to ${Math.round(scrollY)} of ${Math.max(0, document.documentElement.scrollHeight - innerHeight)}`,
      '',
      'Text:',
      text.slice(0, MAX_TEXT),
      ...(text.length > MAX_TEXT ? [`(cut: ${MAX_TEXT} of ${text.length} characters shown)`] : []),
      '',
      'Elements:',
      ...(elements.length ? elements : ['(none)']),
      ...(found > MAX_ELEMENTS ? [`(cut: ${MAX_ELEMENTS} of ${found} elements shown)`] : []),
      ...(frames.length ? ['', 'Frames, whose content is not included; take a screenshot and use x and y in them:', ...frames.map(frame => `- ${frame}`)] : []),
    ].join('\n');
  }

  function find(ref: string) {
    const element = refs.get(ref)?.deref();
    if (!element?.isConnected) throw new Error(`${ref} is no longer on the page. Read it again.`);
    return element;
  }

  /** What a click at the position reaches, shadow roots included. The cursor lets clicks through, so it is never that. */
  function hitAt(x: number, y: number) {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  function isInside(node: Node | null, containers: Element[]) {
    while (node) {
      if (containers.includes(node as Element)) return true;
      node = (node as Element).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host ?? null;
    }
    return false;
  }

  async function locate(ref: string): Promise<Spot> {
    const element = find(ref);
    const label = `${ref} ${roleOf(element)} ${JSON.stringify(nameOf(element))}`;
    if (!visible(element)) throw new Error(`${label} is hidden`);
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    await sleep(50);
    if (!element.isConnected) throw new Error(`${ref} is no longer on the page. Read it again.`);
    // A link over two lines has a box for each; the box around both has gaps.
    const box = [...element.getClientRects()].reduce<DOMRect | null>((best, rect) => (best && best.width * best.height >= rect.width * rect.height ? best : rect), null);
    const left = Math.max(0, box?.left ?? 0);
    const right = Math.min(innerWidth, box?.right ?? 0);
    const top = Math.max(0, box?.top ?? 0);
    const bottom = Math.min(innerHeight, box?.bottom ?? 0);
    if (left >= right || top >= bottom) throw new Error(`${label} cannot be scrolled into view`);
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const hit = hitAt(x, y);
    if (!isInside(hit, [element, ...((element as HTMLInputElement).labels ?? [])])) {
      const cover = hit ? `<${tagOf(hit)}${hit.id ? ` id="${short(hit.id, 60)}"` : ''}> ${JSON.stringify(nameOf(hit))}` : 'something outside the page';
      throw new Error(`${label} is covered by ${cover}`);
    }
    return { x, y, label };
  }

  function selectText(ref: string) {
    const isText = (element: Element | null) => !!element && (isEditable(element) || tagOf(element) === 'textarea' || (tagOf(element) === 'input' && fieldValue(element) !== undefined));
    let element: Element | null = find(ref);
    if (!isText(element)) {
      // The click may have moved the focus into the field this element stands for.
      element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      if (!isText(element)) throw new Error(`${ref} is not a text field`);
    }
    const field = element as HTMLInputElement;
    if (field.disabled || field.readOnly) throw new Error(`${ref} cannot be edited`);
    field.focus();
    if (isEditable(field)) getSelection()?.selectAllChildren(field);
    else field.select();
  }

  function choose(ref: string, wanted: string) {
    const element = find(ref) as HTMLSelectElement;
    if (tagOf(element) !== 'select') throw new Error(`${ref} is not a native dropdown. Click it, read the page again and click the option.`);
    const options = [...element.options];
    const option = options.find(entry => short(entry.label) === short(wanted)) ?? options.find(entry => entry.value === wanted);
    if (!option) throw new Error(`${ref} has no option ${JSON.stringify(wanted)}. It has: ${optionsOf(element, 200)}`);
    if (element.matches(':disabled') || option.matches(':disabled')) throw new Error(`${ref} cannot be set to ${JSON.stringify(wanted)}: it is disabled`);
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    element.focus();
    if (element.multiple || !option.selected) {
      option.selected = !option.selected;
      for (const type of ['input', 'change']) element.dispatchEvent(new Event(type, { bubbles: true }));
    }
    return fieldValue(element)!;
  }

  // The visible cursor

  let cursor: { host: HTMLElement; arrow: SVGElement; ring: HTMLElement } | undefined;
  let position: { x: number; y: number } | undefined;
  let fade: number | undefined;
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const place = ({ x, y }: { x: number; y: number }) => `translate(${x}px, ${y}px)`;

  /** Styled through properties alone: the page's CSP and Trusted Types may forbid style elements and markup. */
  function drawCursor() {
    const host = document.createElement('arkride-cursor');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; pointer-events: none !important; overflow: hidden !important;';
    const ring = document.createElement('div');
    ring.style.cssText = 'position: absolute; left: -18px; top: -18px; width: 36px; height: 36px; box-sizing: border-box; border: 3px solid #ff7a1a; border-radius: 50%; opacity: 0;';
    const svg = 'http://www.w3.org/2000/svg';
    const arrow = document.createElementNS(svg, 'svg');
    arrow.setAttribute('viewBox', '0 0 24 24');
    arrow.style.cssText = 'position: absolute; left: -3px; top: -2px; width: 26px; height: 26px; overflow: visible;';
    const path = document.createElementNS(svg, 'path');
    path.setAttribute('d', 'M3 2l0 17 4.6-4.3 3 6.8 3.2-1.4-3-6.6 6.2-.3z');
    path.setAttribute('fill', '#ff7a1a');
    path.setAttribute('stroke', '#0a0705');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linejoin', 'round');
    arrow.append(path);
    host.attachShadow({ mode: 'closed' }).append(ring, arrow);
    document.documentElement.append(host);
    return { host, arrow, ring };
  }

  function removeCursor() {
    clearTimeout(fade);
    cursor?.host.remove();
    cursor = undefined;
  }

  function fadeLater() {
    clearTimeout(fade);
    fade = window.setTimeout(async () => {
      const fading = cursor;
      if (!still()) await Promise.race([fading?.host.animate({ opacity: [1, 0] }, 300).finished, sleep(500)]);
      if (cursor === fading) removeCursor();
    }, 3000);
  }

  async function moveCursor(x: number, y: number) {
    clearTimeout(fade);
    if (!cursor?.host.isConnected) cursor = drawCursor();
    const from = position ?? { x: innerWidth / 2, y: innerHeight / 2 };
    position = { x, y };
    const { host, arrow, ring } = cursor;
    // A fade that had begun must not take this one along.
    for (const animation of host.getAnimations()) animation.cancel();
    arrow.style.transform = place(position);
    ring.style.transform = place(position);
    // The timer covers a background tab, where animations stand still.
    if (!still()) await Promise.race([arrow.animate({ transform: [place(from), place(position)] }, { duration: 350, easing: 'cubic-bezier(.3, 0, .2, 1)' }).finished, sleep(500)]);
    fadeLater();
  }

  function pressCursor() {
    if (!cursor || !position) return;
    const at = place(position);
    cursor.ring.animate(still() ? { opacity: [0.9, 0] } : { opacity: [0.9, 0], transform: [`${at} scale(.3)`, `${at} scale(1.4)`] }, 400);
    fadeLater();
  }

  globalThis.arkridePage = {
    read,
    viewport: () => ({ width: innerWidth, height: innerHeight }),
    locate,
    selectText,
    choose,
    moveCursor,
    pressCursor,
    showCursor: shown => cursor?.host.style.setProperty('display', shown ? 'block' : 'none', 'important'),
    removeCursor,
    fieldValue,
  };
}
