/*
 * The command menu glyphs of omp 19.8.10, unicode preset, from its theme/symbols.ts and builtin command table:
 * each icon with the commands that carry it. Regenerate from omp rather than editing by taste.
 */
import type { CommandInfo } from '../shared/types.ts';

const ICONS: Record<string, [glyph: string, commands?: string]> = {
  action: ['❯'],
  agents: ['👥', 'agents hub'],
  branch: ['⑂', 'branch commit fork git'],
  broadcast: ['📡', 'collab'],
  bug: ['🐛', 'debug'],
  cart: ['🛒', 'marketplace'],
  clipboard: ['📋', 'dump'],
  compass: ['🧭', 'guided-goal skillful'],
  compress: ['🗜️', 'compact'],
  context: ['◫', 'context'],
  copy: ['⧉', 'copy'],
  eraser: ['🧹', 'clear'],
  expand: ['⤢', 'extended-context'],
  export: ['📤', 'export record'],
  extension: ['🧩', 'extensions'],
  folderMinus: ['📁', 'remove-dir'],
  folderMove: ['📂', 'move wt'],
  folderPlus: ['📁', 'add-dir'],
  gauge: ['⚡', 'perf sampling usage'],
  gear: ['⚙️', 'setup'],
  globe: ['🌐', 'browser open'],
  goal: ['🎯', 'goal'],
  hammer: ['🔨', 'force'],
  handoff: ['➦', 'handoff'],
  history: ['🕘', 'resume schedule'],
  host: ['🖥️', 'ssh'],
  inbox: ['📥', 'queue'],
  jobs: ['⚙️', 'jobs'],
  keyboard: ['⌨️', 'hotkeys'],
  lock: ['🔒', 'secrets'],
  loop: ['↻', 'loop ratchet'],
  mcp: ['🔌', 'mcp'],
  memory: ['🧠', 'memory'],
  model: ['⬢', 'model modelpreset'],
  news: ['📰', 'changelog'],
  package: ['📦', 'plugins'],
  pause: ['⏸️', 'pause'],
  pencil: ['✏️', 'local rename'],
  pin: ['📌', 'pin unpin'],
  plan: ['🗺️', 'plan plan-review'],
  plus: ['✚', 'new'],
  power: ['⏻', 'exit quit'],
  precise: ['⌖', 'precise'],
  prewalk: ['🏃', 'prewalk'],
  prompt: ['✎️'],
  question: ['❓', 'btw'],
  redo: ['🔁', 'retry'],
  restart: ['↻', 'fresh reload restart'],
  rocket: ['🚀', 'tan'],
  rule: ['⚖️', 'omfg'],
  settings: ['🎛️', 'settings'],
  share: ['↗️', 'share'],
  shield: ['🛡️', 'security'],
  signIn: ['⤵️', 'join login'],
  signOut: ['⤴️', 'leave logout'],
  skill: ['✦', 'skills'],
  stats: ['📊', 'stats trace'],
  stethoscope: ['🩺', 'cleanse'],
  swap: ['⇄', 'switch'],
  todo: ['☑️', 'todo'],
  trash: ['🗑️', 'delete forget-approvals'],
  tree: ['🌳', 'tree'],
  vibrate: ['📳', 'shake'],
  voice: ['🎤', 'live'],
  wave: ['∿', 'vibe'],
};

const BUILTIN: Record<string, string> = {};
for (const [icon, [, commands]] of Object.entries(ICONS)) for (const command of commands?.split(' ') ?? []) BUILTIN[command] = icon;

/** As omp picks it: a builtin's own icon or `action`; otherwise by where the command comes from. */
export function commandIcon({ name, source }: CommandInfo) {
  // Arkride's and the terminal ones stand for omp's built-ins of the same names.
  const builtin = source === 'builtin' || source === 'arkride' || source === 'terminal';
  const icon = builtin ? (BUILTIN[name] ?? 'action') : source === 'skill' ? 'skill' : source === 'extension' ? 'extension' : source.startsWith('mcp') || name.startsWith('mcp:') ? 'mcp' : 'prompt';
  return ICONS[icon]![0];
}
