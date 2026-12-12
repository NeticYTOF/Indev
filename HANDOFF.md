# IndEV UI Redesign — Handoff

> **Status at time of writing:** the redesign is implemented, visually verified on
> desktop + mobile, and the full automated test suite passes (172/172 Playwright,
> 762/762 unit tests for web+server, TypeScript clean for web+server).
> **Nothing is committed yet.** Working tree on branch `main` has 23 modified
> files, 2 new CSS files, and an untracked `TEMP/` scratch directory.
> This document is the complete record: why the redesign exists, what the design
> idea is, what was changed file-by-file, how to run/verify it, what still needs
> doing, and which skills/libraries to use for the next pass.

---

## 1. Why this work exists (the original request)

The user (Netic) submitted IndEV to Hack Club and got reviewer feedback along the
lines of: *"Even if you just polish this project you can make it good and
acceptable… Hopefully you will get accepted if you polish it."* The core complaint
from reviewers: the UI looked like raw, generic AI output — especially the colour
combination and theme itself.

The instruction for this redesign:

- Completely redo the UI and make it look better.
- Use <https://github.com/jeremy341/nishiki-ai> as a **reference only** — borrow
  its design thinking (calm paper surfaces, hairlines, serif/timetable restraint,
  "one thing at a time"), **do not copy its UI** (no koi, no chat layout).
- Look at reviewer feedback and make it look **as polished and as non-AI as
  possible**.
- Use UI skills and component libraries aggressively; do not cut corners on UI
  or UX ("un-AI-ify" it).
- First a **plan**, then implementation. (Plan was presented in-thread.)
- Later additions: example "short trip" chips must actually fill in the
  locations when clicked; fluid, animated, interactive feel (not image-heavy);
  rigorous testing; use subagents if useful.

Reference screenshot analysed: Nishiki's home screen — warm cream ground
(`#F2EDE3`-ish), hairline sidebar, monospace micro-labels
("angeheftet", "projekte"), serif greeting ("Guten Tag, Jeremy."), pixel-knit
koi illustrations, a dotted orb, and a single muted vermilion accent.
Nishiki's own `DESIGN.md` principles that were worth stealing (the thinking,
not the look):

- Quiet by default: space, hairlines, no animation but fades, on reading/planning
  screens. Personality/playfulness is quarantined to one place.
- Main controls within thumb reach at the bottom on phones; nothing important in
  the top corners on mobile.
- A strict material/type system written down in one file; when a screen and the
  doc disagree, you fix one of them deliberately.

---

## 2. The design idea — "Roadbook"

### 2.1 Concept

**Indian highway wayfinding meets a dense transit timetable.** A modern NH-48
green gantry sign, a toll receipt, and a Swiss rail departure board turned into
one product surface. The planner/results rail is a **route docket** (roadbook):
destination-led header, a timetable strip of facts, then a charging-stop
timeline — not a dashboard of rounded stat cards.

This deliberately rejects the previous look ("Milestone": AMOLED true-black,
highway-yellow cap, dot-matrix numerals — impressive but dark/neon-adjacent and
read as "raw AI theme") and also rejects the first redesign draft
("Atlas Paper": warm cream paper + vermilion, too close to Nishiki's cream and
too editorial). The final direction was settled while writing the Google Stitch
master prompt (see §9): **cool concrete, one road-sign green, square corners,
Overpass signage type.**

### 2.2 Why it reads as "not AI-generated"

- A functional identity borrowed from real-world systems (highway signs, rail
  timetables, toll receipts) instead of startup-dashboard tropes.
- Square corners everywhere (2px max on controls, 0 on panels). No glass, no
  gradients, no glows, no bento grids, no pill badges on every label, no icon
  above every heading.
- Type does the hierarchy work: size, weight, tabular numerals, hairlines.
- Colour is used semantically only: green = route/selected/arrival-good,
  amber = warning, red = error.
- Copy is plain and operational ("2 charging stops", "NH48 · 415 km",
  "Arrive with 64%"). Banned words: seamless, effortless, revolutionary,
  AI-powered journey.
- Motion is physical and restrained (see §5), never bouncy.

### 2.3 Palette (exact tokens)

Light — "paper" theme (default):

