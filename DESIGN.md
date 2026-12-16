# Harper Extension Design System

## Identity

Harper is a Portuguese writing assistant for the browser. The extension UI is
quiet, direct, and practical: it should make writing settings easy to scan
without competing with the page being written.

- Slogan: Not shown in the extension UI.
- Typeface: System UI stack; no bundled font.
- Mark: Text wordmark, `Harper PT-BR`; do not redraw.

## Tokens

### Color

| Token | Value | Job |
|---|---|---|
| `--signal` | `#4ade80` | Primary actions and meaningful enabled/selected state |
| `--ink` | `#f4f4f5` | Primary text |
| `--surface` | `#18181b` | Raised content surfaces |
| `--surface-page` | `#09090b` | Page and popup background |
| `--surface-raised` | `#232326` | Selected controls and nested surfaces |
| `--muted` | `#c4c4cc` | Supporting text |
| `--subtle` | `#a1a1aa` | Disabled and tertiary text |
| `--line` | `#3f3f46` | Explicit control and section boundaries |

Contrast pairs (sRGB relative luminance):
- `--ink` on `--surface-page`: 18.10:1.
- `--muted` on `--surface-page`: 11.48:1.
- `#dcfce7` on `#166534` (primary action): 6.49:1.
- `--signal` is not used for small text on light backgrounds.

Use the signal color only for actions and meaningful state. State is always
written in words, not conveyed by color alone. Rose is reserved for destructive
actions and errors. No gradients, glow, or decorative colored status marks.

### Typography

- Display and UI: system UI, `-apple-system`, sans-serif.
- Body line-height 1.5; subtitle 1.25; control and section titles 1.2–1.35.
- Popup body 13px; compact status and shortcut labels 11px minimum; options
  body 14px and supporting text 13px minimum.

### Shape and space

- Radius scale: 6 / 8 / 12 / 16px; nested radii only where corners nest.
- Spacing scale: 4 / 8 / 12 / 16 / 24 / 32px.
- Shadows: none by default; surfaces are separated by tonal contrast and
  spacing.
- Interactive target: 44×44px minimum; prefer 48×48px for touch controls.

## Navigation and components

- The popup is a compact single-column control surface; it has no secondary
  navigation.
- Options uses a persistent six-destination navigation. It becomes a two-row
  grid on narrow screens and remains fully available.
- Component foundation: native HTML buttons, labels, inputs, and selects with
  project CSS. Use the `non-slop-components` primitives guidance: native
  segmented buttons with `aria-pressed`, label-bound switches, and grouped
  settings cards. No framework or component dependency.
- Keep boundaries explicit only around controls, navigation, and grouped
  content. Prefer spacing and surface contrast elsewhere.

## Responsive behavior

Breakpoints: narrow below 560px; tablet 560–900px; desktop above 900px.

| Decision | Narrow | Tablet | Desktop |
|---|---|---|---|
| Options layout | One column; navigation is a two-column grid | One column; navigation uses three columns | Sticky left navigation and content column |
| Popup | Fixed compact 320px surface, one column | Same popup surface | Same popup surface |
| Form fields | Multi-field rows stack; actions stay full-width when needed | Two-column forms where space permits | Two-column forms where appropriate |
| Stats/content grids | One column | Two columns where useful | Three stats / two content columns |
| Controls | 44–48px targets; no hover dependency | Same | Same |

No essential setting or action disappears. At narrow widths, forms stack and
content grids become one column. Options navigation changes from sidebar to a
visible grid, not a hidden drawer. Popup content stays within Chrome's compact
width and may scroll vertically.

## Motion and accessibility

- Motion budget: 120–180ms ease-out for focus/pressed/selection feedback only.
- Respect `prefers-reduced-motion`; remove nonessential transitions.
- Strong `:focus-visible` outline on every keyboard-operable control.
- Preserve native keyboard operation and visible labels. Toggle rows use
  associated labels; text fields have explicit labels; active navigation and
  segmented modes expose their state to assistive technology.
- Status and save feedback are written in words and announced politely.
- Do not use hover-only information or actions.

## Anti-slop rules

- No decorative glow, generic gradient, or glass surface.
- No emoji as an icon; use a small inline SVG only when an icon is needed.
- No hairline borders on every container; reserve borders for meaningful
  boundaries.
- Green indicates a meaningful action or state and nothing else.
- No hover-only behavior; focus and press states are equally visible.

## Delivery checks

- Gray test: hierarchy relies on size, weight, and spacing, not green alone.
- Blur test: page title, section content, then controls read in order.
- Check options at 390px, a short viewport, and desktop width; check popup at
  its compact Chrome width.
- Check contrast on actual surfaces, focus visibility, target size, and
  reduced-motion behavior before delivery.
