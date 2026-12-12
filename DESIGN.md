---
name: Riftclips
description: A quiet, dense, dark desktop library for one player's League of Legends matches and clips.
colors:
  accent: "#6170f5"
  accent-hover: "#7481f7"
  accent-text: "#a3abff"
  accent-soft: "rgba(97, 112, 245, .16)"
  win-green: "#3fcf8e"
  loss-red: "#f2596b"
  win-green-soft: "rgba(63, 207, 142, .13)"
  loss-red-soft: "rgba(242, 89, 107, .13)"
  gold: "#e8b34b"
  assist-cyan: "#4fc1d6"
  rail: "#0b0c0f"
  ground: "#0e0f13"
  surface-1: "#15171c"
  surface-2: "#1c1f26"
  surface-3: "#252932"
  hairline: "#22252c"
  hairline-strong: "#30343d"
  text: "#e8eaee"
  text-dim: "#9aa0ab"
  text-faint: "#6c727d"
typography:
  display:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 650
    letterSpacing: "-0.01em"
  stat:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.01em"
    fontFeature: "\"tnum\""
  body:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"cv11\", \"ss01\""
  body-sm:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  card-title:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
  control:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 550
    lineHeight: "20px"
  label:
    fontFamily: "Inter, Segoe UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
rounded:
  xs: "5px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  button:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  button-hover:
    backgroundColor: "{colors.surface-3}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.md}"
    padding: "6px 8px"
  button-ghost-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  input:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
  segmented:
    backgroundColor: "{colors.surface-1}"
    rounded: "{rounded.md}"
    padding: "3px"
  segmented-option-active:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "3px 10px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.text-faint}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  chip-on:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  card:
    backgroundColor: "{colors.surface-1}"
    rounded: "{rounded.lg}"
    padding: "14px 16px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
  nav-item-active:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  result-win:
    backgroundColor: "{colors.win-green-soft}"
    textColor: "{colors.win-green}"
    rounded: "{rounded.xs}"
    height: "20px"
    padding: "0 7px"
  result-loss:
    backgroundColor: "{colors.loss-red-soft}"
    textColor: "{colors.loss-red}"
    rounded: "{rounded.xs}"
    height: "20px"
    padding: "0 7px"
  menu:
    backgroundColor: "{colors.surface-2}"
    rounded: "{rounded.lg}"
    padding: "4px"
---

# Design System: Riftclips

## Overview

**Creative North Star: "The Quiet Console"**

The Riftclips library window is the category standard for a dark desktop gaming clip library, played straight and finished carefully. It sits where Medal.tv's clip browsing, Linear's density and precision, the familiar Steam and Discord desktop shell, and Mobalytics-style match data overlap. The chrome is a neutral, cool, near-black console that steps back so the footage and the game facts can lead. Nothing in it is ornamental: surfaces are separated by small tonal steps and 1px hairlines, and color shows up only when it carries meaning.

The window is dense and meant for a 1440p monitor in a dim room. A fixed 240px left rail holds the brand, five navigation items with counts, and the Recent list. The main area shows one match at a time: a header row, a contained 16:9 player, the moment timeline directly under it, and then cards of stats, graphs, players and highlights. Type is a single workhorse sans (Inter) with tabular numerals wherever numbers line up. Controls have 8px corners and panels have 10px corners.

Explicitly refused: glow, glassmorphism, monospaced numerals, full-bleed poster heroes with controls floating over footage, cards nested inside cards, colored accent stripes on the edges of panels, and uppercase letter-spaced labels.

**Key Characteristics:**
- Neutral cool-dark ground with three surface steps above it, separated by 1px hairlines.
- One blue accent for action, selection and progress. It is never used as decoration.
- Green and red mean win/loss and gain/loss. Gold means gold, objectives and favorites.
- Inter throughout, with tabular numerals for every aligned figure.
- Flat at rest. Shadows appear only on layers that float (menus, modals, toasts).
- Footage is always contained in a framed 16:9 player, never bled behind the chrome.