| Token | Value | Use |
|---|---|---|
| `--paper` (ground) | `#EEF1EC` | cool concrete app ground |
| `--paper-2` (sheet) | `#F8FAF7` | panels, popups, inputs |
| `--paper-3` | `#E7EBE4`-ish (see atlas.css) | subtle fills, hover |
| `--ink` | `#121713` | primary text |
| `--ink-2` | secondary ink | body secondary |
| `--ink-3` | `#66736A` | muted labels (rgb 102,115,106) |
| `--ink-4` | `#8A9A8E`-ish | faintest meta |
| `--line` / `--line-strong` | hairlines `#CDD5CE` family | borders, rules |
| `--accent` (road-sign green) | `#0B5D3F` | route, selected, primary actions, destination tag |
| warning amber | `#946200` | degraded/warn banners |
| error | `#B3261E` | errors, destructive |

Dark — "night" theme (same sheet under a lamp):

- Ground `#101512`, sheet `#161D18`, text `#EDF2EC`, green `#63D6A3` family
  (exact values in `apps/web/src/ui/atlas.css` `:root` / `html[data-theme='night']`
  and mirrored into Basecoat tokens in `apps/web/src/ui/theme.css`).

**Hard constraints:** no cream/beige/warm paper, no serif display type, no
purple/blue gradients, no neon, no glow shadows, no text below 9px.

### 2.4 Typography

- **Overpass** (`@fontsource-variable/overpass`, installed this session) for
  everything — a Highway Gothic / DIN-descended signage sans. Headings 600–700,
  sentence case, tight tracking (`-0.015em` to `-0.025em` on big type).
- Geist Mono is kept for micro-labels/kbd/technical bits from the Basecoat kit,
  but the product voice is Overpass.
- Tabular numerals (`font-variant-numeric: tabular-nums`) on data, times, prices.
- Uppercase 9–10px labels (600 weight, ~0.08–0.1em tracking) **only** for real
  data labels and table heads — never as decoration above every section.
- Body 13.5px, line-height 1.5.

### 2.5 Shape, spacing, layout

- 8px spacing system; rhythm 8/16/24/32/48.
- Corners: 2px max on inputs/buttons/tags; large panels and sheets square (0).
- 1px hairlines for structure; one 2px top rule on the trip-strip (timetable).
- One soft shadow only (`--shadow-2`) on floating map layers/popups.
- Desktop: full-bleed map; 440–448px left planning rail ("the docket"), 1px
  right border, no shadow; floating controls top-right (status pill, theme
  toggle, Saved trips).
- Mobile (≤720px): map on top, bottom sheet with drag handle; peek state shows
  header + route fields above the map; sticky "Plan route" action bar at the
  sheet bottom (thumb reach); ≥44px targets; 16px input text to stop iOS zoom.

### 2.6 Map & markers

- Muted cool basemap from OpenFreeMap **positron** style, with a fallback chain
  (see §4.3). No POI clutter added.
- Route: solid road-sign green line with white casing; it draws itself
  A→B on load (stroke-dashoffset, `rb-draw`).
- Origin "A": square black tag, white letter. Destination "B": square green
  tag, white letter. Charging stops: white/green square numbered tags with a
  slow ping ring for live status.
- Hovering a stop row in the timeline highlights its map marker and vice versa.
- Map padding accounts for the rail/sheet so the route centres in the *visible*
  map area.

### 2.7 Imagery policy (functional only)

- Vehicle picker/form: small transparent-cutout photo of the selected EV
  (existing Wikimedia-sourced photos in `apps/web/public`), shown small and
  technical with its licence credit line — never a hero image.
- Stop detail: real charger photos where data provides them; otherwise none.
- Saved trips: route thumbnails/map crops, not stock road photos.
- No stock smiling people, no lifestyle imagery, no oversized illustration.

---

## 3. Screen-by-screen design spec (what each screen is supposed to be)

