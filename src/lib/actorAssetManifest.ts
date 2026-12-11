export interface ActorAssetManifestEntry {
  fileName: string;
  id: string;
  name: string;
  keywords: string[];
  cols: number;
  rows: number;
  frameCount: number;
  fps: number;
  mouthAnchor?: {
    x: number;
    y: number;
    widthScale?: number;
    heightScale?: number;
    skin?: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isNormalizedCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function parseMouthAnchor(
  value: unknown
): ActorAssetManifestEntry['mouthAnchor'] | null {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !isNormalizedCoordinate(value.x) ||
    !isNormalizedCoordinate(value.y) ||
    (value.widthScale !== undefined &&
      (typeof value.widthScale !== 'number' ||
        !Number.isFinite(value.widthScale) ||
        value.widthScale <= 0 ||
        value.widthScale > 2)) ||
    (value.heightScale !== undefined &&
      (typeof value.heightScale !== 'number' ||
        !Number.isFinite(value.heightScale) ||
        value.heightScale <= 0 ||
        value.heightScale > 2)) ||
    (value.skin !== undefined &&
      (typeof value.skin !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.skin)))
  ) {
    return null;
  }

  return {
    x: value.x,
    y: value.y,
    ...(typeof value.widthScale === 'number' ? { widthScale: value.widthScale } : {}),
    ...(typeof value.heightScale === 'number' ? { heightScale: value.heightScale } : {}),
    ...(typeof value.skin === 'string' ? { skin: value.skin } : {}),
  };
}

export function parseActorAssetManifest(raw: unknown): ActorAssetManifestEntry[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.assets)) {
    throw new Error('Actor asset manifest must have version 1 and an assets array.');
  }

  const seenFileNames = new Set<string>();
  const seenIds = new Set<string>();

  return raw.assets.map((value, index) => {
    if (!isRecord(value)) {
      throw new Error(`Actor asset manifest entry ${index + 1} must be an object.`);
    }

    const { fileName, id, name, keywords, cols, rows, frameCount, fps } = value;
    const mouthAnchor = parseMouthAnchor(value.mouthAnchor);
    if (
      typeof fileName !== 'string' ||
      fileName !== fileName.trim() ||
      fileName !== fileName.split(/[\\/]/).pop() ||
      !/\.(png|webp|jpe?g|svg)$/i.test(fileName)
    ) {
      throw new Error(`Actor asset manifest entry ${index + 1} has an invalid fileName.`);
    }
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(id)) {
      throw new Error(`Actor asset manifest entry ${index + 1} has an invalid id.`);
    }
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`Actor asset manifest entry ${index + 1} needs a name.`);
    }
    if (
      !Array.isArray(keywords) ||
      keywords.length === 0 ||
      keywords.some((keyword) => typeof keyword !== 'string' || !keyword.trim())
    ) {
      throw new Error(`Actor asset manifest entry ${index + 1} needs non-empty keywords.`);
    }
    if (
      !isIntegerInRange(cols, 1, 16) ||
      !isIntegerInRange(rows, 1, 8) ||
      !isIntegerInRange(frameCount, 1, cols * rows) ||
      !isIntegerInRange(fps, 1, 24)
    ) {
      throw new Error(`Actor asset manifest entry ${index + 1} has invalid sprite dimensions or fps.`);
    }
    if (mouthAnchor === null) {
      throw new Error(`Actor asset manifest entry ${index + 1} has an invalid mouthAnchor.`);
    }

    const fileKey = fileName.toLowerCase();
    const idKey = id.toLowerCase();
    if (seenFileNames.has(fileKey) || seenIds.has(idKey)) {
      throw new Error(`Actor asset manifest entry ${index + 1} duplicates a fileName or id.`);
    }
    seenFileNames.add(fileKey);
    seenIds.add(idKey);

    return {
      fileName,
      id,
      name: name.trim(),
      keywords: Array.from(new Set(keywords.map((keyword) => keyword.trim()).filter(Boolean))),
      cols,
      rows,
      frameCount,
      fps,
      ...(mouthAnchor ? { mouthAnchor } : {}),
    };
  });
}
