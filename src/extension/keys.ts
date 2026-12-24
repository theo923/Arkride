/** The key fields of CDP's Input.dispatchKeyEvent. */
export interface KeyPress {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  /** What the key types; absent for keys and combinations that type nothing. */
  text?: string;
  /** macOS applies editing shortcuts only when they are named. */
  commands?: string[];
}

const ALT = 1;
const CONTROL = 2;
const META = 4;
const SHIFT = 8;
const MODIFIERS: Record<string, number> = { alt: ALT, control: CONTROL, ctrl: CONTROL, meta: META, cmd: META, command: META, shift: SHIFT };

const NAMED: Record<string, [key: string, code: number, text?: string]> = {
  enter: ['Enter', 13, '\r'],
  tab: ['Tab', 9],
  escape: ['Escape', 27],
  esc: ['Escape', 27],
  backspace: ['Backspace', 8],
  delete: ['Delete', 46],
  insert: ['Insert', 45],
  home: ['Home', 36],
  end: ['End', 35],
  pageup: ['PageUp', 33],
  pagedown: ['PageDown', 34],
  arrowleft: ['ArrowLeft', 37],
  arrowup: ['ArrowUp', 38],
  arrowright: ['ArrowRight', 39],
  arrowdown: ['ArrowDown', 40],
};

/** US layout: the plain character, the one with Shift, the key's code and its number. */
const SYMBOLS: [string, string, string, number][] = [
  ['`', '~', 'Backquote', 192],
  ['-', '_', 'Minus', 189],
  ['=', '+', 'Equal', 187],
  ['[', '{', 'BracketLeft', 219],
  [']', '}', 'BracketRight', 221],
  ['\\', '|', 'Backslash', 220],
  [';', ':', 'Semicolon', 186],
  ["'", '"', 'Quote', 222],
  [',', '<', 'Comma', 188],
  ['.', '>', 'Period', 190],
  ['/', '?', 'Slash', 191],
  ...[...')!@#$%^&*('].map((shifted, digit): [string, string, string, number] => [`${digit}`, shifted, `Digit${digit}`, 48 + digit]),
];

const MAC_COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' };

/** Reads one key or a combination such as `Enter`, `Control+A` or `Control++`. */
export function parseKey(input: string): KeyPress {
  const [, held, name] = /^((?:[A-Za-z]+\+)*)(.+)$/s.exec(input) ?? [];
  if (!name) throw new Error('press needs key');
  let modifiers = 0;
  for (const part of held!.split('+').filter(Boolean)) {
    const bit = MODIFIERS[part.toLowerCase()];
    if (!bit) throw new Error(`Unknown modifier ${part}. Use Control, Shift, Alt or Meta.`);
    modifiers |= bit;
  }
  const shift = (modifiers & SHIFT) !== 0;
  const typed = (text: string | undefined) => (text && !(modifiers & (ALT | CONTROL | META)) ? { text } : {});

  const named = NAMED[name.toLowerCase()];
  if (named) return { key: named[0], code: named[0], windowsVirtualKeyCode: named[1], modifiers, ...typed(named[2]) };
  if (name === ' ' || /^space$/i.test(name)) return { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers, ...typed(' ') };
  const fn = /^f([1-9]|1[0-2])$/i.exec(name);
  if (fn) return { key: `F${fn[1]}`, code: `F${fn[1]}`, windowsVirtualKeyCode: 111 + Number(fn[1]), modifiers };
  if (/^[a-z]$/i.test(name)) {
    const upper = name.toUpperCase();
    // `Control+A` is the A key without Shift, as shortcuts are written.
    const key = shift || (!modifiers && name === upper) ? upper : name.toLowerCase();
    const command = modifiers === META ? MAC_COMMANDS[key] : undefined;
    return { key, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0), modifiers, ...typed(key), ...(command && { commands: [command] }) };
  }
  const symbol = SYMBOLS.find(([plain, shifted]) => name === plain || name === shifted);
  if (symbol) {
    const key = shift ? symbol[1] : name;
    return { key, code: symbol[2], windowsVirtualKeyCode: symbol[3], modifiers, ...typed(key) };
  }
  throw new Error(`Unknown key ${name}. Use a single character or a name such as Enter, Tab, Escape, ArrowDown or F5; type enters text.`);
}
