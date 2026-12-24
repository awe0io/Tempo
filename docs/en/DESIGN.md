# Tempo design guidelines

Tempo is a quiet personal productivity app: capture in the inbox, plan today, focus with a pomodoro timer, and read RSS, with your own model helping out when you want it. This page is the single reference for how Tempo looks and behaves:

- its character and principles
- the visual foundations
- the components
- how each screen works
- how AI shows up
- the checklist to run before changing the UI

Values come from the code; each section says where.

Back to: [Documentation home](index.md) · [Product scope](PRODUCT.md) · [Architecture](ARCHITECTURE.md)

## In one line

**As calm and easy as an app that came with the phone.** Clear first, then beautiful. Use system controls rather than drawing our own. If it can take one step, don't make it two.

## Principles

1. **Native first.** The tab bar, top buttons, menus, switches, date pickers, and camera are system controls, so they pick up Liquid Glass on iOS 26 for free. Use the system itself; don't imitate how it looks.
2. **Local first, instant feedback.** Every action takes effect on the device and the screen changes at once. The network, sync, and AI never stand in the way of the basics.
3. **One main action per screen.** A screen has one primary way to add something. Secondary actions live in system menus or one level down.
4. **Hierarchy from size, weight, and space.** Color doesn't carry hierarchy, and features aren't told apart by colorful icons. The colored tiles in Settings are the one exception, following iOS Settings.
5. **Undo instead of confirm.** Delete and move take effect immediately, followed by a few seconds to undo. No confirmation dialogs.
6. **Changes save themselves.** Settings apply as they change, with no Save button. Unsaved input is saved on the way out of a page.
7. **AI assists; it doesn't take over.** AI content is marked with ✦ and can be turned off. When AI fails, it says so quietly in place and nothing else is affected.
8. **Motion only shows a change of state.** One animation follows one progress value, and scrolling and gestures never fight.

## Structure: native shell and content layer

The UI has two layers. Before a design change, decide which layer it belongs to, and so whether it can ship over the air or needs a new build.

| Native layer (SwiftUI, needs a new build) | Content layer (React Native, updates over the air) |
| --- | --- |
| Launch animation, bottom UITabBar, top Liquid Glass buttons, search, and menus | The Inbox, Today, Tools, and Settings screens |
| Pairing camera, system sheet presentation | Lists, forms, cards, charts, and copy |
| Widgets, Live Activity, Dynamic Island | In-page motion and gestures |
| Haptics, Keychain, data, and sync | Native actions through `tempo.perform` |

New native features are announced through `capabilities` in the snapshot. The content layer only shows the matching UI when the capability is there, so new JS arriving on an older build never shows a button that does nothing.

## Information architecture

- **Top level (tab bar):** Inbox, Today, Tools, Settings. Reorder them under Settings → Modules.
- **The tab bar shrinks while scrolling** (iOS 26 and later): a system `UITabBarController` that shrinks to a small capsule as a page scrolls down and grows back as it scrolls up. The runtime is still one React Native view, lying underneath and never moved between tabs: each tab is an empty, see-through page, the controller covers only a band along the bottom, and touches that miss the bar go through to the runtime. The system decides by the page's content scroll view, which the shell finds by shape: the largest vertical scroll view on screen.
- **The running timer hangs above the tab bar** (iOS 26 and later): while a timer runs or is paused, every page but the timer's own shows a glass strip above the bar with an icon, the phase, the time left and a pause / resume button. When the bar shrinks it joins the capsule's row and keeps only the icon, the time and the button. Tapping the rest of it opens the timer. Lists pad their bottom and the undo bar moves up by its height (capability `tabBar.timerAccessory`).
- **Tools:** Pomodoro and RSS. They open from the same grouped list as Settings, with live status on the right, such as "Focus in progress" or "12 unread".
- **Settings home** has three groups:
  - Sync, AI Assistant, Pomodoro
  - Appearance, Calendar, Modules
  - About

  Appearance is chosen from a menu right in its row, without a page of its own.

## Visual foundations