## Colors

A neutral, slightly cool charcoal palette with a single blurple-blue voice and a small set of meaning-bound game colors.

### Primary
- **Rift Blue** (accent): the primary button fill, playback and import progress fills, timeline selection handles, the checkbox and range control tint, focus rings, the selected-clip ring, and the logo mark. Hover lifts to **Rift Blue Lift** (accent-hover).
- **Rift Blue Text** (accent-text): the accent at text weight for dark ground: the active nav icon, the selected-range readout, and link hover.
- **Rift Blue Wash** (accent-soft): a 16% tint used for "this is you / this is selected". It marks the player's own row in the players table, the player's own seat in champ select, the timeline selection range, text selection, and the update pill.

### Secondary
- **Win Green** (win-green) and **Loss Red** (loss-red): results and deltas only. They appear on result badges, gold-lead and KPI deltas, kill and death event markers, the gold-difference graph (green above zero, red below), calendar days tinted by result, and the ally and enemy team headings in champ select. Their 13% washes (win-green-soft, loss-red-soft) are the fills behind result badges and delta pills.
- Loss Red has one more conventional job: the red **live/recording** signal (the pulsing recording dot, the live match dot, the "LIVE" champ select tag).

### Tertiary
- **Objective Gold** (gold): gold in the game sense, and the "kept" state. It colors objective event markers, starred favorites (card stars and timeline stars), the clip range currently playing on the timeline, and the in-game status dot. It is never a general warning or highlight color.
- **Assist Cyan** (assist-cyan): only the assist event marker on the timeline and in the moments ledger.

Rank tier names use Riot's own tier colors (Iron to Challenger) as data, not as system colors. They are scoped to the rank text and are not reused anywhere else.

### Neutral
- **Rail Black** (rail): the left navigation rail, one step darker than the ground.
- **Console Ground** (ground): the window background. It is also the fill of text inputs and selects, which read as recessed.
- **Surface 1** (surface-1): cards, the calendar, the segmented control track, and the hover state of rail rows.
- **Surface 2** (surface-2): default buttons, the active nav item, the selected Recent row, menus and toasts, and active chips.
- **Surface 3** (surface-3): button hover, the active segmented option, timeline and progress tracks, and champion portrait placeholders.
- **Hairline** (hairline): every 1px structural line, including the rail edge, card borders, row dividers, and dividers between stats.
- **Hairline Strong** (hairline-strong): control borders, menu and modal borders, and the separator between teams in the players table.
- **Text** (text), **Text Dim** (text-dim), **Text Faint** (text-faint): a three-step text ladder for primary content, secondary metadata and labels, and counts, hints and axis ticks.

