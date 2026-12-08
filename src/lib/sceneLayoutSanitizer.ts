import { shouldRenderSceneCaption } from './videoComposition';

export type CanonicalActorId = 'farhan' | 'cow' | 'goat';

export interface SanitizerCatalogItem {
  id: string;
  category: string;
  format?: string;
  source?: string;
  name?: string;
  keywords?: string[];
}

const BENGALI_CHAR_PREDICATE_REGEX =
  /(হাঁট|হেঁটে|হেটে|এগিয়ে|যা[চছ]্ছ|গেল|এলো|আস[েল]|দৌড়|তাড়া|পালা|ভাগ|ঘাস|খা[ইচছ]্?ছ|বস|বসে|শুয়ে|বিশ্রাম|ঘুম|দাঁড়|পড়ে|আছাড়|ধপাস|লাফ|ঝাঁপ|উড়|গড়িয়ে|রাগ|রেগে|ভয়|চমক|অবাক|হাস|কাঁদ|কান্না|গান|গাই|সুর|বলল|বললো|জিজ্ঞেস|ডাক|গুঁতো|\bwalk|\brun|\beat|\bgraz|\bsit|\blie|\brest|\bsleep|\bstand|\bfall|\bjump|\bleap|\bangry|\bscared|\blaugh|\bsing|\bsaid|\btalk|\bchas|\bflee)/i;

/**
 * Splits a multi-actor sentence into per-actor clauses cleanly without breaking
 * shared-verb compound subjects like "ফারহান আর ছাগল লাফ দিল".
 */
export function splitCompoundActorClauses(stageText: string): string[] {
  const initial = stageText
    .split(
      /\s*(?:,|;|।|\bmeanwhile\b|\bwhile\b)\s*|\s+(?=পাশে(?:\s|$)|এদিকে(?:\s|$)|ওদিকে(?:\s|$)|অন্যদিকে(?:\s|$))/i
    )
    .map((s) => s.trim())
    .filter(Boolean);

  const actorConjPattern =
    /\s+(?=(?:আর|এবং|কিন্তু|হঠাৎ|তখন|\band\b|\bbut\b|\bthen\b)\s+(?:একটি|একটা|সেই|ওই|a\s+|the\s+)?(?:ফারহান|রাফু|গরু|গুরু|ছাগল|farhan|rafu|cow|goat)(?:\s|$|ের|কে|টি|টা))/i;

  const out: string[] = [];
  for (const chunk of initial) {
    const parts = chunk.split(actorConjPattern).map((p) => p.trim()).filter(Boolean);
    if (parts.length <= 1) {
      out.push(chunk);
      continue;
    }

    // Only keep a split if the left buffer already contains its own verb/action predicate!
    const mergedParts: string[] = [parts[0]];
    for (let i = 1; i < parts.length; i++) {
      const prev = mergedParts[mergedParts.length - 1];
      if (BENGALI_CHAR_PREDICATE_REGEX.test(prev)) {
        mergedParts.push(parts[i]);
      } else {
        mergedParts[mergedParts.length - 1] = `${prev} ${parts[i]}`.trim();
      }
    }
    out.push(...mergedParts);
  }

  return out;
}

export function resolveSanitizedActorId(raw: string): CanonicalActorId | null {
  const s = (raw || '').toLowerCase().replace(/গুরু/g, 'গরু').replace(/রফু/g, 'রাফু').trim();
  if (!s) return null;
  if (/(?:^|[\s,._\-/:])(cow|গরু)(?:$|[\s,._\-/:])/i.test(s) || s.includes('cow') || s.includes('গরু')) {
    return 'cow';
  }
  if (/(?:^|[\s,._\-/:])(goat|ছাগল)(?:$|[\s,._\-/:])/i.test(s) || s.includes('goat') || s.includes('ছাগল')) {
    return 'goat';
  }
  if (
    /(?:^|[\s,._\-/:])(farhan|rafu|boy|ফারহান|রাফু|ছেলে)(?:$|[\s,._\-/:])/i.test(s) ||
    s.includes('farhan') ||
    s.includes('rafu') ||
    s.includes('ফারহান') ||
    s.includes('রাফু')
  ) {
    return 'farhan';
  }
  return null;
}