### Color

Source: `apps/ios-runtime/src/theme.ts`, matched on the native side by `apps/apple/Shared/Theme.swift`.

| Role | Light | Dark | Use |
| --- | --- | --- | --- |
| background | `#F2F2F7` | `#000000` | Page canvas, as in iOS Settings |
| surface | `#FFFFFF` | `#1C1C1E` | Cards, groups, lists |
| surfaceElevated | `#FFFFFF` | `#2C2C2E` | Raised cards, toasts in dark mode |
| surfaceMuted | `#DADADA` | `#282828` | Progress tracks, empty data, pressed states |
| text | `#0B0B0B` | `#E4E4E4` | Body and titles |
| secondary | `#535353` | `#A5A5A5` | Descriptions, group labels |
| tertiary | `#5C5C5C` | `#969696` | Placeholders, chart axes, the quietest text |
| separator | `#E7E7E8` | `#38383A` | Dividers |
| accent | `#007AFF` | `#0A84FF` | System blue: selection, primary buttons, progress |
| accentSoft | `#E5F1FF` | `#0B1D33` | Selected filter chips, tinted backgrounds |
| success | `#34C759` | `#30D158` | Done, connected, switches |
| warning | `#FF9500` | `#FF9F0A` | Only fixed icon colors such as the streak flame and the star; never a state |
| danger | `#FF3B30` | `#FF453A` | Delete, overdue, errors |

States and values change color only to red, blue or green: red for trouble, failure or danger, blue for a reminder, waiting or work in progress ("Not set up", "Ready to restart"), green for working or done. Unknown and off are neutral gray.

Settings tiles use system colors with a white glyph, as a 28pt square with 7pt corners:
- blue `#007AFF`, green `#34C759`, indigo `#5856D6`, orange `#FF9500`
- red `#FF3B30`, gray `#8E8E93`, teal `#30B0C7`, purple `#AF52DE`

Charts show intensity with the accent at 28% / 50% / 75% / 100% opacity, never a second hue. Text contrast is checked by `tests/grouped-theme.test.mjs`.

### Type

System fonts only (PingFang for Chinese). Sizes come from the system ladder, with at most three weights in one block:

| Size | Weight | Use |
| --- | --- | --- |
| 34 | Bold | Top-level large titles (native) |
| 26 | Bold | Headline numbers in statistics, such as today's focus or the week's total |
| 24 | Bold | Feature page header titles (AI Assistant), tile values |
| 22 | Bold | Sheet titles |
| 20 | Bold | Task group titles (the day, Overdue, Completed) |
| 17 | Regular | Row titles, forms, body |
| 15 | Regular / Semibold | Secondary body, article summaries, the brief |
| 13 | Regular / Medium | Settings group labels, descriptions, footers |
| 12 / 11 | Regular | Chart axes, weekdays, legends |

Times and numbers always use tabular figures, so a running timer doesn't jitter.

### Spacing, layout, and corners

- Spacing is based on 4: 4 / 8 / 12 / 16 / 20 / 28.
- Grouped cards follow iOS Settings:
  - a 16pt side inset, 20pt content inset, and 53pt rows
  - 1pt separators inset 20pt at both ends, starting at 60pt in rows with a tile
- Corner tokens: 10 (small controls), 16 (medium), 24 (stat tiles), 26 (cards and inputs), and capsule (buttons, chips, status). Don't invent another radius for the same level.
- Tap targets are at least 44×44pt; small icon buttons extend theirs with `hitSlop`.

### Icons

- SF Symbols throughout. Monochrome glyphs follow the text color and use the accent for emphasis.
- Colored tiles appear only in navigation lists like Settings and Tools.
- **✦ (sparkles) means AI:** AI-written content, AI actions, and the AI settings entry. Don't use it for anything else.

### Materials

- Liquid Glass is for navigation and floating controls only: the tab bar, top buttons, the close and torch buttons on the pairing camera, and its hint card.
- Before iOS 26 these fall back to a single `ultraThinMaterial` layer, never a second layer on top.
- Content (lists, cards, forms) sits on stable solid surfaces. No glass inside glass.

