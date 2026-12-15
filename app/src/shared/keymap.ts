// Keyboard shortcuts: every command has a default key, and any of them can be rebound in the
// Keyboard Shortcuts sheet. Custom bindings are kept in localStorage.
export type CommandId =
  | 'playPause' | 'shuttleBack' | 'shuttleStop' | 'shuttleFwd' | 'frameBack' | 'frameFwd' | 'secondBack' | 'secondFwd'
  | 'prevCut' | 'nextCut' | 'start' | 'end'
  | 'split' | 'trimStart' | 'trimEnd' | 'delete' | 'deleteOther' | 'copy' | 'cut' | 'paste' | 'pasteAttributes' | 'duplicate'
  | 'selectAll' | 'group' | 'ungroup' | 'marker' | 'nextMarker' | 'keyTransform' | 'addText'
  | 'toolSelect' | 'toolRipple' | 'toolRoll' | 'toolSlip' | 'toolSlide' | 'toolRazor'
  | 'zoomIn' | 'zoomOut' | 'zoomFit' | 'history' | 'shortcuts' | 'escape'

export interface CommandDef {
  id: CommandId
  label: string
  group: 'Playback' | 'Editing' | 'Tools' | 'View'
  keys: string[]
}

// Key combos are written as e.g. "s", "shift+m", "mod+d", "alt+k", "mod+alt+v", "arrowleft", "space".
export const COMMANDS: CommandDef[] = [
  { id: 'playPause', label: 'Play / pause', group: 'Playback', keys: ['space'] },
  { id: 'shuttleBack', label: 'Play backwards (press again for faster)', group: 'Playback', keys: ['j'] },
  { id: 'shuttleStop', label: 'Stop', group: 'Playback', keys: ['k'] },
  { id: 'shuttleFwd', label: 'Play forwards (press again for faster)', group: 'Playback', keys: ['l'] },
  { id: 'frameBack', label: 'Previous frame', group: 'Playback', keys: ['arrowleft'] },
  { id: 'frameFwd', label: 'Next frame', group: 'Playback', keys: ['arrowright'] },
  { id: 'secondBack', label: 'Back 1 second', group: 'Playback', keys: ['shift+arrowleft'] },
  { id: 'secondFwd', label: 'Forward 1 second', group: 'Playback', keys: ['shift+arrowright'] },
  { id: 'prevCut', label: 'Previous cut', group: 'Playback', keys: ['arrowup'] },
  { id: 'nextCut', label: 'Next cut', group: 'Playback', keys: ['arrowdown'] },
  { id: 'start', label: 'Go to start', group: 'Playback', keys: ['home'] },
  { id: 'end', label: 'Go to end', group: 'Playback', keys: ['end'] },

  { id: 'split', label: 'Split at playhead', group: 'Editing', keys: ['s'] },
  { id: 'trimStart', label: 'Trim start to playhead', group: 'Editing', keys: ['q'] },
  { id: 'trimEnd', label: 'Trim end to playhead', group: 'Editing', keys: ['w'] },
  { id: 'delete', label: 'Delete (ripple if Ripple is on)', group: 'Editing', keys: ['backspace', 'delete'] },
  { id: 'deleteOther', label: 'Delete the other way', group: 'Editing', keys: ['shift+backspace', 'shift+delete'] },
  { id: 'copy', label: 'Copy', group: 'Editing', keys: ['mod+c'] },
  { id: 'cut', label: 'Cut', group: 'Editing', keys: ['mod+x'] },
  { id: 'paste', label: 'Paste at playhead', group: 'Editing', keys: ['mod+v'] },
  { id: 'pasteAttributes', label: 'Paste attributes', group: 'Editing', keys: ['mod+alt+v'] },
  { id: 'duplicate', label: 'Duplicate', group: 'Editing', keys: ['mod+d'] },
  { id: 'selectAll', label: 'Select all', group: 'Editing', keys: ['mod+a'] },
  { id: 'group', label: 'Group', group: 'Editing', keys: ['mod+g'] },
  { id: 'ungroup', label: 'Ungroup', group: 'Editing', keys: ['mod+shift+g'] },
  { id: 'marker', label: 'Add marker', group: 'Editing', keys: ['m'] },
  { id: 'nextMarker', label: 'Next marker', group: 'Editing', keys: ['shift+m'] },
  { id: 'keyTransform', label: 'Keyframe position, scale and rotation', group: 'Editing', keys: ['alt+k'] },
  { id: 'addText', label: 'Add text', group: 'Editing', keys: ['t'] },

  { id: 'toolSelect', label: 'Select tool', group: 'Tools', keys: ['v'] },
  { id: 'toolRipple', label: 'Ripple trim', group: 'Tools', keys: ['b'] },
  { id: 'toolRoll', label: 'Roll edit', group: 'Tools', keys: ['n'] },
  { id: 'toolSlip', label: 'Slip', group: 'Tools', keys: ['y'] },
  { id: 'toolSlide', label: 'Slide', group: 'Tools', keys: ['u'] },
  { id: 'toolRazor', label: 'Razor', group: 'Tools', keys: ['c'] },

  { id: 'zoomIn', label: 'Zoom timeline in', group: 'View', keys: ['=', 'shift+='] },
  { id: 'zoomOut', label: 'Zoom timeline out', group: 'View', keys: ['-'] },
  { id: 'zoomFit', label: 'Zoom to fit', group: 'View', keys: ['shift+z'] },
  { id: 'history', label: 'History', group: 'View', keys: ['mod+y'] },
  { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'View', keys: ['mod+/', 'shift+/'] },
  { id: 'escape', label: 'Cancel / deselect', group: 'View', keys: ['escape'] }
]