function defaultSlotsForCount(count: number): number[] {
  if (count <= 1) return [0.5];
  if (count === 2) return [0.27, 0.73];
  return [0.16, 0.51, 0.84];
}

function pickGoatNonTalkingSprite(
  actionLow: string,
  catalogSprites: SanitizerCatalogItem[]
): string {
  const hasId = (id: string) => catalogSprites.some((s) => s.id.toLowerCase() === id);
  if (/(eat|graz|ঘাস|খা)/.test(actionLow) && hasId('goat_eating')) return 'goat_eating';
  if (/(sit|lie|rest|sleep|বস|শুয়ে|ঘুম)/.test(actionLow) && hasId('goat_sit_lie_down')) {
    return 'goat_sit_lie_down';
  }
  if (/(run|flee|chase|দৌড়|পালা|তাড়া)/.test(actionLow) && hasId('goat_run')) return 'goat_run';
  if (/(scared|shock|ভয়|চমক)/.test(actionLow) && hasId('goat_scared')) return 'goat_scared';
  if (/(angry|mad|রাগ|গুঁতো)/.test(actionLow) && hasId('goat_angry')) return 'goat_angry';
  if (hasId('goat_walk')) return 'goat_walk';
  if (hasId('goat_eating')) return 'goat_eating';
  return 'goat_walk';
}