## Components

Content-layer components live in `apps/ios-runtime/src/components`:

| Component | Use |
| --- | --- |
| `Screen` / `NativeChromeGap` | Page container; leaves room for the native top buttons and holds the page title |
| `Section` + `Row` + `Divider` | Grouped cards and rows, with a trailing value, switch, or chevron |
| `GroupedNavigationRow` | A navigation row with a colored tile, shared by Settings and Tools |
| `ToggleRow` | A title with a switch, green when on |
| `Button` | Capsule button, never full width and always centred: a small capsule on a page (34pt tall, 15pt text), a regular one for a sheet's one submit button (`PrimaryButton`, 44pt tall, about 220pt wide). Either `filled` (accent) or `tinted` (18% accent). While the Promise from `onPress` is pending it shows a spinner and is disabled |
| `Pill` | Quick choices such as date and priority; selected uses accentSoft with accent text |
| `NativeMenuPicker` | A system menu picker that **replaces segmented controls** for single choices such as appearance, provider, and timer length |
| `Sheet` | Bottom sheet sized by snap points, for example 72% / 94% |
| `EmptyState` | The system's own `ContentUnavailableView` (the view Notes and Reminders use for an empty list): a large gray system symbol with nothing behind it, one line of title, one line suggesting the next step; when that step is one tap (new task, add feed, refresh, show all, show completed), one system button a size down under it (regular size, 15pt text, a glass capsule on iOS 26, bordered before). It sits a third of the way down the free space. Inside cards, a compact version: a smaller gray symbol and two lines, no button. Every empty page's symbol, copy and button live in one table, `src/emptyStates.ts`, and screens pick theirs by kind through `EmptyPage` |
| `ProgressRing` | Progress ring. The timer's version has the "beat" dot shared with the app icon; statistics use a thin ring with a rounded end |
| Form row | Label on the left, the value edited in place on the right (model and key in AI settings), as in iOS Settings |
| Trailing value | "Label … Value ›", such as "AI Assistant  Ready ›" on the Settings home |

**Avoid:**
- Segmented controls for single choices in Settings; use a menu. The one place a system segmented control stays is the mode switch at the top of a page (Pomodoro / Stopwatch).
- Text buttons with no boundary. A button has a capsule background, or the whole row is tappable.
- Two stacked choices of different sizes, or both equally heavy. The main one is filled (or glass), the other tinted with the accent, and both are the same size (`tempoChoiceLabel()` in the native shell).
- Two large side-by-side buttons for "Save" and "Save & Test". Save as values change, and add a "Test Connection" row.

## Screens

### Today

- **Title:**
  - "Today" on the current day, and "Yesterday" or "Tomorrow" next to it.
  - Other days read like "Wed, Dec 9".
  - Year and month while the calendar is open.
- **The calendar folds into the title.** The shell draws the title as a capsule of Liquid Glass (Today, Yesterday, Tomorrow, or the date and weekday). Tap it and the capsule morphs into a pane of glass holding the month (the glass carries a little of the card color, so the days read over a busy list), over the tasks, which stay where they are under a light dim (16% black) while the top buttons fade. The month shows only the weeks it needs, with other months' days left blank. Swipe or use the arrows to change months; tap the month title, push the pane up, or touch the tasks (tap or drag) to fold it. Picking a day folds it too. The glass and the month inside move separately: the glass morphs on the panel spring, the month's title takes the place of "Today" and changes in place, and the weekdays and days fade down in a beat behind (growing slightly); on folding, the days fade out quickly while the glass starts shrinking back to the capsule at the same moment, with no pause, so they never show outside a pane still growing or shrinking. No blur: blurring a month of days while the glass morphs drops frames. While it is open VoiceOver reads only the calendar. Before iOS 26 the capsule and pane are material, the pane with a hairline edge and a shadow, and it grows out of the title.
- **Order:**
  1. That day's open tasks
  2. Overdue (Today only, titled in red)
  3. Completed, at the bottom
