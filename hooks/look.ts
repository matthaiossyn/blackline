import type { ThemeSetArgs } from 'claude-code'

import { makeColors } from './make-colors.js'

/** The backdrop's name among this mod's scenes. */
export const SCENE = 'blackline'

/** The one color of the look: Claude's ember. Everything else is black, white and zinc. */
export const EMBER = '#e8845c'

// A pure black page, with panels and menus a few steps above it: borders are
// white at a fixed alpha, and over #000 that alpha falls under the design
// system's border contrast, so not every surface can be black at once.
//
// `surface-1` is black all the same, for it is what the app shows behind the
// conversation whenever it is between two drawings of the backdrop, which is
// at every redraw: each tool call, each step of a line being drawn again. A
// step lighter than the backdrop's own black, the whole pane flashed at every
// one of them. A card on it is told from the page by its border alone.
const made = makeColors({
  label: 'Blackline',
  only: 'dark',
  contrast: 'more',
  roles: { accent: '#d97757', danger: '#e5484d', success: '#3fb37f', warning: '#e0a53a', pro: '#9b8cf5' },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#000000',
        'surface-1': '#000000',
        'surface-2': '#161617',
        'surface-3': '#1c1c1e',
        'text-primary': '#f4f4f5',
        'text-secondary': '#b4b4bb',
        'text-muted': '#8e8e97',
      },
    },
    git: { added: '#3fb37f', removed: '#e5484d', modified: '#e0a53a' },
  },
})

/** The line that would stop Desktop painting the palette, if the anchors ever produce one. */
export const UNPAINTED: string | undefined = made.problems.find(line => line.startsWith("Desktop won't paint"))

// No blur: the HUD is text drawn in the backdrop, and the default 16pt frost
// over a panel would smear it. The panels stay mostly clear so the lines and
// the HUD read through them at close to their drawn brightness.
export const LOOK: ThemeSetArgs = {
  colors: made.theme,
  backdrop: { scene: SCENE, glass: { blur: 0, opacity: 0.3 } },
  overrideColorScheme: 'dark',
}
