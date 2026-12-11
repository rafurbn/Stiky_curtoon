# Adding actor sprite sheets

Add a sprite-sheet image to `public/assets/actors/` and add a matching entry to
`public/assets/actors/manifest.json`. Commit both files to GitHub. Once the app
has deployed that commit, the asset API scans the folder on every catalog
refresh, so it is available to new generations without an additional service
or paid API.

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

## Animation timeline events

The director returns scene-relative action beats using canonical actor IDs. The
backend converts these to absolute project seconds; after voice synthesis it
adds dialogue events whose end time is the synthesized clip duration:

```json
{
  "sceneIndex": 0,
  "character": "farhan",
  "action": "walk",
  "startTime": 0,
  "endTime": 2.4,
  "startX": -0.12,
  "endX": 0.42,
  "dialogueText": "",
  "audioUrl": ""
}
```

Action times in Gemini's response are seconds from the beginning of that
scene. Synthesized dialogue events use absolute project times and carry the
clip URL and exact audio duration. Keep action beats for the same actor
chronological and non-overlapping.