- **Completing:** a ticked task holds its place for about 0.65 seconds, then sinks to Completed. It has its own native haptic, which respects the haptics setting.
- **Swipes:**
  - Swipe left to delete. An undo bar appears at the bottom and disappears after about 3.8 seconds.
  - Swipe right to move a task to tomorrow. Overdue and inbox tasks move to today.
- **Daily brief:** with AI on, a card at the top sums up the day in a few lines. See "How AI shows up" below.
- **New and edit:**
  - A bottom sheet with title, notes, date shortcuts (none / today / tomorrow / next week), the system date picker, and priority.
  - The ✦ button in the title field turns one sentence into a title, a date, and a priority.

### Inbox

Undated tasks live here. New tasks start without a date. It works like Today, without the calendar or the overdue group.

### Pomodoro

- The ring is the center of the page, with the accent beat dot at its leading edge. A narrow Pomodoro / Stopwatch switch sits above it.
- The buttons are the system's Liquid Glass buttons (bordered system buttons before iOS 26). Idle shows one blue Start Focus capsule (Start Break between sessions). Once started, the capsule narrows to Pause / Resume and a round Stop button slides in on its left.
- Below, a Today card shows sessions against the goal, today's time, and a progress bar. Tapping it opens the statistics.
- **Statistics** read from now to all time:
  1. Today: a goal ring and today's time.
  2. This week: bars with a goal line, compared with the same days last week. Days that met the goal are solid; others are translucent.
  3. Four tiles: streak, all time, longest session, completion rate.
  4. A 16-week heatmap.
  5. The hours of the day focus usually starts.
  6. Recent sessions, including those stopped early.

  With no history at all, only the Today card and an empty state show. The numbers come from `focusStats.ts`, which has unit tests.

### RSS

- One compact row of filter chips at the top: all, unread, starred, folders, feeds. It scrolls sideways from edge to edge of the screen, never cut off at the cards' inset. Unselected chips are white like the cards; the selected one is light blue with blue text.
- Each article is one row: feed and time, the title (bold with a blue dot while unread), and two lines of summary. With AI list summaries on, the summary becomes a ✦ one-line summary.
- The reader opens in a sheet, puts the text first and closes by pulling it down: its header holds only the article's own actions (star, read, Safari, share), no close button. The "✦ AI Summary" and "✦ Translate Article" buttons show only once AI is set up. Web mode hides the site's navigation and footer.
- **Manage Feeds:** from the top-right menu, or by tapping the "N sources · N folders ›" line at the top of the list, a sheet lists the feeds by folder, each row ending in a ⋯ menu (move to folder, delete feed). The ⋯ beside a folder's title renames or deletes it (its feeds stay); New Folder sits at the top right. The last group imports and exports OPML through the system file picker and share sheet, with the result or the error in its footer. An import adds the feeds without checking each one first, then refreshes them all once; a feed that fails shows the error in its row.

### Settings

- **Sync:** a small Scan to Pair capsule with one line of help in a card, then the current connection (server, device name, status), the auto-sync switch, and a small Sync Now capsule.
- **AI Assistant**, top to bottom:
  1. The header is one plain white row, as in iOS Settings: "Status" on the left and the state at its end ("Ready · DeepSeek · model" in green, "Not set up" or "Pair a sync server first" in blue), with one line on what it does in the group's footer. No big card tinted with the state's color. The navigation bar already says "AI Assistant", so no title is repeated and there is no icon tile.
  2. Runs Automatically: switches for the daily brief and RSS list summaries.
  3. Model: provider menu, model, key, and a Test Connection row.
  4. Advanced: the summary prompt, folded away.
  5. A privacy footer.