/** Fixed menu shortcuts (handled by the app menu), shown in the sheet but not rebindable. */
export const MENU_SHORTCUTS: [string, string][] = [
  ['⌘N', 'New project'], ['⌘O', 'Open'], ['⌘S / ⇧⌘S', 'Save / Save as'], ['⌘I', 'Import media'], ['⌘E', 'Export'],
  ['⌘Z / ⇧⌘Z', 'Undo / redo'], ['⌘⇧F', 'Full-screen preview'], ['⌘⇧G', 'Safe zones']
]

const STORE_KEY = 'vanta.keymap.v1'
// Browser globals, typed loosely so this file also compiles for the Node tests.
const g = globalThis as unknown as { localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void }; navigator?: { platform?: string } }

export function loadCustom(): Partial<Record<CommandId, string[]>> {
  try {
    return JSON.parse(g.localStorage?.getItem(STORE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

export function saveCustom(map: Partial<Record<CommandId, string[]>>): void {
  g.localStorage?.setItem(STORE_KEY, JSON.stringify(map))
  cache = null
}

let cache: Map<string, CommandId> | null = null

export function bindingsFor(id: CommandId, custom = loadCustom()): string[] {
  return custom[id] ?? COMMANDS.find((c) => c.id === id)!.keys
}

/** combo → command, custom bindings first. */
function lookup(): Map<string, CommandId> {
  if (cache) return cache
  const custom = loadCustom()
  const m = new Map<string, CommandId>()
  for (const c of COMMANDS) for (const k of bindingsFor(c.id, custom)) if (!m.has(k)) m.set(k, c.id)
  cache = m
  return m
}

const NAMED: Record<string, string> = { ' ': 'space', esc: 'escape', del: 'delete' }

/** Normalised combo for a key event, e.g. "mod+shift+g". */
export interface KeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export function comboOf(e: KeyLike): string {
  let key = e.code === 'Space' ? 'space' : e.key.toLowerCase()
  // Alt changes the character on macOS (⌥K → ˚): use the physical key.
  if (e.altKey && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase()
  if (e.altKey && /^Digit\d$/.test(e.code)) key = e.code.slice(5)
  if (e.shiftKey && e.code === 'Slash') key = '/'
  if (e.shiftKey && e.code === 'Equal') key = '='
  key = NAMED[key] ?? key
  const parts: string[] = []
  if (e.metaKey || e.ctrlKey) parts.push('mod')
  if (e.altKey) parts.push('alt')
  if (e.shiftKey) parts.push('shift')
  parts.push(key)
  return parts.join('+')
}

export function commandFor(e: Parameters<typeof comboOf>[0]): CommandId | undefined {
  return lookup().get(comboOf(e))
}

const isMac = /Mac/.test(g.navigator?.platform ?? '')

/** "mod+shift+g" → "⇧⌘G". */
export function prettyCombo(combo: string): string {
  const parts = combo.split('+')
  const key = parts.pop()!
  const name: Record<string, string> = {
    space: 'Space', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', backspace: '⌫', delete: '⌦', escape: 'Esc',
    home: 'Home', end: 'End', enter: '↩', tab: '⇥'
  }
  const k = name[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))
  const mods = (parts.includes('alt') ? '⌥' : '') + (parts.includes('shift') ? '⇧' : '') + (parts.includes('mod') ? (isMac ? '⌘' : 'Ctrl+') : '')
  return mods + k
}

/** Keys the editor needs left alone (typing, menu accelerators). */
export function reserved(combo: string): string | null {
  if (['mod+n', 'mod+o', 'mod+s', 'mod+shift+s', 'mod+i', 'mod+e', 'mod+z', 'mod+shift+z', 'mod+q', 'mod+w', 'mod+shift+f', 'mod+shift+g'].includes(combo))
    return 'Used by the app menu'
  if (combo === 'tab' || combo === 'enter') return 'Reserved'
  return null
}