export function enforceUniversalSceneSanity<T extends Record<string, unknown>>(
  scenes: T[],
  catalogMeta: SanitizerCatalogItem[] = []
): T[] {
  const bgAssets = catalogMeta.filter((a) => a.category === 'background');
  const spriteAssets = catalogMeta.filter((a) => a.category === 'sprite_actor');
  const bgById = new Map(bgAssets.map((b) => [b.id.toLowerCase(), b]));

  return scenes.map((rawScene, idx) => {
    const scene: Record<string, unknown> = { ...rawScene };
    scene.sceneIndex = idx;

    const rawDur = Number(scene.durationSec);
    scene.durationSec = Number.isFinite(rawDur)
      ? Number(Math.max(2.0, Math.min(10.0, rawDur)).toFixed(1))
      : 3.5;

    // Upgrade built-in SVG placeholder backgrounds to matching painted PNGs if present
    let bgId = typeof scene.backgroundAssetId === 'string' ? scene.backgroundAssetId.trim() : '';
    let themeId = typeof scene.theme === 'string' ? scene.theme.trim() : '';
    const candidateBg = bgId || themeId || 'feild';
    const candidateLow = candidateBg.toLowerCase();
    if (candidateLow === 'village_road' && bgById.has('village')) {
      bgId = 'village';
      themeId = 'village';
    } else if (candidateLow === 'field_meadow' && bgById.has('feild')) {
      bgId = 'feild';
      themeId = 'feild';
    } else {
      bgId = candidateBg;
      if (!themeId) themeId = candidateBg;
    }
    scene.backgroundAssetId = bgId;
    scene.theme = themeId || bgId;

    const rawChars = Array.isArray(scene.characters)
      ? (scene.characters as Array<Record<string, unknown>>)
      : [];

    // Deduplicate repeated canonical actors inside a single scene (keep speaker or first)
    const dedupByActor = new Map<string, Record<string, unknown>>();
    for (const ch of rawChars) {
      if (!ch || typeof ch !== 'object') continue;
      const canon =
        resolveSanitizedActorId(String(ch.spriteAssetId || '')) ||
        resolveSanitizedActorId(String(ch.id || '')) ||
        resolveSanitizedActorId(String(ch.name || '')) ||
        String(ch.id || ch.name || `actor_${dedupByActor.size}`);
      const existing = dedupByActor.get(canon);
      if (!existing) {
        dedupByActor.set(canon, { ...ch, id: canon });
      } else {
        const existingHasSpeech = Boolean(String(existing.speech || '').trim());
        const incomingHasSpeech = Boolean(String(ch.speech || '').trim());
        if (!existingHasSpeech && incomingHasSpeech) {
          dedupByActor.set(canon, { ...ch, id: canon });
        }
      }
    }

    const chars = Array.from(dedupByActor.values()).slice(0, 3);
    const charCount = chars.length;
    const defaultSlots = defaultSlotsForCount(charCount);

    const normalizedChars = chars.map((ch, cIdx) => {
      const nextCh = { ...ch };
      const actionStr = String(nextCh.action || 'idle');
      const actionLow = actionStr.toLowerCase();
      const speechStr = String(nextCh.speech || '').trim();
      const spriteId = typeof nextCh.spriteAssetId === 'string' ? nextCh.spriteAssetId.trim() : '';

      // Never keep goat_talking on a silent, non-talking goat
      if (
        nextCh.id === 'goat' &&
        spriteId.toLowerCase() === 'goat_talking' &&
        !speechStr &&
        !/(talk|speak|bleat|মে-এ্যা|ডাক|কথা)/.test(actionLow)
      ) {
        nextCh.spriteAssetId = pickGoatNonTalkingSprite(actionLow, spriteAssets);
      }

      const rawKfs = Array.isArray(nextCh.keyframes)
        ? (nextCh.keyframes as Array<Record<string, unknown>>)
        : [];
      const fallbackSlotX = defaultSlots[cIdx] ?? 0.5;
      const exprFallback = String(nextCh.expression || 'happy');

      let validKfs: Array<Record<string, unknown>>;
      if (rawKfs.length >= 2) {
        validKfs = rawKfs.map((kf, kIdx) => {
          const rawT = Number(kf?.t);
          const safeT = Number.isFinite(rawT)
            ? Math.max(0, Math.min(1, rawT))
            : kIdx === 0
              ? 0
              : kIdx === rawKfs.length - 1
                ? 1
                : Number((kIdx / (rawKfs.length - 1)).toFixed(2));
          const rawX = Number(kf?.x);
          const safeX = Number.isFinite(rawX) ? Math.max(-0.25, Math.min(1.25, rawX)) : fallbackSlotX;
          const rawY = Number(kf?.y);
          const safeY = Number.isFinite(rawY) ? Math.max(-0.35, Math.min(0.85, rawY)) : 0;
          const rawFacing = Number(kf?.facing);
          const safeFacing: 1 | -1 = rawFacing === -1 ? -1 : 1;
          const rawScale = Number(kf?.scale);
          const maxScale = charCount >= 3 ? 0.86 : 1.25;
          const minScale = charCount >= 3 ? 0.68 : 0.72;
          const safeScale = Number.isFinite(rawScale)
            ? Number(Math.max(minScale, Math.min(maxScale, rawScale)).toFixed(2))
            : charCount >= 3
              ? 0.86
              : 1;
          return {
            ...kf,
            t: safeT,
            x: safeX,
            y: safeY,
            facing: safeFacing,
            scale: safeScale,
            expression: String(kf?.expression || exprFallback),
          };
        });
        validKfs.sort((a, b) => Number(a.t) - Number(b.t));
        validKfs[0].t = 0;
        validKfs[validKfs.length - 1].t = 1;
      } else {
        const singleX = rawKfs[0] && Number.isFinite(Number(rawKfs[0].x))
          ? Math.max(0.14, Math.min(0.86, Number(rawKfs[0].x)))
          : fallbackSlotX;
        const singleFacing: 1 | -1 = Number(rawKfs[0]?.facing) === -1 ? -1 : singleX > 0.6 ? -1 : 1;
        const safeScale = charCount >= 3 ? 0.86 : 1;
        validKfs = [
          { t: 0, x: singleX, y: 0, facing: singleFacing, scale: safeScale, expression: exprFallback },
          { t: 1, x: singleX, y: 0, facing: singleFacing, scale: safeScale, expression: exprFallback },
        ];
      }

      nextCh.keyframes = validKfs;
      return nextCh;
    });

    // Enforce stationary non-overlap horizontal spacing while preserving relative left-to-right order
    const stationaryIndices: number[] = [];
    for (let i = 0; i < normalizedChars.length; i++) {
      const kfs = normalizedChars[i].keyframes as Array<Record<string, unknown>>;
      const x0 = Number(kfs[0]?.x ?? 0.5);
      const x1 = Number(kfs[kfs.length - 1]?.x ?? 0.5);
      if (Math.abs(x1 - x0) < 0.08) {
        stationaryIndices.push(i);
      }
    }

    if (stationaryIndices.length >= 2) {
      const minGap = charCount >= 3 ? 0.27 : 0.34;
      let needsSpacingFix = false;
      for (let i = 0; i < stationaryIndices.length; i++) {
        const xi = Number(((normalizedChars[stationaryIndices[i]].keyframes as Array<Record<string, unknown>>)[0]?.x) ?? 0.5);
        if (xi < 0.1 || xi > 0.9) needsSpacingFix = true;
        for (let j = i + 1; j < stationaryIndices.length; j++) {
          const xj = Number(((normalizedChars[stationaryIndices[j]].keyframes as Array<Record<string, unknown>>)[0]?.x) ?? 0.5);
          if (Math.abs(xi - xj) < minGap) {
            needsSpacingFix = true;
          }
        }
      }

      if (needsSpacingFix) {
        const orderedStationary = [...stationaryIndices].sort((a, b) => {
          const ax = Number(((normalizedChars[a].keyframes as Array<Record<string, unknown>>)[0]?.x) ?? 0.5);
          const bx = Number(((normalizedChars[b].keyframes as Array<Record<string, unknown>>)[0]?.x) ?? 0.5);
          return ax !== bx ? ax - bx : a - b;
        });
        const targetSlots =
          stationaryIndices.length === normalizedChars.length
            ? defaultSlots
            : defaultSlotsForCount(stationaryIndices.length);

        orderedStationary.forEach((charIdx, slotIdx) => {
          const slotX = targetSlots[slotIdx] ?? 0.5;
          const kfs = normalizedChars[charIdx].keyframes as Array<Record<string, unknown>>;
          normalizedChars[charIdx].keyframes = kfs.map((kf) => ({
            ...kf,
            x: slotX,
          }));
        });
      }
    }

    // Ensure stationary actors in multi-character conversations don't stare off-screen into empty margin
    if (normalizedChars.length >= 2) {
      const speakerIdx = normalizedChars.findIndex((c) => Boolean(String(c.speech || '').trim()));
      const anchorIdx = speakerIdx >= 0 ? speakerIdx : 0;
      const anchorX = Number(
        ((normalizedChars[anchorIdx].keyframes as Array<Record<string, unknown>>)[0]?.x) ?? 0.5
      );
      const otherIdx = normalizedChars.findIndex((_, i) => i !== anchorIdx);
      const otherX = Number(
        ((normalizedChars[otherIdx]?.keyframes as Array<Record<string, unknown>>)[0]?.x) ?? anchorX
      );

      for (const idxC of stationaryIndices) {
        const ch = normalizedChars[idxC];
        const actLow = String(ch.action || '').toLowerCase();
        if (/(exit|flee|run|walk|chase)/.test(actLow)) continue;
        const kfs = ch.keyframes as Array<Record<string, unknown>>;
        const x0 = Number(kfs[0]?.x ?? 0.5);
        const curFacing = Number(kfs[0]?.facing) === -1 ? -1 : 1;
        const facingOutwardLeft = x0 <= 0.25 && curFacing === -1;
        const facingOutwardRight = x0 >= 0.75 && curFacing === 1;
        if (facingOutwardLeft || facingOutwardRight) {
          const targetX = idxC === anchorIdx ? otherX : anchorX;
          const fixedFacing: 1 | -1 = Math.abs(targetX - x0) > 0.04 ? (targetX >= x0 ? 1 : -1) : x0 <= 0.5 ? 1 : -1;
          ch.keyframes = kfs.map((kf) => ({ ...kf, facing: fixedFacing }));
        }
      }
    }

    // Align `side` field cleanly with keyframe[0].x
    for (const ch of normalizedChars) {
      const kfs = ch.keyframes as Array<Record<string, unknown>>;
      const x0 = Number(kfs[0]?.x ?? 0.5);
      ch.side = x0 < 0.36 ? 'left' : x0 > 0.64 ? 'right' : 'center';
    }

    scene.characters = normalizedChars;

    // Suppress redundant captionTop that duplicates a character's spoken line
    const rawCaption = typeof scene.captionTop === 'string' ? scene.captionTop.trim() : '';
    if (rawCaption) {
      const spokenLines = normalizedChars
        .map((c) => String(c.speech || '').trim())
        .filter(Boolean);
      if (spokenLines.some((sp) => !shouldRenderSceneCaption(rawCaption, sp))) {
        delete scene.captionTop;
      }
    }

    return scene as T;
  });
}