Video and posters always sit on pure black (#000) inside the player frame. That is the footage's own ground, not a surface step.

### Named Rules
**The One Voice Rule.** Rift Blue means "act here" or "this is selected". If an element is neither actionable nor selected, it does not get the accent, not even as a tint.

**The Meaning-Bound Color Rule.** Green and red appear only where a result or a signed delta is being reported, and gold appears only for gold, objectives and favorites. A new surface that wants color for emphasis uses weight or the text ladder instead.

## Typography

**Display Font:** Inter by default, with a user-selectable alternate (see below), falling back to Segoe UI and system-ui
**Body Font:** Inter (self-hosted variable font, 100 to 900), with Segoe UI and system-ui as fallbacks
**Label/Mono Font:** none. Labels use Inter, and numerals use Inter's tabular figures.

**Character:** One neutral, precise sans that does every job. Hierarchy comes from size and in-between weights (550, 600, 650, 700) rather than from a second family. Inter's character variants `cv11` and `ss01` are on globally.

### Hierarchy
- **Display** (700, 26px, line height 1.15, -0.02em): the champion name in the match header and the player's own pick in champ select (24px there). One per view.
- **Headline** (700, 22px, -0.015em): page titles (All clips, Settings, Champ select).
- **Title** (650, 16px, -0.01em): foldable section headings under the player, and modal titles.
- **Stat** (650, 20 to 22px, -0.01em, tabular): header stat strip values, KPI values and lane-vs-par figures. The header strip uses 20px and the KPIs use 22px.
- **Body** (400, 14px/1.45): the base text. Table rows and rail nav items run slightly smaller, at 13.5px.
- **Body Small** (400, 13px): match metadata, time readouts and notes.
- **Card Title** (600, 13px): card headings. These are not affected by the heading font setting.
- **Control** (550, 13px, 20px line): buttons, segmented options and chips (chips use 12px).
- **Label** (500, 12px, sentence case): stat captions, table headers, counts and Recent day headers, in Text Dim or Text Faint. Axis ticks and calendar cells drop to 11.5px or 10.5px.

### Heading font (supported variation)
Settings, under Appearance, offers a **Heading font** with Inter as the default and 15 alternates: Barlow Semi Condensed, Oswald, Saira Semi Condensed, Rajdhani, Chakra Petch, Archivo Narrow, Manrope, Exo 2, Titillium Web, Kanit, Bricolage Grotesque, Schibsted Grotesk, Red Hat Display, IBM Plex Sans Condensed, and Fraunces. Each one is self-hosted as a single weight.

The setting applies only to the heading tier: the wordmark, the match header champion name, page titles, section headings, and the champ select pick name. Body, controls, card titles and all numerals stay Inter. Each alternate has its own weight, tracking and size multiplier (from 0.969x for Manrope to 1.188x for Rajdhani), which normalizes its optical size to Inter's. Choosing a font previews it immediately, Save keeps it, and leaving Settings without saving reverts it. Every alternate falls back to Inter.

### Named Rules
**The Tabular Figures Rule.** Any number that sits in a column, a strip, a count or a clock uses tabular numerals (`tnum`), set in Inter, never in a monospaced face.

**The Heading-Tier-Only Rule.** The user's heading font replaces the heading tier and nothing else. Never let it reach stats, tables, controls or body copy, and give every new alternate a weight, tracking and size calibration against Inter.

## Layout

The window is a two-column grid: a fixed **240px rail** and a fluid main area. Each view scrolls on its own, and the window itself never scrolls.

- **Rail:** 16px top and 12px side padding. Navigation rows stack with 1px gaps, followed by a Recent header with a calendar toggle, a three-way segmented Group-by (Date, Champion, Mode), an optional month calendar, and the scrolling Recent list grouped under day, champion or mode headers. A status line at the bottom is separated by a hairline.
- **Match view:** centered up to **1600px**, with 22px top and 32px side padding. The header row runs portrait (56px), title and meta, then the stat strip pushed right, then actions. The player is a contained 16:9 frame whose width is capped by the viewport height so the timeline always stays in view. Below it, a 20px gap leads into a vertical stack of sections with 16px gaps. Paired cards use a **1.15fr / 1fr** two-column grid.
- **Pages** (Clips, Champ select, Settings) use 24px top and 32px side padding and a page head with 20px below. Settings is a single 780px column with a sticky save bar.
- **Clip grids:** auto-fill columns at least **232px** wide, with 16px row gaps and 14px column gaps.
- **Rhythm:** a 4px base (4, 8, 12, 16, 24, 32). Controls pad 6px by 12px, cards 14px by 16px, and table rows 7px by 10px.
- **Responsive:** below **1250px** the paired cards stack to one column and the stat strip tightens. Below **1050px** the match header wraps, and the stat strip drops to its own line under the title. **Large mode** hides the rail, the header and everything under the player, so the player and timeline fill the window.

## Elevation & Depth

The system is flat and tonal. Depth at rest comes from stepping up the surfaces (rail, then ground, then surfaces 1 to 3) and from 1px hairlines, not from shadows. A single shadow token exists, and only layers that float above the page use it: the actions menu, modals, toasts, and the clip pill over the player. Modals add a 70% near-black scrim with no blur.

### Shadow Vocabulary
- **Float** (`box-shadow: 0 12px 32px rgba(0, 0, 0, .45), 0 2px 6px rgba(0, 0, 0, .3)`): menus, modals, toasts, and the clip pill over the player only.
- **Cutout ring** (`box-shadow: 0 0 0 2px <ground>`): timeline event markers and selection handles, which punch a ground-colored ring so they read cleanly over the track.
- **Inset hairline** (`box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .05)`, rising to .18 on hover): clip thumbnails, which have no border.

### Named Rules
**The Flat-At-Rest Rule.** Anything that sits in the page flow is flat. Only an element that hovers above the page (a menu, dialog, toast or overlay pill) casts the Float shadow. Nothing glows.

## Shapes

Corners are gentle and set by role. **Controls** (buttons, inputs, selects, nav rows, Recent rows) use 8px. **Panels** (cards, the player frame, clip thumbnails, menus, toasts, the calendar) use 10px. Inner elements one size down, such as segmented options, menu items and table-row highlights, use 6px. Small status shapes (result badges, delta pills, event marker squares, calendar days) use 5px. Chips and filter toggles are full pills, and avatars in lists are circles. Modals are the one 12px exception.

Borders are always 1px: Hairline for structure and Hairline Strong for controls and floating layers. Champion portraits are zoomed to 112% inside their frame to crop Riot's built-in border. Tracks (timeline and progress) are 6px tall with 3px rounded ends.

## Components

### Buttons
Quiet and solid, in the manner of a Linear or Discord desktop control.
- **Shape:** gently rounded (8px), 1px Hairline Strong border, 13px text at weight 550 on a 20px line, an optional 15px inline SVG icon with a 7px gap.
- **Default:** Surface 2 fill with Text. Hover steps to Surface 3.
- **Primary:** Rift Blue fill, white text, weight 600, no visible border. Hover moves to Rift Blue Lift. Use one primary per region at most (Play, Save, Make a clip).
- **Ghost:** transparent with Text Dim. Hover brings Text on Surface 2. Used for icon toggles and low-priority actions.
- **Danger:** looks like a default button and shows Loss Red text only on hover.
- **Focus:** a 2px Rift Blue outline at a 1px offset on every interactive element. **Disabled:** 45% opacity.
- **Motion:** background, border and color change over 120ms.

### Segmented control
A Surface 1 track with a 1px Hairline border, 3px padding, and 6px options inside an 8px track. Inactive options are Text Dim. The active option sits on Surface 3 in Text. It is used for the clip filter and the Recent Group-by.

### Chips
Full pills with a Hairline Strong border, transparent at rest, 12px text in Text Faint with a tabular count. The **on** state fills with Surface 2 and Text. These are the timeline event filters (Kills, Deaths, Objectives and so on).

### Cards
- **Corner Style:** 10px.
- **Background:** Surface 1 on the Console Ground.
- **Shadow Strategy:** none (see Flat-At-Rest).
- **Border:** 1px Hairline.
- **Internal Padding:** 14px by 16px, with a 13px/600 heading row and an optional right-aligned dim aside.
- Cards never nest. Inside a card, groups are split by hairline row dividers or by vertical hairlines between stat columns.

### Inputs / Fields
- **Style:** recessed Console Ground fill, a 1px Hairline Strong border, 8px corners, and 6px by 10px padding. Hover brightens the border slightly.
- **Focus:** a 2px Rift Blue outline. Checkboxes and ranges are tinted with the accent color.
- **Settings fields** are full-width rows (label and hint on the left, control on the right) divided by Hairlines. Advanced options fold behind a "›" disclosure.

### Navigation
- **Rail items:** transparent rows in Text Dim, 13.5px at weight 500, with a 16px icon and a tabular count right-aligned in Text Faint. Hover shows Surface 1. **Active** is Surface 2 with Text, and the icon turns Rift Blue Text. There is no edge stripe.
- **Recent rows:** a 32px champion portrait, then the champion name (600) over a Text Faint subline, then a right-aligned tabular K/D/A with a green or red W/L letter. Hover shows Surface 1 and selected shows Surface 2. Day headers use 12px/600 Text Dim with a faint count.

### Result badge and delta pill
Compact 20px tags with 5px corners and 12px text at weight 650. A win shows Win Green on its 13% wash and a loss shows Loss Red on its wash. A neutral badge (queue, remake) uses Surface 3 and Text. Delta pills in the moments ledger follow the same rule at weight 600.

### Match header stat strip
Right-aligned tabular values (20px/650) over 12px Text Dim captions, separated by 1px vertical Hairlines with 18px padding on each side. The same pattern appears inside cards as KPI columns (22px values) and as lane-vs-par columns.

### Moment timeline (signature)
A 6px Surface 3 track under the player. The played portion fills in Rift Blue and a 2px white playhead marks the position. Event markers are 20px squares with 5px corners: Win Green for kills, Loss Red for deaths, Assist Cyan for assists, Gold for objectives, and a muted rose for enemy events. Each marker has a cutout ring and lifts 2px on hover. Saved clips show as faint white ranges, and the clip currently playing shows as a gold range with a gold inset line. A clip being cut appears as a Rift Blue Wash range with 10px by 26px accent handles. Small stars under the track toggle favorites in gold. When only the clips survive without the full recording, the track turns into faint diagonal hatching and only the clip ranges stay solid.

### Clip card
A borderless 16:9 thumbnail with 10px corners and an inset hairline that brightens on hover. The duration chip sits bottom-right (black 75%, tabular) and an event badge sits top-left. A round 28px star sits top-right, turning gold when on. Title (13.5px/600) and dim metadata sit below the image, not over it. Secondary actions fade in on hover or focus. A selected card gets a 2px Rift Blue ring.

### Menu, modal, toast, tooltip
- **Menus and toasts:** Surface 2, a Hairline Strong border, 10px corners and the Float shadow. Menu items are 6px rows. Error toasts tint the border and text toward Loss Red.
- **Modals:** Surface 1 with 12px corners on a 70% scrim.
- **Tooltips:** near-black, with 6px corners and tabular 12.5px text.

## Do's and Don'ts

### Do:
- **Do** separate regions with the surface ladder (rail #0b0c0f, ground #0e0f13, then surfaces 1 to 3) and 1px Hairlines before reaching for anything else.
- **Do** keep Rift Blue (#6170f5) for primary actions, selection, focus and progress. Use Rift Blue Wash to mark "you" and "selected".
- **Do** report results and signed deltas in Win Green (#3fcf8e) and Loss Red (#f2596b) on their 13% washes.
- **Do** set every aligned number in Inter with tabular numerals.
- **Do** use 8px corners on controls and 10px corners on panels. Use 6px for items inside them and 5px for small status tags.
- **Do** keep footage inside the contained 16:9 player, with the timeline directly under it and actions in the header row, not on the video.
- **Do** calibrate any new heading font option with its own weight, tracking and size multiplier against Inter, and keep it to the heading tier.

### Don't:
- **Don't** add glow, colored shadows, neon, or `backdrop-filter` glass. Floating layers use the single neutral Float shadow, and in-flow surfaces use none.
- **Don't** use a monospaced face for numbers.
- **Don't** put a colored stripe on the edge of a card, row or nav item. Neutral vertical Hairlines between stat columns are fine.
- **Don't** set labels in uppercase with letter-spacing. Captions are sentence case at 12px in Text Dim.
- **Don't** nest cards inside cards.
- **Don't** float buttons over footage in a full-bleed poster hero.
- **Don't** use green, red or gold for emphasis, warnings or decoration unrelated to results, gains, gold, objectives or favorites.
