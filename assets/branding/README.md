# Tempo icon masters

`tempo-icon-dark.svg` and `tempo-icon-light.svg` are the source of truth: a
beat ring, an open timer arc with a blue beat in its gap. Both are plain
geometry on a 120 × 120 grid, so every platform size is rendered straight from
vector and stays sharp at 16 px.

| Token | Dark | Light |
| --- | --- | --- |
| Background | `#1A1C1F` | `#F3F4F5` |
| Ring | `#F4F4F2` | `#1A1C1F` |
| Beat | `#339CFF` | `#339CFF` |

Geometry: ring centered at (60, 60), radius 30, stroke 11 with round caps,
drawn clockwise from 12 o'clock through 280°. The beat is a 6.5 radius dot at
320°, the middle of the gap, so it sits the same distance from both ring ends.

Rebuild every platform icon from the repository root (needs Node and a Chrome
or Chromium binary; set `CHROME` if it is not found automatically):

```sh
node scripts/generate_brand_assets.mjs
```

iOS uses the light master by default and the dark master in its system dark
icon slot. `assets/tempo-icon.png` and `tempo-icon-light.png` are the 1024 px
renders used by the README.

The iOS launch animation (`apps/apple/iOS/TempoLaunchExperience.swift`) draws
the same geometry natively: the ring is traced clockwise from 12 o'clock like a
timer starting, then the beat pops into the gap, and the mark eases out into the
app. Keep its constants in step with the SVG masters. Reduce Motion skips the
drawing and uses a short crossfade.
