---
version: alpha
name: Kubeast console
description: An operations console in four brightness modes — deep navy (default), neutral grey (dark), off-white (light), black with 7:1 text (high contrast) — with a sky accent, or a Carrot or Green point colour in light and dark, and colour only where it means something.
colors:
  primary: "#027ac0"
  primary-hover: "#0369a1"
  primary-bright: "#38bdf8"
  on-primary: "#ffffff"
  ink: "#ffffff"
  canvas: "#0d1119"
  surface: "#151b25"
  surface-raised: "#202936"
  hairline: "#303a49"
  control: "#718096"
  on-surface: "#eef2f7"
  text-muted: "#a8b4c4"
  text-faint: "#9aa7b8"
  success: "#4ade80"
  warning: "#facc15"
  error: "#f87171"
  brand-ground: "#020617"
typography:
  headline-lg:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 700
    lineHeight: 32px
    letterSpacing: -0.48px
  headline-md:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.36px
  stat:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 19px
  label-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 700
    lineHeight: 19px
rounded:
  sm: 4px
  md: 8px
  badge: 6px
  card: 16px
  full: 9999px
spacing:
  unit: 3.6px
  card-padding: 18px
  gap: 21.6px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.md}"
    padding: 14.4px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    borderColor: "{colors.control}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: 14.4px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "{spacing.card-padding}"
  nav-item-selected:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
  caption:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-muted}"
  hint:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-faint}"
  divider:
    backgroundColor: "{colors.hairline}"
  badge-success:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.success}"
    rounded: "{rounded.badge}"
  badge-warning:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.warning}"
    rounded: "{rounded.badge}"
  badge-error:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.error}"
    rounded: "{rounded.badge}"
  sign-in-page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
---

# Kubeast console

## Overview

Kubeast is where an operator keeps a cluster open all day, so the console stays quiet: calm surfaces, readable text, and colour only where it carries a meaning — the thing to press, the selected place, the AI, and the state of a resource. Nothing on the console is there to decorate.

The project site (`site/`) is the brand surface: the navy ground with its glow and the particle logo stay as they are. The sign-in pages take the chosen colour mode. The console's default colour mode continues that navy, so the two read as one product; the dark, light and high contrast modes and the Carrot and Green point colours are there for the operator who wants them, high contrast for an operator with low vision.

Shapes and type weights in every mode follow the SEED design system (`@seed-design/css`, Apache-2.0; seed-design.io): 8px buttons, pill chips, rounded-16 cards, bold titles; the Carrot and Green modes also take its neutrals. The classes are CSS only (`ui-theme.css`, `ui-components.css`); no SEED React component is used. Kubeast is not affiliated with or endorsed by the SEED design system or its owner.

Colour, type and shape tokens live in `frontend/src/index.css` (`@theme`, and the colour-mode blocks under it). Components use the Tailwind classes (`slate-*`, `primary-*`, `ink`), never a hex value, so a token change reaches every screen and every mode. The YAML tokens above are the default mode.

## Colour modes

Chosen on the Account page (Settings → Color mode) and kept in the browser (`utils/colorMode.ts`, key `kubeast.colorMode`); `public/color-mode.js` puts it on `<html data-color-mode>` before the first paint, and the app puts it there when it starts should that file not have run. The modes swap the neutral ladders `slate-*` and `gray-*` (the same ladder), `ink` and, in light and high contrast, the hue shades; the class names stay the same.

| Step | Use | Default (deep navy) | Dark (neutral grey) | Light (off-white) | High contrast (black) |
|---|---|---|---|---|---|
| `slate-900` | page | #0d1119 | #141414 | #f5f7f8 | #000000 |
| `slate-800` | cards, sidebar | #151b25 | #1c1c1c | #ffffff | #0a0a0a |
| `slate-700` | hover, selected surface | #202936 | #2a2a2a | #edf1f4 | #1f1f1f |
| `hairline` | decorative divider | #303a49 | #363636 | #d8e0e7 | #6b6b6b |
| `control` | control boundary | #718096 | #7b7b7b | #788593 | #a6a6a6 |
| `slate-100`·`ink` | text | #eef2f7 · #ffffff | #f3f3f3 · #ffffff | #1f2328 · #1f2328 | #ffffff · #ffffff |
| `slate-400` | muted text | #a8b4c4 | #a3a3a3 | #454c54 | #cfcfcf |
| `slate-500` | faint text | #9aa7b8 | #858585 | #59636e | #c2c2c2 |

