# Adding actor sprite sheets

Add a transparent PNG sprite-sheet to `public/assets/actors/` and add a matching entry to
`public/assets/actors/manifest.json`. Commit both files to GitHub. Once the app
has deployed that commit, the asset API scans the folder on every catalog
refresh, so it is available to new generations without an additional service
or paid API.

Actor sprite sheets must be PNG files to preserve transparency. JPEG/WebP
images remain available for backgrounds, but are not discovered or accepted as
actor sprite sheets. Browser rendering and the PNG-to-WebM converter keep the
source alpha channel; no chroma key or opaque matte is applied to PNG input.
To convert a sheet while preserving its grid and frame rate, run:

```powershell
npm run spritesheet-to-webm -- public/assets/actors/goat_run_4x2.png 4 2 8
```

The converter writes a same-named `.webm` file under `public/assets/videos/`.
Its arguments are the PNG path, columns, rows, and frames per second.

Each manifest entry must provide:

- `fileName`: the image filename in `public/assets/actors/`
- `id`: a stable, unique ID
- `name`: a readable character/action name
- `keywords`: character aliases and action words in Bangla and/or English
- `cols`, `rows`, `frameCount`, and `fps`: sprite-sheet layout and playback rate
- optional `mouthAnchor`: normalized mouth position and overlay sizing for accurate lip-sync

Example:

```json
{
  "version": 1,
  "assets": [
    {
      "fileName": "goat_run_4x2.png",
      "id": "custom_goat_run",
      "name": "ছাগল দৌড়",
      "keywords": ["goat", "run", "ছাগল", "দৌড়"],
      "cols": 4,
      "rows": 2,
      "frameCount": 8,
      "fps": 8,
      "mouthAnchor": {
        "x": 0.85,
        "y": 0.34,
        "widthScale": 0.95,
        "heightScale": 0.95,
        "skin": "#c99b71"
      }
    }
  ]
}
```

The app validates manifest metadata and verifies that every listed image exists.
Keep sprite frames in chronological order and use a transparent background where
possible. Existing folder scanning remains available for assets that do not yet
have a manifest entry, but explicit metadata gives the AI director a more
reliable match.

`mouthAnchor.x` and `mouthAnchor.y` are positions within an individual sprite
frame, from `0` to `1` (left/top to right/bottom). The optional scale values
must be greater than `0` and at most `2`; `skin` is a six-digit hex color.
These settings are only needed when the automatic per-frame mouth detection
does not align well with a particular sheet.

## Built-in transparent actor videos

The renderer uses the generated transparent VP9 WebM clips in
`public/assets/videos/` for the canonical Farhan, Cow, and Goat actors. The
actor/action map is maintained in `src/lib/actorVideoAssets.ts`; each clip is
preloaded before preview/export. Walking and running clips loop only while the
timeline moves the actor. Idle clips use a subtle breathing loop, and Farhan
and Cow dialogue use dedicated gesture clips with the audio-driven mouth
overlay. The additional variations are `farhan_idle`, `farhan_talking`,
`farhan_step_back`, `cow_idle`, `cow_talking`, `cow_step_back`,
`goat_idle`, and `goat_stand_up`. Additional 4x2 actor sheets map to
`farhan_happy_laugh`, `farhan_angry`, `farhan_pointing`, `farhan_sit_fall`,
`cow_eating`, `cow_happy`, and `cow_sit_lie_down`.
When a browser cannot decode an actor WebM, Farhan falls back to the matching
built-in PNG sheet; the renderer avoids drawing an unloaded-image placeholder.

## Animation timeline events

Gemini returns a strict `timelineEvents` JSON array of scene-relative beats.
`startX` and `endX` are percentages from `-20` to `120`; the backend converts
them to normalized canvas coordinates. The renderer interpolates those
positions linearly and uses `facing` to flip the actor:

```json
{
  "sceneIndex": 0,
  "character": "farhan",
  "action": "walk",
  "startTime": 0,
  "endTime": 2.4,
  "startX": -12,
  "endX": 42,
  "facing": "right",
  "dialogue": ""
}
```

Supported actions are `idle`, `walk`, `run`, `scared_reaction`, `eating`,
`angry`, `talking`, `attack`, `sit_lie_down`, `step_back`, and `stand_up`.
The additional sheet actions are `happy_laugh`, `pointing`, `sit_fall`, and
`happy`.
`step_back` selects a reverse-walk clip for Farhan and the cow; `stand_up`
selects the goat's reverse sit/lie-down clip. A non-empty `dialogue`
requests a TTS clip for that beat. After synthesis, the timeline carries an
audio-backed dialogue event bounded by the clip's exact duration; the animation
gets a further `0.15` seconds of visual buffer, without extending the subtitle
or lip-sync window. Silent actions are kept to 1.5-2.0 seconds, and dialogue
starts 0.1 seconds after the speaker's preceding action. Keep beats for each
actor chronological and non-overlapping.
