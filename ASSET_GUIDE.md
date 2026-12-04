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
      "fps": 8
    }
  ]
}
```

The app validates manifest metadata and verifies that every listed image exists.
Keep sprite frames in chronological order and use a transparent background where
possible. Existing folder scanning remains available for assets that do not yet
have a manifest entry, but explicit metadata gives the AI director a more
reliable match.