1. **Desktop — plan (empty):** left rail: IndEV wordmark + route glyph, one-line
   intro ("The quickest charger-to-charger route, planned around your real
   range."), two-row route plate (FROM A / TO B with dashed spine + swap),
   "Short trips" corridor chips as a dense text list, vehicle selector with
   small car cutout + credit, current-charge segmented battery bar + stepper,
   full-width black/green "Plan route →". Top-right: mock/live status pill,
   paper/night toggle, Saved trips.
2. **Desktop — search active:** suggestion panel anchored under the field,
   square, 1px border; keyboard-highlighted row gets pale-green fill + green
   left rule; plain hint text. No modal, no scrim.
3. **Desktop — vehicle picker:** right-side sheet, searchable grouped list;
   selected row has 2px green left rule.
4. **Desktop — planning progress:** form collapses to a one-line summary;
   a live progress ledger ("Checking NH48 corridor", "12 of 38 chargers
   checked", elapsed, Cancel) instead of a spinner; route draws progressively.
5. **Desktop — route result:** destination-led head (small muted origin →
   arrow, large destination, vehicle/range line, quiet "← change route"),
   six-cell timetable trip-strip (total time, distance, charging stops,
   charging time, est. cost, arrival charge in green), Save button, quiet text
   actions (Animated export · Journey itinerary · Print), Google Maps links,
   inline battery chart (no card), charging-stop timeline with square numbered
   nodes, SoC bars, tariff, ratings, evidence disclosures.
6. **Desktop — stop detail:** right sheet over the map; "STOP 1 OF 2", station
   name, photos (if any), arrive/leave SoC bars, charge time, connectors,
   price, last-used, directions, Revalidate; prev/next footer.
7. **Desktop — saved trips:** right drawer, square, search + compact filters;
   trips as **ledger rows** (thumbnail, destination-led name, meta line, date,
   provenance) — not cards. Empty state: slim photo band + plain sentence.
8. **Desktop — compare:** two routes on map (green solid vs graphite dashed),
   aligned two-column ledger, tiny green tick only where a value genuinely wins.
9. **AI planning drawer:** a settings form that writes a route — plain-language
   input, structured controls, provider/key section. No robot, no sparkles, no
   chat bubbles.
10. **Mobile — plan / result / stop detail:** as §2.5; sticky actions; sheet
    snaps peek/open; map stays visible and interactive.
11. **Print:** A4, white, thin black rules, summary table + stop-by-stop
    itinerary, provenance footer; readable in pure black & white.

The full Google Stitch master prompt that encodes all of this is summarised in
§9 (paste-ready version was delivered in-thread; regenerate from §3 + §2 if the
thread is gone).

---

## 4. Implementation

### 4.1 CSS architecture (important — read before editing)

Load order in `apps/web/src/main.ts` (later files win at equal specificity):

1. `src/ui/theme.css` — Basecoat (shadcn/ui primitives, no React) compiled by
   Tailwind v4. Only Tailwind's *theme* layer is imported; its preflight reset
   and utility scanning are off, so app layout CSS is untouched. Defines the
   shadcn token names (`--background`, `--primary`, …) for **both** themes:
   paper = road-sign green primary `#0B5D3F`; night = `#E87952`-family primary
   mirroring the old token set. Button/input/select overrides live here.
2. `src/styles.css` — the legacy app stylesheet (~76KB). Still loaded; much of
   it is overridden downstream. **Do not delete blindly** — some selectors are
   still only styled here.
3. `src/ai-settings.css`, `src/stop-sheet.css`, `src/ui/charge-chart.css`,
   `src/fx/*.css` (planning/results/ambient/drawer/calm/alive effects),
   `src/delight.css` — feature CSS.
4. `src/ui/atlas.css` — **new** (~93KB). Token definitions for paper/night
   (`--paper`, `--ink-*`, `--line-*`, `--accent`, `--good/--warn/--bad`…),
   fonts, and most component styling written during this redesign.
5. `src/ui/roadbook.css` — **new** (~53KB, 2,240 lines). "The product surface
   proper": loaded last, unlayered, deliberately the last word on every
   component. Contains the final visual decisions, entrance animations, the
   mobile sheet rules, print rules, and §16 "Review pass" corrections appended
   at the end (destination-led head, brand-mark colour, vehicle cutout
   transparency, sheet-dismiss border fix, and the `.route-fields` z-index fix
   described in §6).

> ⚠️ Known tech debt: `atlas.css` + `roadbook.css` + `styles.css` overlap a lot.
> Consolidation is TODO-7 in §7. When fixing a visual bug, check computed style
> first (see dbg scripts) — the winning rule is often not the one you expect,
> and Basecoat's generated sheet (`src/ui/generated/basecoat-vega.css`) is
> unlayered with attribute selectors like `.btn[data-variant='outline']`
> (specificity 0,2,0) that beat single-class app rules (0,1,0).

### 4.2 Files changed (working tree, uncommitted)

New files:

- `apps/web/src/ui/atlas.css` — tokens + component layer for the new look.
- `apps/web/src/ui/roadbook.css` — final surface layer (see above).

Modified (product code):

- `apps/web/index.html` — light-first `data-theme="paper"`, warm-neutral
  `theme-color` (`#EEF1EC`, matching `--paper`), new favicon (stone with
  green cap), removed the old boot/loader splash, added the **theme toggle**
  button (dot + "paper"/"night" label) in the top cluster, inline pre-paint
  script restoring `localStorage.indev-theme` to avoid a flash.
- `apps/web/package.json` / `package-lock.json` — added
  `@fontsource/newsreader` (first pass, now unused — candidate for removal) and
  `@fontsource-variable/overpass` (the actual product font).
- `apps/web/src/ui/theme.css` — rewritten tokens (see §4.1.1); radius `0.375rem`.
- `apps/web/src/ui/charge-chart.css` — chart restyled to square/routebook look.
- `apps/web/src/main.ts` — imports the new CSS files in the order above; theme
  toggle wiring; map style-swap registration; sheet behaviour hooks.
- `apps/web/src/map.ts` — style fallback chain with timeout
  (positron → liberty → CARTO positron), `registerStyleSwap` so route layers
  reinstall after `setStyle`, square A/B/stop markers, leg pills placed by
  chainage (`pointAtDistance`), draw-in animation helpers.
- `apps/web/src/planner.ts` — planner form markup (head with route glyph,
  route plate with A/B tags + spine + swap, **quick-route chips that now
  actually pick origin/destination places** — see §4.4), vehicle/soc rows.
- `apps/web/src/plan-panel.ts` — results markup (destination-led head:
  `.origin` / `.arrow` / `.destination` spans, trip-strip cells, actions).
- `apps/web/src/trips.ts` — saved-trips drawer restyled as ledger rows.
- `apps/web/src/delight.ts` — small delight/motion hooks adjusted.
- `apps/web/src/styles.css` — targeted removals/overrides so old rules stop
  fighting the new layers.
- `apps/server/src/app.ts` — **mock-mode fix (this session):** mock charging
  stations now interpolate along the mock route between the *requested*
  origin→destination by `chainageKm / 415.2`, so markers sit on the drawn line
  for any pair (previously fixed near Rajasthan regardless of route).
  `mockStationView(id, name, chainageKm, origin?, destination?)`; the
  station-search mock (`mockStation`) keeps the old fixed line.

Modified (tests — selector/colour updates for the new design):

- `apps/web/test/browser/autocomplete.spec.ts` — **today:** palette literals
  updated to the Roadbook tokens: muted colour `rgb(102,115,106)` (#66736A),
  popup bg `rgb(248,250,246)` (#F8FAF7), hover bg `rgb(227,232,225)` (#E3E8E1).
- `ai-byok.spec.ts`, `job-progress.spec.ts`, `map-readiness.spec.ts`,
  `planner-malformed-response.spec.ts`, `saved-return-trip.spec.ts`,
  `saved-state-delete.spec.ts`, `station-revalidation.spec.ts`,
  `station-scalar-boundaries.spec.ts`, `stop-details.spec.ts` — small selector
  updates from the earlier redesign passes (`.qr-chip` no longer matches with
  text filter the old way, map-ready polling, etc.). Review these diffs before
  committing; they are part of the redesign, not opportunistic edits.

Untracked scratch (do not commit):

- `TEMP/` — Playwright screenshot/debug scripts and PNGs from this work:
  `shot1.mjs` (desktop metrics), `shot2.mjs`, `shot3/shot4.mjs` (desktop
  results flow → `r3-results.png`), `shotm.mjs` (mobile → `m1.png`, `m2.png`),
  `dbg*.mjs` (computed-style probes), `audit*.mjs`, `dev-stack*.log`,
  `pw-*.log`. Delete or gitignore before committing.

### 4.3 Map style behaviour

`apps/web/src/map.ts` tries styles in order and arms a timeout per style
("style did not load in time; switching to fallback N" in console):

1. `https://tiles.openfreemap.org/styles/positron`
2. `https://tiles.openfreemap.org/styles/liberty`
3. `https://basemaps.cartocdn.com/gl/positron-gl-style/style.json`

Verified from PowerShell/curl: positron style JSON returns 200. Inside
Playwright's Chromium the fetch sometimes fails with status 0
(`AJAXError: Failed to fetch (0)`) — the fallback chain absorbs it and tests
still pass, but if you touch this code, keep the timeout generous (15s was
measured as too eager once) and never block rendering on it.

### 4.4 The "short trips" chips actually work now

User requirement: *"when u click on the examples it actually puts the
locations."* `planner.ts` quick-route chips (`.qr-chip[data-route]`) now run
the real place-pick path for both fields (geocode → select), so clicking
"Delhi → Jaipur" fills From=`Delhi, India`, To=`Jaipur, Rajasthan, India`
with picked places (not just text), enabling Plan. Verified by script:
`shot4.mjs` prints both values and reaches `.plan-results`.

### 4.5 Theme toggle

Top-right cluster: status pill, theme button (coloured dot + label
"paper"/"night"), Saved trips. Choice persists in
`localStorage["indev-theme"]`; `index.html` restores it pre-paint and sets
`<html class="dark" data-theme="night">` for night. Both themes are fully
tokenised (atlas.css :root blocks + theme.css Basecoat tokens).

---

## 5. Motion system (fluid, but not showy)

From the final Stitch prompt and the CSS (`roadbook.css` §13 + keyframes):

- Standard UI: 160–220ms, `cubic-bezier(0.22, 1, 0.36, 1)`. Panels 280–320ms.
  Map camera 600–800ms. Animate `opacity`/`transform` only.
- Entrance: `rb-settle` (opacity 0→1, translateY 6px→0) staggered
  0/40/80/120/150/190ms across planner blocks; results blocks stagger similarly.
  **Warning:** `both` fill + transform creates stacking contexts — this caused
  a real bug (§6). Prefer transitions over keyframe entrances for new work.
- Route line draws in (`rb-draw`, dashoffset). Stop markers pop in sequence
  (~90ms apart, scale 1.15 max, no overshoot — CSS var `--delay` set in
  `makeStop`).
- Suggestion popup: 150ms fade/rise; highlighted row background 120ms.
- Buttons: press `scale(0.985)` 90ms, release 160ms.
- Numbers: NumberFlow odometer roll 280ms (`charge-chart.ts` readout).
- Battery chart: line draws 800ms; scrub crosshair/dot with 90–140ms fades.
- Stop row ↔ marker hover linking (120ms ring/scale).
- Sheets/drawers: transform+opacity 220–420ms (`--ease-drawer`); mobile sheet
  drag follows the finger (`--drag-y`), snaps on release.
- Live-status ping: slow ring (`rb-ping`, 2.4s) — the only infinite animation,
  and only where something is genuinely live.
- `prefers-reduced-motion`: near-instant durations, no transforms, no chart
  draw; also `html.reduce-motion` class path in chart CSS. **Every new
  animation must be added to the reduced-motion block.**

---

## 6. Bugs found & fixed during this work (don't reintroduce)

1. **Destination suggestions unclickable (stacking trap).** The destination
   popup opened *under* the "Short trips" row: `.route-fields` and
   `.quick-routes` both run `rb-settle ... both`; the animation's fill keeps a
   stacking context on `.route-fields`, trapping the popup's z-index inside it,
   while the later sibling `.quick-routes` painted above. Playwright reported
   *"qr-label subtree intercepts pointer events"* and the autocomplete test
   timed out. **Fix (roadbook.css §16):**
   `.route-fields { position: relative; z-index: 60; }`. Verified: destination
   option click lands and fills the field.
2. **Sheet-dismiss rendered as an outlined square button.** Basecoat's
   `.btn[data-variant='outline']` (0,2,0, unlayered generated sheet) beat
   `.sheet-dismiss` (0,1,0). **Fix:** `.btn.sheet-dismiss { border: 0; … }`
   (roadbook.css §16). Verified via computed style (`border: 0px none …`).
3. **Mock stop markers off-route / wrong state.** Mock stations had fixed
   Rajasthan coordinates for every route. **Fix:** interpolate by chainage
   between requested endpoints (§4.2, `app.ts`). Markers now sit on the line;
   stop 2 at 405/415km naturally sits next to B.
4. **Brace imbalance in roadbook.css** (open=359 close=360) caused Vite 500s
   mid-development. If CSS suddenly 500s, count braces per file first.
5. **Test colour literals** were tied to the old palette; updated to Roadbook
   tokens (§4.2). If you change `--paper-2`/`--ink-3`/`--secondary`, update
   `autocomplete.spec.ts` lines 93–97 in the same commit.
6. **RAM starvation masquerading as test failures.** With dev-stack + Playwright
   stack + MCP relays running together (machine has ~15.6GB, was down to
   ~1.9GB free), browser tests time out en masse and `tsc -p tsconfig.browser`
   OOMs ("Zone Allocation failed"). Running the same tests alone: autocomplete
   went from 3 failed/1.1m to **7 passed in 15.9s**. Always kill the dev stack
   before running Playwright (see §8).

---

## 7. What still needs to be done (prioritised)

1. **Commit the redesign.** Review per-file diffs first (especially the 9 test
   specs), delete `TEMP/` or gitignore it, remove unused
   `@fontsource/newsreader` if truly unused, and write a commit that explains
   the Roadbook concept. Branch is `main`; consider a feature branch + PR given
   the size (23 files, +910/−584, +2 new CSS files ~146KB).
2. **Night-theme visual QA.** Paper theme was screenshot-verified; night was
   tokenised and unit-covered but deserves a fresh desktop+mobile screenshot
   pass (attribution bar, map style swap, marker legibility on dark basemap).
3. **Remaining screens QA pass:** stop-detail sheet, saved-trips drawer,
   compare view, AI drawer, vehicle picker — screenshot each in paper+night,
   desktop+mobile, using the anti-slop audit (§10). Several were styled but
   not all were eyeballed after the final roadbook layer.
4. **Mobile brand mark.** The A→B route glyph next to "IndEV." is thin and
   reads as stray dots at small size. Either redraw it chunkier (filled nodes,
   2px spine) or drop it and keep the wordmark alone. (`planner.ts:92` markup,
   roadbook.css `.brand-mark`.)
5. **Battery chart last segment.** Mock plan: stop 2 leaves at 81% at 405km,
   arrives 64% at 415km — the line's final 10km drop looks like a hook.
   It's truthful to mock data (totals 415.2km/64% are pinned in
   `apps/server/test/app.test.ts:861`, don't change blindly). Options: adjust
   mock `leaveSocPct`/chainages *and* the pinned expectations together, or add
   chart end-padding so the segment reads less abruptly.
6. **Journey print pagination.** During the earlier session this spec failed on
   a 3px print overflow (a `nowrap` "Unknown" battery value:
   scrollWidth 1283 vs clientWidth 1280). In the final full run it **passed**
   (172/172) — but the underlying fragility (nowrap strong values in print
   battery rows) is worth a defensive fix before it flakes again.
7. **CSS consolidation.** `styles.css` (76KB legacy) + `atlas.css` (93KB) +
   `roadbook.css` (53KB) overlap heavily. Plan: move still-needed legacy rules
   into atlas/roadbook, delete dead selectors, keep import order
   theme → styles → features → atlas → roadbook until the end. Verify with the
   full Playwright suite after each deletion batch; screenshot before/after.
8. **Playwright map-tile fetch.** Chromium in tests gets `Failed to fetch (0)`
   for tiles.openfreemap.org while curl/PowerShell and headed Chromium succeed.
   Fallbacks absorb it; investigate only if it starts breaking tests (check
   proxy/env first — do not "fix" by mocking the map away).
9. **Full-repo checks before submit:** `npm run typecheck` (includes
   `typecheck:browser` — run it alone, machine RAM permitting),
   `npm test` (full vitest). Baseline note: 3 pre-existing failures on this
   Windows machine in `packages/core` (symlink EPERM in
   `checked-id-history.test.ts` / `store-lock.test.ts`) — environment issue,
   not redesign regressions; the other 1,473 tests passed at baseline.
10. **Resubmit to Hack Club** with a short "what changed" note naming the
    redesign (Roadbook: highway-signage × timetable), the working example
    trips, and before/after screenshots. The reviewer literally invited a
    polish-only resubmission.

---

## 8. How to run & verify

```sh
# Full dev stack (mock server :8787 + vite :5173), credential-free
npm run dev:stack
# → ready line: "READY dev-stack: web http://localhost:5173 (mock server :8787)"
```

Windows gotcha: killing leftover node stacks —

```powershell
Get-CimInstance Win32_Process -Filter "name='node.exe'" |
  Where-Object { $_.CommandLine -match 'dev-stack|vite.js serve|apps/server/src/index' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

**Do not run dev-stack and Playwright at the same time** (RAM → timeouts/OOM).

```sh
# Unit tests (web+server subset used during this work: 762 passed)
npx vitest run apps/web/test apps/server/test --maxWorkers=2

# Browser tests — Playwright spins its own stack on :5174/:8788
# (scripts/ui-verify.mjs). Kill your dev-stack first!
npx playwright test --reporter=line
# Final result this session: 172 passed (7.8m)

# Typecheck (run alone; comfy RAM needed for the browser tsconfig)
npx tsc -p apps/web --noEmit && npx tsc -p apps/server --noEmit
npm run typecheck
```

Screenshot/debug scripts (in `TEMP/`, recreate if cleaned):

- `TEMP/shot4.mjs` — desktop: click first short-trip chip → Plan → wait for
  `.trip-strip` → `TEMP/r3-results.png`. Uses
  `chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] })`
  — needed for MapLibre to render headless on this machine.
- `TEMP/shotm.mjs` — mobile 390×844 (isMobile, DSF 2) → `m1.png`/`m2.png`.
- `TEMP/dbg2/dbg3.mjs` — computed-style probes (sheet-dismiss border,
  suggestion colours, destination-click interception). Pattern: launch,
  goto localhost:5173, `page.evaluate(() => getComputedStyle(el)…)`, print.
- `TEMP/shot1.mjs` — geometry metrics (panel/fields/button boxes, font, bg).

Manual smoke checklist (2 minutes): load → click two short-trip chips →
type a place, ArrowDown/Enter picks it → Plan route → results head + strip +
chart + stops → hover a stop row (marker rings) → click marker (sheet opens)
→ Saved trips drawer → theme toggle both ways → mobile: sheet peek/drag,
sticky Plan bar, no horizontal overflow at 390px.

---

## 9. Appendix — Google Stitch master prompt (summary of the delivered version)

The user asked for one master prompt to feed Google Stitch to generate the UI.
The delivered prompt (in-thread) encodes §2–§3 verbatim plus a motion system
(§5) and hard negative constraints. If regenerating it, paste in this structure:

- **Product:** IndEV, EV road-trip planner for India (live map + charger-aware
  routing + stop detail + saved trips + compare). Map is the product; one
  primary action per screen; real Indian place/road/charger names; no lorem.
- **Direction:** NH-48 green gantry sign × toll receipt × Swiss departure
  board. Operational, calm, legible. Never a startup landing page.
- **System:** exact palette/type/shape/layout tokens from §2. Desktop 440px
  rail + full-bleed map; mobile map-top + draggable sheet (30/70/95% snaps).
- **Map:** muted cool basemap; 4px green route, 2px white casing; square A/B
  tags; numbered stop tags; row↔marker hover linking.
- **Imagery:** functional only (car cutouts, charger photos, map thumbnails).
- **Motion:** the §5 system, including reduced-motion behaviour.
- **Screens:** the 13 screens in §3, desktop + mobile + print.
- **States:** empty/loading/success/degraded/offline/malformed/no-saved-trips;
  inline errors with a concrete next action; every disabled control explains
  why; visible focus; ≥44px mobile targets.
- **Negative prompt:** no cream/beige, no serif display, no gradients/neon/
  glassmorphism, no bento/stat-card dashboard, no pill badges everywhere, no
  sparkles/robots/chat bubbles, no fake charts, no stock lifestyle photos, no
  centred hero, no 6–7px text, no "seamless/effortless/revolutionary" copy.

Reference board given to Stitch (principles only, not layouts): Citymapper
route screen, SBB Mobile design system, MUTCD guide-sign manual, NYCTA
Graphics Standards Manual, real NH gantry-sign and Tata Power/Statiq forecourt
photos.

---

## 10. Skills & libraries — what's installed and how to use each next

### Component libraries / tech actually in the app

| Thing | Role | Notes |
|---|---|---|
| Basecoat CSS (`basecoat-css`) | shadcn/ui-style primitives without React | Buttons/inputs/selects/textarea/kbd/badge/progress via `ui/theme.css`; token names `--primary` etc. Its generated sheet is unlayered — mind specificity (§6.2). |
| Tailwind v4 (`@tailwindcss/vite`) | theme layer only | Preflight/utilities **off** by design; don't turn them on without auditing every stylesheet. |
| MapLibre GL | map + custom markers/layers | Style fallback chain in `map.ts`; worker asset handled explicitly for Vite. |
| d3-scale / d3-shape | battery chart (`charge-chart.ts`) | Bklit-style scrubbing chart, hand-rolled (Bklit is React-only). |
| number-flow | rolling numeric readouts | 280ms odometer transitions. |
| Overpass Variable | product typeface | Highway-gothic feel; tabular nums via CSS. |
| Geist Sans/Mono, Newsreader, Bricolage, Doto, Inter (fontsource) | legacy/experiments | Doto was the old dot-matrix numerals; Newsreader was the serif first-pass — both now candidates for removal. |

### Agent skills installed globally (via `npx skills add -g`) and their job in the next pass

Design-direction skills:

- `anthropics/skills@frontend-design` — overall direction/taste; re-read before
  any new screen.
- `github/awesome-copilot@anti-ui-slop` (+ `uizze/uizze@anti-ui-slop`,
  `uizze.sh@ui-taste` equivalents already present) — **run its audit/polish
  references on every screen**; this is the main "un-AI-ify" checklist:
  ground it in real product screens, kill generic dashboard tropes, enforce
  required states.
- `nextlevelbuilder/ui-ux-pro-max-skill@ui-ux-pro-max` — searchable data
  (styles/palettes/typography/UX rules). Usage:
  `python ~/.agents/skills/ui-ux-pro-max/scripts/search.py "<query>" --design-system`
  (also `--domain ux|typography|color|chart|stack`). Its generic "electric cyan"
  palette suggestion was **rejected** this session in favour of road-sign green
  — treat output as input to argue with, not gospel. Hard-won rules to keep:
  map keyboard nav on, drag alternatives for WCAG 2.2, `dvh` over `vh`,
  ≥4.5:1 text contrast, visible focus, reduced-motion.
- `designed-by-ai/skills@design-mobile-apps` — mobile sheet/thumb-reach patterns.
- `LemonFace0309/charles-skills@charles-design-laws` — 20 UX laws; use as the
  review rubric for the planner→result→save flow (proximity, recognition over
  recall, peak-end, etc.).
- `uxpilot-ai/frontend-design-skill@ui-design` — spec-first design workflow.
- `nextlevelbuilder/...@design-system` — token architecture discipline for the
  CSS consolidation (TODO-7).

Craft skills (apply per-surface):

- `jakubkrehel/skills@better-typography`, `wondelai/skills@web-typography` —
  type scale, tabular figures, wrapping/truncation rules (relevant to the
  print-overflow fragility, TODO-6).
- `jakubkrehel/skills@better-motion`, `emilkowal-animations`,
  `pproenca/dot-skills` (emil-design-eng) — exact durations/easings; the
  "press, settle, never float/bounce" rules behind §5. Also
  `ibelick/ui-skills@fixing-motion-performance` was attempted but the package
  ships no valid SKILL.md — skip it.
- `jakubkrehel/skills@better-accessibility`, `addyosmani/web-quality-skills@accessibility`,
  `anthropics/knowledge-work-plugins@accessibility-review`,
  `wshobson/agents@accessibility-compliance` — keyboard/focus/ARIA pass:
  combobox aria-activedescendant is already tested; check sheet focus-trap,
  marker keyboard access, contrast of `--ink-3/--ink-4` microcopy.
- `wondelai/skills@microinteractions` — triggered states (a11y removals, save
  success, hover linking) with rules/feedback/loops, not decoration.
- `vercel-labs/agent-skills@web-design-guidelines` — final pre-submit UI audit.
- `apple-design`, `ios-design`, `emil-design-eng` (pre-existing) — sheet drag
  physics, momentum, interruptible transitions for the mobile sheet.
- `svg-design` (pre-existing) — redo the brand glyph (TODO-4) and any new icons
  as inline SVG, stroke-consistent at 14–16px.
- `web-perf` (pre-existing, Cloudflare) — before submit: bundle still ships
  3 font families + legacy styles.css; font/CSS diet is part of TODO-7.

Process skills:

- `find-skills` — if a needed capability is missing, search
  (`npx skills find "<topic>"`) rather than improvising.
- Subagents: user explicitly invited them and rigorous testing. Good splits
  for the remaining work: (1) night-theme + screen QA screenshots,
  (2) CSS consolidation with suite runs, (3) accessibility audit,
  (4) print-pagination hardening. Each subagent gets §2 tokens + §8 commands —
  and must kill any dev-stack before running Playwright (§6.6).

---

## 11. Verification record (this session)

- `npx tsc -p apps/web --noEmit && npx tsc -p apps/server --noEmit` → clean.
- `npx vitest run apps/web/test apps/server/test --maxWorkers=2` →
  **66 files, 762 tests passed.**
- `npx playwright test` (full suite, dev-stack killed first) →
  **172 passed (7.8m).**
- Screenshots eyeballed: desktop results (markers on route, destination-led
  head, trip-strip, chart), mobile planner (sheet peek, sticky Plan bar,
  working chips fill both fields).
- Baseline (pre-redesign, for regression comparison): full vitest 1,473 passed
  / 3 failed — all 3 are Windows symlink-EPERM environment failures in
  `packages/core` store tests, unrelated to UI work.

---

*End of handoff. Start with TODO-1 (review diffs, clean TEMP/, commit), then
TODO-2/3 (night + remaining-screen QA) before resubmitting.*