export function enforceSceneContinuity<T extends Record<string, unknown>>(scenes: T[]): T[] {
  const previousByActor = new Map<string, { x: number; facing: 1 | -1; scale: number }>();

  return scenes.map((rawScene) => {
    const scene = { ...rawScene } as Record<string, unknown>;
    const chars = Array.isArray(scene.characters)
      ? (scene.characters as Array<Record<string, unknown>>)
      : [];
    const nextChars = chars.map((rawChar) => {
      const char = { ...rawChar };
      const actorId =
        resolveSanitizedActorId(String(char.id || char.name || char.spriteAssetId || '')) ||
        String(char.id || char.name || '').toLowerCase();
      if (!actorId) return char;

      const action = String(char.action || 'idle').toLowerCase();
      const isExplicitMotion =
        /(exit|enter|run|walk|chase|flee|jump|fall|roll|l[a-z]*chasing)/.test(action);
      const previous = previousByActor.get(actorId);
      const kfs = Array.isArray(char.keyframes)
        ? (char.keyframes as Array<Record<string, unknown>>)
        : [];

      if (kfs.length >= 2) {
        const first = kfs[0];
        const last = kfs[kfs.length - 1];
        const firstX = Number(first?.x);
        const lastX = Number(last?.x);
        const isStationary =
          Number.isFinite(firstX) &&
          Number.isFinite(lastX) &&
          Math.abs(lastX - firstX) < 0.08 &&
          !isExplicitMotion;

        if (previous && isStationary) {
          char.keyframes = kfs.map((kf) => ({
            ...kf,
            x: previous.x,
            facing: previous.facing,
            scale: previous.scale,
          }));
          char.side =
            previous.x < 0.36 ? 'left' : previous.x > 0.64 ? 'right' : 'center';
        }

        const updatedKfs = char.keyframes as Array<Record<string, unknown>>;
        const endFrame = updatedKfs[updatedKfs.length - 1];
        const endX = Number(endFrame?.x);
        const endFacing = Number(endFrame?.facing);
        const endScale = Number(endFrame?.scale);
        if (Number.isFinite(endX)) {
          previousByActor.set(actorId, {
            x: Math.max(0.14, Math.min(0.86, endX)),
            facing: endFacing === -1 ? -1 : 1,
            scale: Number.isFinite(endScale) ? Math.max(0.68, Math.min(1.25, endScale)) : 1,
          });
        }
      }

      return char;
    });
    scene.characters = nextChars;
    return scene as T;
  });
}