- **Pomodoro:** menus for the focus, short break and long break lengths, the daily goal and the long break interval; a second group holds the Sound When Done switch.
- **Haptics:** a switch on the Settings home page; off, the whole app stops vibrating.
- **Calendar:** switches for what to show.
- **Modules:** drag to reorder the tab bar.
- **Developer Tools** (long-press or four-tap Settings in the tab bar):
  - The header is the same Status row as AI Assistant: the title "Developer Tools" above it on the left (a sheet has no navigation bar), the OTA state at the row's end, the version and source in the footer.
  - Below it are three groups: OTA Updates, Sync and Local Data.
  - The progress bar appears only while an update downloads or after one fails.
  - It has no close button: swipe down to close it. The page doesn't bounce at the top, so a pull down goes to the sheet, which follows the finger as the pairing scanner does.

### Pairing camera

- The camera fills the sheet, and the navigation bar hides while scanning.
- Close is top left and the torch top right, both round Liquid Glass buttons. A lit torch tints its glass and turns the glyph yellow.
- A rounded viewfinder in the middle, with the area outside dimmed and white corner brackets. Only codes inside it are read.
- A valid code turns the viewfinder blue with a success haptic. An invalid one shows the reason on the bottom card with a warning haptic.
- The glass hint card at the bottom says where the code comes from and that it lasts 5 minutes.

## How AI shows up

AI does three things, each where the user is already looking, with no separate "AI screen":

| Feature | Where | How |
| --- | --- | --- |
| Daily brief | A card at the top of Today | Written once a day and cached; refresh from the card's corner. Hidden on a day with no tasks |
| One-sentence tasks | The ✦ button in a new task's title field | Only runs when tapped. Fills in the form for the user to adjust; dropped if the sentence changed while waiting |
| RSS list summaries | The summary line of an article row | Only for unread articles that stay on screen, at most 8 a batch; articles with no text are skipped |

Task planning lives under AI Assistant in Today's menu, and article summaries and translation in the reader. The rules:

- **Mark it:** AI text carries a ✦ in the accent color; a pending ✦ is muted.
- **Let people choose:** features that run on their own (the brief, list summaries) each have a switch in AI settings. Features that only run on request don't need one.
- **Fail quietly:** a background AI call that fails says so in its card or under its button, never with an app-wide toast. An outdated server is reported as "update the server".
- **Keep cost down:** cache results, only work on what the user can see, never batch a whole list unasked.
- **Privacy:** AI only reads what it was asked to work on. In direct mode the key is kept in the Keychain.

## Motion and haptics

- **Durations:** light feedback 85–150ms; standard transitions about 220ms; emphasized transitions 360ms.
- **Defined once:** the runtime's motion lives in `src/motion.ts`, the shell's in `TempoMotion` (Theme.swift), by role:
  - Controls answering a touch (a check, a pressed row): the snappy spring (stiffness 390 / damping 27).
  - Arriving and settling back (the undo banner, a released drag): standard (330 / 28).
  - Panels: gentle (240 / 26). The native calendar opens and folds with SwiftUI `.bouncy(0.42)`, its month fading in 0.06s behind on `.smooth(0.3)` and out on `.easeOut(0.12)` as the glass starts folding, pages with `.snappy(0.28)`, and the top controls change shape with `.smooth(0.28)`.
- **On the UI thread:** only transforms and opacity move; no width or height animates frame by frame. Gestures that follow the finger (swiping a task, dragging to reorder, pulling the undo banner down) use Gesture Handler with Reanimated, so the finger, the snap back and the fly-off are all worked out on the UI thread and JS only hears when an action threshold is crossed and when the finger lets go; other animations use the native driver. Progress bars slide a full-length fill in from the left, and the timer ring is all rotations.
- **List changes:** added and removed rows fade while the rest slide into place on a soft spring, as system lists do.
- **Checking off:** the circle pops (0.76 → 1), the row waits 0.65s, then sinks.
- **Timer ring:** each second's step sweeps on through that second, so the ring moves continuously; a new phase or a reset eases there over 360ms.
- **Reduce Motion:** every spring becomes a 150–200ms ease with no bounce or travel; the calendar capsule and pane cross-fade instead of morphing, months cross-fade, list changes only fade, the check doesn't pop, and the ring jumps straight to its value.
- **The dim on back covers the whole page:** when a Tools or Settings page slides in or out, the page underneath dims as in the system, and the dim reaches the top of the screen, status bar strip included. So the runtime is drawn under the status bar and each page leaves the status bar's height at its top itself (`NativeChromeGap` uses `useChromeTopInset()`). The shell's glass controls and tab bar are outside the runtime and don't dim. Settings has a navigation bar both pages share, which, as in the system, stays undimmed with the status bar above it, so the Settings stack still starts at the safe area and its title stays level with the other tabs'.
- **One progress source:** in second-level Tools and Settings pages, the tab bar fades with the back gesture's progress, and the top buttons follow the page's actual progress.
- **Haptics:**
  - Selection for choices.
  - A dedicated haptic for completing a task.
  - Success and warning for pairing scans.
  - All respect the haptics setting.
