# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One League of Legends player (the author), on their own Windows PC. They use Riftclips in two situations:

- **Between games:** reviewing the match they just played, opening a kill or death on the timeline, saving or starring a clip, checking gold lead and K/D/A against their recent games.
- **In champ select:** a quick glance at both teams' picks, ranks and op.gg / onetricks.gg links before locking in.

They also browse a large back catalogue: thousands of matches and tens of thousands of clips imported from Outplayed, grouped by date, account, champion or mode.

## Product Purpose

Riftclips replaces Outplayed and the parts of Porofessor the user wants, without ads, Overwolf, or an in-game FPS cost. It records every League match automatically, marks kills, deaths, assists and objectives on the timeline, cuts clips, and shows in-game panels for gold difference and ranks. Success means the user never thinks about recording, and after a game can find any moment of any match in seconds.

## Positioning

A personal, local-only tool built around one game. It knows League's own data (Live Client API, League client, Data Dragon, Summoner Select par), so every match carries real game facts: queue, result, the ten players, ranks, mastery, lane gold, and the player's gold lead against par. Nothing is uploaded, shared or monetised.

## Operating Context

- A Tauri 2 desktop window (WebView2 on Windows), opened from the tray icon. It is created on demand and closed while playing.
- Usually a 1440p monitor, at a desk, often in a dim room right after a game.
- The library window and the in-game overlay are separate. This record covers the library window only (`app/ui`). The overlay is a native egui window.
- The instant replay window (`app/ui/replay.html`) shares the same look.

## Capabilities and Constraints

- **Pages:** Matches (match player with event timeline, stats, players table, gold and performance graphs, highlights), Champ select, Clips, Favorites, Settings. The sidebar holds a Recent list grouped by date, champion or mode, plus a calendar.
- **Stack:** plain HTML, CSS and JS with no build step (`index.html`, `app.js`, `style.css`). Fonts are self-hosted in `app/ui/fonts`. Icons are inline SVG.
- **Content:** game imagery comes from Riot (champion portraits, rank emblems, mastery crests) and from the user's own recordings (thumbnails, posters).
- **Settings:** the heading font is user-selectable, with 15 options.
- **Scale:** the library must stay fast with very large libraries.

## Brand Commitments

- The name is Riftclips.
- The user has said they dislike UI that feels "vibecoded" or AI-styled. Examples: coloured left borders, uppercase tracked labels, glass buttons.
- Win/loss, gains and losses use green and red.
- Visual direction (chosen in the redesign round): the category standard for a desktop gaming clip library, played straight and executed at full craft. The craft bar is Medal.tv (clip and video browsing), Linear (density, precision, quiet dark UI), Steam and Discord (familiar gamer desktop shell), and Mobalytics / op.gg (match-history data and win/loss colour).

## Evidence on Hand

- Real game data and the user's own footage, at runtime.
- Mock data for development: the scratchpad `mock.js`, which is not shipped.
- No testimonials, metrics or marketing claims exist, and none are needed.

## Product Principles

1. **The footage is the point.** Video and the moments in it lead; chrome recedes.
2. **Game facts, not decoration.** Every number shown is real and meaningful to a League player.
3. **Glanceable between games.** The most important things (result, K/D/A, key moments) read in a second.
4. **Scales to years of games.** Navigation, grouping and performance hold up with tens of thousands of clips.
5. **Never in the way of playing.** Nothing here runs, opens or costs anything during a game unless asked.