- **Default:** a low-saturation navy console with a brighter muted text step.
- **Dark:** a neutral grey ladder.
- **Light:** an off-white page with white cards; text and line greys from GitHub Primer's light neutral scale (primitives 11.10). The hues turn over around their fills: the text shades made for a dark ground (200-400) take the same hue's 950-800 and the dark tints (800-950) its 200-50, so state text keeps 4.5:1 on its tint; 500-700, the fills, stay. The YAML editor uses Monaco's light theme; terminals stay dark.
- **Sign-in pages** (sign-in, first setup, waiting for approval) carry the class `seed-auth` and take the chosen mode's ground and point colour.
- **High contrast** (`data-color-mode="hc"`, the fourth mode, shown as "High contrast" in every language): a black page with near-white text, for people with low vision (WCAG 2.2 SC 1.4.6 Contrast (Enhanced)). Text is held to 7:1 on the page, a card and a selected row, and large text (24px, or 18.5px bold) to 4.5:1; a control's boundary, a focus ring, an icon and a chart line to 3:1 (SC 1.4.11). It is a dark mode: it swaps the same ladders as dark, and takes text shades one step brighter (hue 200-400 move to the next lighter step, so state text keeps 7:1 on its tint) and the fills under white text (`primary-600`/`700`, the red, green, emerald and amber 600/700) to their 800 step. A switch that is on is told by its `control` border, since a fill that keeps 7:1 under white cannot also keep 3:1 on black; every `primary-600`/`-700` fill (the primary button, a selected segment or tab, a switch that is on) gets a 2px inner edge in `primary-300`, so a fill that is the only sign of "selected" keeps its 3:1; a focus ring and a native checkbox's accent are `primary-400` and `primary-500`, never `primary-600`; a form field's border is `control`, not `slate-600` (the hover surface), and a selected cell or an active option carries a `primary-400` mark. Hover surfaces (`slate-600` #474747) keep 7:1 under `slate-200` text, a filled button's hover is a fill of its own, and the code editors take a black theme whose token colours, comments included, read 7:1 (`components/monaco/highContrastTheme.ts`). Data colours: `series-1` to `series-10` are the 300 steps (`series-7` and `series-8` the cyan and lime 500 steps, so words on a state's 40% fill keep 7:1) and `mark-healthy`, `mark-warning` the 400 steps. The mode is chosen on the Account page, like the others; with nothing chosen yet, a system that asks for more contrast (`prefers-contrast: more`) gives High contrast as the first mode, and any choice — Default too, which is stored for that — always wins over it; `forced-colors` is left to the browser, which replaces every colour itself.
- Changes to these values require axe-core's color-contrast rule over every sidebar screen in all eight mode values (`color-contrast-enhanced`, 7:1, in High contrast); `npm run check:contrast` holds their token pairs without a browser.

### Point colour: Carrot and Green

The Account page chooses two things, the brightness (Default, Dark, Light, High contrast) and the point colour (Blue, Carrot, Green). Default and High contrast keep blue. Light or Dark with Carrot or Green is stored as one value (`carrot`, `carrot-dark`, `green`, `green-dark`); `<html>` gets `data-color-mode`, `data-accent` and `data-seed-color-mode`. No rule names a point colour except the block that sets its `--acc-*` variables in `ui-theme.css`. The point colour changes the primary ladder, the focus ring, switches, checks, the brand icon (and the tab icon) and the sign-in drawing. State colours never follow it.

| Point | Fill | Words on the fill | Note |
|---|---|---|---|
| Blue | `primary-600` #027ac0 | white | 4.6:1 |
| Carrot | #ff6600 | white, bold | 2.9:1; the one deliberate exception to 4.5:1, which keeps the white words of the SEED solid brand button (words of 12px or less take a pale orange with dark words instead) |
| Green | #00c362 | black | links and selected words take a deeper green (brighter on a dark ground) |

## Colors

- **Ink and white:** text on a surface is `ink` (`text-ink`: white in default and dark, near-black in light); `text-white` is only for text on a filled colour (a sky action button or a red delete button). Inside a filled sky, red or green element `ink` is white again in light, so a child's text stays readable.
- **Neutral ladder (`slate-*`):** canvas `slate-900` for the page, surface `slate-800` for cards and the sidebar, raised `slate-700` for hover and selected surfaces, `hairline` for decorative dividers, `control` for control boundaries; text `slate-100`, muted `slate-400`, faint `slate-500` — values per mode above.
- **Accent (`primary-*`):** one accent at a time: sky in Blue, the same in default, dark and light (high contrast darkens it); the Carrot and Green point colours swap the ladder. Primary actions and filled switches use `primary-600` (#027ac0 — the brightest sky that keeps white text at 4.5:1, here 4.6:1; #075985 in high contrast, 7.5:1) with `primary-700` on hover (on Carrot and Green, an on switch, checkbox or radio takes a deeper step of its own, `--acc-switch`: #e14d00, #008f47); text and focus use `primary-400` (#38bdf8; #075985 in light; #082f49 in high contrast); bars, chart series and highlight rings use `primary-bright` (#38bdf8; #0284c7 on white; #0369a1 in high contrast). It marks what can be pressed (the page's main button, links), what is selected — the sidebar item, a tab or segment, the open chat in the history, the drawer's Info/YAML, a filter that is on, a switch that is on, the check on a dropdown's chosen entry — focus, and the way into the AI (the floating chat button). A check that reports a state (Ready, no issues) stays green.
- **Selection:** the sidebar and chat history use a neutral selected surface with bold words, and the chosen sidebar item's icon takes the accent. Tabs take a 2px underline in the text colour. The floating chat button is filled with the accent and has a white icon (on Carrot and Green it takes `--acc-switch`, with a black icon on Green); High contrast keeps an outline and a neutral surface. The AI particle animation keeps its size and speed; Carrot and Green change its colour (`--acc-particle`).
- **State:** green (healthy), yellow/amber (needs a look), red (failed) — only for the state of something. A count that is not a state (Total, Exposed, Total rules) stays grey. A dot that shows a state beside its word (a cluster's health, the connection and its check, a live list's refresh) is `mark-healthy` or `mark-warning`: Tailwind's 500 in default and dark, its 700 in light and high contrast, so the dot keeps 3:1 on white. A usage bar past its warning level is `mark-warning` too, which keeps 3:1 on the light track. On light grounds (light, Carrot, Green) the warning fill (`mark-warning`: bars, gauges, dots, cells, a figure of 24px or more) is #b87f00; warning words keep their text step.
- **Not used on the console:** cyan, indigo, purple, pink as decoration, gradients, glows. Charts with one series use the sky accent; charts by state use the state colours. Where many series or kinds must be told apart — the chat's charts (`utils/chatChart.ts`), the Resource Graph's relation lines — a categorical palette is data, not decoration, and stays.
- **Data colours:** a chart's lines take `series-1` to `series-10` in that order (#38bdf8, #a78bfa, #34d399, #fbbf24, #f87171, #f472b6, #22d3ee, #a3e635, #fb923c, #c084fc in default and dark; light takes each hue's 600 step — #0284c7, #7c3aed, #059669, #d97706, #dc2626, #db2777, #0891b2, #65a30d, #ea580c, #9333ea — so a line keeps 3:1 on white (1.4.11), and a dashboard line is drawn 1.5 to 2px wide); a value's state on a chart takes `state-ok` (`mark-healthy`), `state-warn` (`mark-warning`), `state-crit` (red-500) or `state-info` (`primary-bright`), and a colour that says nothing `neutral` (`slate-400`). The chat's charts read the series tokens, and a dashboard panel names these fifteen.
- **Literals:** a library that takes a colour value instead of a class (the xterm terminal theme, the three.js particles) uses the token's hex; SVG attributes and inline styles use the variable (`var(--color-slate-700)`).
- **Brand ground (#020617):** the navy of the pages before the console — sign-in, first setup, waiting for approval — the markup keeps `bg-[#020617]`, and `seed-auth` paints the chosen mode's ground over it.

## Typography

Inter, served with the app (`frontend/public/fonts/InterVariable.woff2`, SIL OFL 1.1 — the gateway's CSP allows fonts from `'self'` only). Korean text falls back to the system's Hangul font. Page titles (h1) in `.page-head` keep the `text-3xl` hook and render at 24px/32px, weight 700; standalone titles use the same values (the full-screen tools keep a smaller one) and h1 and h2 track at -0.02em, card titles `text-lg font-semibold`, body `text-sm`, form labels `.field-label` (`text-sm font-bold`). Labels are in sentence case: no all-caps, no widened letter spacing. Numbers that line up use `tabular-nums`. A dashboard stat panel's value is the one exception to the `stat` size: it grows with its box from 24px (font size from the box's width and height, the unit set small beside it), and goes below that, to 12px at the least, only where the whole value would not fit; a coloured value below 24px is two fifths ink, for small text's contrast.

English text is in sentence case: buttons, menu items, tabs, labels, column heads, card, section and window titles take a capital only on their first word and on names ("Add model", "Load logs", "Last seen", "Create PriorityClass from YAML"). Names keep their capitals: Kubernetes kinds as Kubernetes writes them where a label names objects of that kind ("Used by Pods", "Create PriorityClass"), while the plain word stays lowercase ("All namespaces"); products and projects (Kubeast, Helm, Prometheus, Grafana, OpenCost, Argo CD, Hubble Relay); acronyms (AI, API, YAML, RBAC, GPU); values Kubernetes writes (Running, Pending, the condition Ready); and the account levels and roles (Admin, Member, Read, Write). The name of a screen — a sidebar item and the title of its page (Cluster View, Resource Graph, AI Models, Audit Logs) — is a name too and keeps its capitals, as the docs write it; a sidebar group is not a screen ("Custom resources"). A drawer label is the key of its Korean entry in ko.json's `detail` block, so new English text for it moves that key too. The rule follows the Microsoft Writing Style Guide, Fluent 2 for the web and GitHub Primer; Apple's title case is for apps on Apple's platforms.

## Layout

A 3.6px spacing unit (`--spacing: 0.225rem`, a tenth under Tailwind's): cards pad 18px (`p-5`), sections sit 14.4–21.6px apart. What is a size and not a gap keeps 4px steps: icons, checkboxes and radios, 24px targets, the floating chat button, the sidebar's 256px, the narrow bar's 56px, switches, and the line heights `leading-4` and `leading-5` (`index.css`, `@theme` and the rules at its end; a box that must hold two lines of text gets its height in rem). A standalone table card removes its surrounding padding because its cells and footer already have their own. Screen-sized lists retain `useAdaptiveTable` and its row-by-row Fit measurement inside the table body, with `ListPager` below it. Styling does not replace that measurement or hide its filler rows. Advanced Search keeps its existing height measurement on the transparent parent and lets the bordered table shrink. The page structure is described in `CLAUDE.md`. Page-ending controls retain the shared space that keeps them clear of the floating chat button.

**Narrow window (under 1024px):** the sidebar folds and the page has the whole width (WCAG 2.2 SC 1.4.10 Reflow). A bar on top holds the button that opens the menu (`aria-expanded`, `aria-controls`, the name "Open menu"); the menu opens as a window over the page with a dim layer behind it, above the floating chat, and a visible "Close menu" button. Escape, the close button and a press of the dim layer close it, a link in it goes to its page and closes it (a press with a modifier key does not), another address (back, forward) or a cluster picked in it closes it, the focus moves into it, Tab stays inside it and the focus goes back to the button on close; the page behind and the layers beside it (drawer, module windows, floating chat) are inert, and the floating chat's shortcut does nothing while it is open. The bar's height is `--app-bar-h` on `<html>` (0 when there is no bar): a screen sized to the window subtracts it, and `scroll-padding-top` keeps what a link scrolls to below the bar (SC 2.4.11). Widening the window to 1024px or more lets the window go. A kiosk has neither bar nor button. The bar's button icon and boundary are held by `token-pairs.json` in every mode.

**Dashboard grid and panels (an exception to the card rules above):** a dashboard's panels sit on a 24-column grid with rows of 30px, 8px apart, and a panel pads its content 10.8px (`px-3`: header, body and notes), so a screen of charts keeps its density. The rest of a dashboard page (title, toolbar, variables) follows the page rules.

## Elevation & Depth

Flat. Depth comes from the ladder's steps (canvas → surface → raised) and a hairline border (`border-hairline`), not from shadows. Only what floats over the page — modals, the detail drawer, dropdowns, the floating chat — keeps a shadow to separate it.

## Shapes

Radius tokens come from SEED (`--radius-sm` to `--radius-2xl` are r1, r1_5, r2, r4, r5). Chips, segmented choices and row buttons (`.btn-row`) are pills; buttons, inputs, selects, menu items and list rows are 8px (`rounded-lg`); cards, boxes and callouts 16px (`rounded-xl`); menus and dialogs 20px (`rounded-2xl`). Sizes and gaps stay on the console's 3.6px spacing.

## Shared part classes

A screen takes a class of `ui-components.css` and writes no colour, radius or shadow of its own: `.btn` (`-primary`, `-secondary`, `-ghost`, `-danger`, `-small`, `-large`), `.btn-row` and `.btn-row-danger`, `.btn-icon`, `.field`, `.search-field`, `.seg`, `.tabs`, `.chip`, `.badge`, `.switch`, `.menu` and `.menu-item`, `.dialog`, `.side-panel`, `.hovercard`, `.tooltip`, `.callout`, `.list-row`, `.stat`, `.box`, `.tile`, `.choice-card`, `.link-button`, `.disclosure`, `.state`, `.progress`, `.editor-frame`, `.terminal-frame`. A selected state is read from `aria-selected`, `aria-checked`, `aria-pressed`, `aria-current` or `data-on`. One filled primary button to a screen. Every `title` is drawn as `.tooltip` (`components/TitleTooltip.tsx`), on hover and on keyboard focus.

## Components

- **Buttons:** a page header has at most one filled primary button (`.btn .btn-primary`), its main action; the rest, refresh and export among them, are secondary (`.btn .btn-secondary`, or `.btn-primary .seed-secondary`, which is drawn the same). Secondary buttons draw their boundary inside the box so they retain the same height as primary buttons and adjacent fields.
- **Cluster mark:** a cluster's color (red, amber, green, gray) is never alone: it comes with a label of 1 to 16 characters, shown beside the cluster's name (`ClusterMark`) and as a 3px band along the top of the page (`ClusterBand`). The color pairs are in `token-pairs.json` and held in every mode.
- **Sidebar:** group names in `text-xs font-semibold` sentence case; the open group's name is brighter. The selected item has a neutral raised surface, bold words, its icon in the accent and `aria-current="page"`.
- **Cards:** `.card` — surface, 16px corners, hairline, no shadow, no card inside a card (rows inside use dividers).
- **Badges:** `badge-success`, `badge-warning`, `badge-error` for state, `badge-info` in the sky accent, `badge-neutral` for a state that needs no attention. The count of access requests waiting for approval is a pill in `badge-surface-pending` with `badge-text-pending` text, the same on the sidebar's Access Requests item, the Access Requests Pending tab and User Management's Pending button.
- **Row buttons:** the small buttons on a card or a list row (a model card's Activate, Edit and Delete) are `.btn-row`, and the one that deletes `.btn-row-danger`; an icon-only one is as high as its neighbours.
- **Off:** an item that is off, such as a disabled model card, keeps its text at full strength and says so with its badge; it is not faded, which would take its text under the contrast the console keeps.
- **Counts:** a count no answer has given yet, or one that could not be read, shows `-`, not 0; an answer of nothing counts 0.
- **Charts:** the dashboard's status charts use horizontal rows with the state name, a flat bar and the actual count. The full row remains clickable, including a zero state. Other charts keep their data and interaction; no gradient fills, glow or animation; grid lines use the neutral ladder. A usage bar (CPU, memory, GPU, disk) is blue (`primary-bright`) in every mode, point colours too (it is a value, not emphasis), while normal and turns yellow/amber, then red, past its thresholds; its number stays grey until then.
- **Icons:** one tone (`slate-300`/`slate-400`); an icon is coloured only when it reports a state (a green Ready check, an amber warning).
- **Result notices:** `notice-text-*` roles name failure, success, waiting, empty data and supporting text; `notice-icon-*`, `notice-surface-*` and `notice-border-*` keep those uses separate. Drain state roles distinguish queued, active, completed, interrupted and failed. These aliases follow each mode's existing palette and do not change notice wording or lifetime.

## Interaction

- Keyboard focus uses a 2px `primary-400` outline, 2px outside the control, unless the control already has its own visible ring. Scroll menus and the log boxes that scroll inside a fixed height keep an inset ring.
- A list row that opens a drawer, and a row of a table inside the drawer that opens another object, takes the Tab order, opens on Enter or Space and shows the same `primary-400` as a 2px ring inside the row, which the list's scroll box does not cut; on its own focus a table row takes the text of its cells as its name (`aria-label`), so a screen reader reads what the row shows. The drawer's title takes the focus as it opens and as it moves to another object; Back gives it to the row that opens the object it left; as it closes the focus goes back to the row, or to the row's list when the row has gone, with the same inside ring.
- A page row that opens a window, shows its details or shows the results of its policy or namespace does the same; a row with nothing to open takes no Tab stop, and a row whose link or checkbox does what its click does leaves the keys to that control. A sortable column header holds a button: a click anywhere in the cell sorts, and the button takes the Tab order with the outside ring. The header the table is sorted by carries `aria-sort` (ascending or descending), the other sortable headers carry no `aria-sort`; a row's checkbox is named for the row.
- A filled button under white text is `.btn-primary` or `.btn-danger`, whose hover is a fill of its own; a hover never steps to a pale tint.
- Pressed buttons use a neutral 10% shade over their fill; text, borders and focus rings stay visible. Normal and hover colours stay the same.
- Buttons outside dense table rows have a transparent hit area of at least 24×24px. Close, back and floating chat controls use `hit-area-40` for at least 40×40px without enlarging the visible button. Keep adjacent hit areas apart; the drawer's 24px back and close buttons have an 18px gap (`gap-5`).
- Reduced motion removes console menu, disclosure, chevron and meter transitions and the movement of waiting indicators. The original AI welcome particles and sign-in scene stay unchanged.
- A Resource Graph box or traffic line with the keyboard focus opens on Enter what a press opens; Space keeps React Flow's selection. A line's panel opened with Enter takes the focus to its title. Closing a box's drawer or pod list, or a line's panel by Escape or its X, puts the focus back on it.
- The floating chat launcher stays 48×48px at bottom/right 21.6px and moves left of an open detail drawer at 1348px and above. It hides while scrolling down and returns immediately on upward scrolling or keyboard focus, or 500ms after scrolling stops. It stays visible near the bottom-right 110px corner, near the displaced launcher, while chat is open and when there is no scroll room. A scroll-hidden launcher remains keyboard reachable. Reduced motion removes its visibility transition.
- The open detail drawer keeps Tab inside it, as a window does; the floating chat beside it is reached with its shortcut (⌘/ or Ctrl+/).
- While the floating chat is open, its shortcut pressed outside it moves the focus to its input and leaves it open; only a press inside the chat closes it.

## Do's and Don'ts

- Do use `slate-*`, `primary-*` and `ink` classes; don't write a hex colour in a component.
- Do use `text-ink` for text on a surface and `text-white` only on a filled colour; check new screens in all eight mode values.
- Do keep text at 4.5:1 against its background (WCAG 2.2 1.4.3) and controls at 3:1 (1.4.11).
- Do colour a count only when it is a state; don't tint tiles for decoration.
- Don't add a second accent beside the point colour (cyan, indigo, purple, pink), gradients, glows, perspective floors or walls on charts, or rainbow icon chips.
- Don't use all-caps or tracked labels.
- Don't use sparkle icons or colour to say "AI"; the floating chat button and the AI pages are enough.
- Don't change the site's look along with the console or its colour mode.

## Design workflow source

The redesign workflow is adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The palette, action priorities and layout rules above are adapted for Kubeast.
