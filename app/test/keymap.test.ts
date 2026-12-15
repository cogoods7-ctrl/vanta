import { describe, expect, it } from 'vitest'
import { COMMANDS, comboOf, prettyCombo, reserved } from '../src/renderer/src/keymap'

const ev = (key: string, code: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })

describe('keymap', () => {
  it('normalises key events', () => {
    expect(comboOf(ev('S', 'KeyS'))).toBe('s')
    expect(comboOf(ev('G', 'KeyG', { metaKey: true, shiftKey: true }))).toBe('mod+shift+g')
    // ⌥K types "˚" on a Mac keyboard; the physical key wins.
    expect(comboOf(ev('˚', 'KeyK', { altKey: true }))).toBe('alt+k')
    expect(comboOf(ev(' ', 'Space'))).toBe('space')
    expect(comboOf(ev('?', 'Slash', { shiftKey: true }))).toBe('shift+/')
    expect(comboOf(ev('ArrowLeft', 'ArrowLeft', { shiftKey: true }))).toBe('shift+arrowleft')
  })

  it('formats and guards combos', () => {
    expect(prettyCombo('shift+arrowleft')).toBe('⇧←')
    expect(prettyCombo('alt+k')).toBe('⌥K')
    expect(reserved('mod+s')).toBeTruthy()
    expect(reserved('s')).toBeNull()
  })

  it('has no default key bound twice', () => {
    const all = COMMANDS.flatMap((c) => c.keys)
    expect(new Set(all).size).toBe(all.length)
  })
})