- No looping decoration.

## States and feedback

- **Loading:** keep the page skeleton, never flash a blank page. Buttons spin in place while they wait.
- **Empty:** one icon, one line saying it's empty, one line suggesting what to do; when that is a single tap, put the button right there instead of sending people elsewhere. No search results and an empty filter are worded apart, and a search's title names what was searched for ("No Results for “xx”"). A day (or an inbox) whose tasks are all done, with done tasks hidden, says it is all done and offers Show Completed, never "Nothing Planned". When RSS filters leave no articles, the page says the filter is empty and offers Show All (keeping the search) even while searching, rather than blaming the search. Past days don't offer New Task.
- **Errors:**
  - When an action the user started fails, show a toast at the top. It goes away after about 4.8 seconds, or tap to dismiss.
  - Background work reports failures in place.
  - Toasts stay clear of the tab bar and add buttons.
- **Offline:** edits apply on the device immediately. Sync status only stands out when it fails or when the user looks.

## System surfaces

- **Widgets:** Today's Tasks, Focus Status, and Today Overview, in Home and Lock Screen sizes. They only read the App Group snapshot and deep-link back into the app for edits.
- **Live Activity and Dynamic Island** (modelled on the system timer):
  - Compact: a progress ring around the phase symbol on the left (a pause glyph while paused), the time left on the right. Minimal is the ring alone.
  - Expanded and Lock Screen: two round buttons on the left, pause/resume and stop, which act in the app without opening it; the phase name over a large clock on the right; the phase's progress bar and "Today 2/4 · 2 to go" underneath.
  - While paused the buttons keep the phase color and only the clock and progress turn gray. When a countdown has ended and waits for the app to move on, the buttons give way to a full ring.
  - Colors match the app: focus in accent blue, breaks in green.

## Copy

- Chinese first, with English kept in step (`i18n.ts` and the native `Localizable.strings`). Address the user as "you".
- Short sentences that say what to do next. No exclamation marks or emoji.
- Relative dates (today / yesterday / tomorrow, "3 hours ago"). Durations read "1 hr 15 min", shortened to "32.5 hr" in tiles.
- Buttons are verbs: "Scan to Pair", "Test Connection", "Generate Plan".

## Accessibility

- Icon-only buttons need an `accessibilityLabel`. Progress components declare the `progressbar` role and value.
- Selected, expanded, and busy states reach VoiceOver through `accessibilityState`.
- Charts must be readable: every bar and heatmap cell has a date and duration label.
- Both appearances pass the contrast tests. Long strings and English never cut off key information.

## Review checklist

Before and after changing the UI:

1. Colors, type sizes, corners, and spacing come from the tokens above, not a new set.
2. No segmented controls in Settings, no boundary-less buttons, no duplicate titles, no glass inside glass.
3. One main action per screen. Anything that needs saving saves as it changes.
4. AI content carries ✦, automatic AI features can be switched off, and failures stay in place.
5. New native features are checked through `capabilities`, so an older build receiving an OTA never shows a dead entry.
6. Nothing is cut off in light or dark, Chinese or English, long lists, or small screens.
7. Each animation follows one progress value, and gestures don't conflict.
8. README screenshots are generated by CI in the simulator, never replaced by hand.
