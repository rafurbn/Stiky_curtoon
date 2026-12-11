import assert from 'node:assert/strict';
import test from 'node:test';
import { parseActorAssetManifest } from '../src/lib/actorAssetManifest';
import {
  findActiveVoiceClip,
  getCustomAudioOffsetSec,
  getLipSyncMouthSettings,
  getOutroFadeAlpha,
  getPortraitCharacterScale,
  getVoiceClipStartSec,
  shouldRenderSceneCaption,
} from '../src/lib/videoComposition';
import {
  BUILTIN_HYBRID_ASSETS,
  inferSpriteGridDimensions,
} from '../src/lib/hybridSpriteCatalog';
import { sampleTextGuidedLipSync } from '../src/lib/lipSyncAnalyzer';
import {
  enforceUniversalSceneSanity,
  enforceSceneContinuity,
  splitCompoundActorClauses,
} from '../src/lib/sceneLayoutSanitizer';
import { parseDialogueSpeaker } from '../src/lib/characterDictionary';
import { createCompanionWalkKeyframes } from '../src/lib/storyboardMotion';
import { createVideoTimelineEvents, findActiveTimelineEvent } from '../src/lib/videoTimeline';
import type { VideoScene, VideoVoiceClip } from '../src/types/comic';

test('builds a global timeline with speech bounded by the synthesized audio duration', () => {
  const scene: VideoScene = {
    sceneIndex: 0,
    durationSec: 4,
    theme: 'feild',
    camera: 'wide',
    sfx: 'none',
    characters: [
      {
        id: 'farhan',
        name: 'ফারহান',
        side: 'left',
        expression: 'happy',
        action: 'walk',
        prop: 'none',
        keyframes: [
          { t: 0, x: -0.1, y: 0 },
          { t: 1, x: 0.8, y: 0 },
        ],
      },
    ],
  };
  const clip: VideoVoiceClip = {
    sceneIndex: 0,
    charIndex: 0,
    characterId: 'farhan',
    characterName: 'ফারহান',
    text: 'চল গরু ভাইয়া একটু হেঁটে আসি।',
    audioDataUrl: 'data:audio/wav;base64,AA==',
    durationSec: 1.25,
    offsetInSceneSec: 0.5,
    provider: 'edge_tts',
  };

  const events = createVideoTimelineEvents([scene], [clip]);
  const dialogue = events.find((event) => event.dialogueText);
  assert.equal(dialogue?.startTime, 0.5);
  assert.equal(dialogue?.endTime, 1.75);
  assert.equal(dialogue?.audioUrl, clip.audioDataUrl);
  assert.equal(findActiveTimelineEvent(events, 1.749, 0, true)?.dialogueText, clip.text);
  assert.equal(findActiveTimelineEvent(events, 1.75, 0, true), null);
});

test('keeps companion actors side by side while walking in the same direction', () => {
  const first = createCompanionWalkKeyframes(0, 2);
  const second = createCompanionWalkKeyframes(1, 2);

  assert.ok(first[0].x < first[1].x);
  assert.ok(second[0].x < second[1].x);
  assert.ok(second[0].x > first[0].x);
  assert.ok(second[1].x > first[1].x);
  assert.ok(Math.abs(second[0].x - first[0].x - 0.24) < 0.001);
  assert.ok(Math.abs(second[1].x - first[1].x - 0.24) < 0.001);
  assert.throws(() => createCompanionWalkKeyframes(2, 2), RangeError);
});

test('parses valid sprite-sheet metadata', () => {
  const entries = parseActorAssetManifest({
    version: 1,
    assets: [
      {
        fileName: 'goat_run_4x2.png',
        id: 'custom_goat_run',
        name: 'ছাগল দৌড়',
        keywords: ['goat', 'run', 'ছাগল', 'দৌড়'],
        cols: 4,
        rows: 2,
        frameCount: 8,
        fps: 8,
        mouthAnchor: { x: 0.85, y: 0.34, widthScale: 0.95, heightScale: 0.95, skin: '#c99b71' },
      },
    ],
  });

  assert.equal(entries.length, 1);
  assert.equal(entries[0].frameCount, 8);
  assert.deepEqual(entries[0].keywords, ['goat', 'run', 'ছাগল', 'দৌড়']);
  assert.deepEqual(entries[0].mouthAnchor, {
    x: 0.85,
    y: 0.34,
    widthScale: 0.95,
    heightScale: 0.95,
    skin: '#c99b71',
  });
});

test('rejects unsafe paths and frame counts outside the declared grid', () => {
  const baseEntry = {
    id: 'custom_goat_run',
    name: 'Goat running',
    keywords: ['goat', 'run'],
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  };

  assert.throws(
    () => parseActorAssetManifest({ version: 1, assets: [{ ...baseEntry, fileName: '..\\run.png' }] }),
    /invalid fileName/
  );
  assert.throws(
    () =>
      parseActorAssetManifest({
        version: 1,
        assets: [{ ...baseEntry, fileName: 'run.png', frameCount: 9 }],
      }),
    /invalid sprite dimensions/
  );
  assert.throws(
    () =>
      parseActorAssetManifest({
        version: 1,
        assets: [{ ...baseEntry, fileName: 'run.png', mouthAnchor: { x: 1.2, y: 0.4 } }],
      }),
    /invalid mouthAnchor/
  );
});

test('suppresses duplicated dialogue captions but keeps distinct scene labels', () => {
  assert.equal(
    shouldRenderSceneCaption('ফারহান: আজ মাঠে গান গাই!', 'ফারহান: আজ মাঠে গান গাই!'),
    false
  );
  assert.equal(
    shouldRenderSceneCaption('গরু: আমি ঘাস খাচ্ছি', 'গরু: আমি ঘাস খাচ্ছি, কিন্তু আর নয়'),
    false
  );
  assert.equal(
    shouldRenderSceneCaption('সকালবেলা · সবুজ মাঠে', 'ফারহান: আজ গান গাই!'),
    true
  );
});

test('scales portrait actors by stage occupancy without changing square or split-screen scenes', () => {
  assert.equal(getPortraitCharacterScale(720, 1280, 1, false), 1.25);
  assert.equal(getPortraitCharacterScale(720, 1280, 2, false), 0.94);
  assert.equal(getPortraitCharacterScale(720, 1280, 3, false), 0.96);
  assert.equal(getPortraitCharacterScale(720, 720, 1, false), 1);
  assert.equal(getPortraitCharacterScale(720, 1280, 2, true), 1);
});

test('uses exact voice clip windows and keeps pauses without an active speaker', () => {
  const clips = [
    { sceneIndex: 0, charIndex: 0, offsetInSceneSec: 0.2, durationSec: 1.1 },
    { sceneIndex: 0, charIndex: 1, offsetInSceneSec: 1.65, durationSec: 0.8 },
  ];

  assert.equal(findActiveVoiceClip(clips, 0, 0.19), null);
  assert.equal(findActiveVoiceClip(clips, 0, 0.2)?.charIndex, 0);
  assert.equal(findActiveVoiceClip(clips, 0, 1.3), null);
  assert.equal(findActiveVoiceClip(clips, 0, 1.65)?.charIndex, 1);
  assert.equal(findActiveVoiceClip(clips, 0, 2.45), null);
  assert.equal(findActiveVoiceClip(clips, 1, 1.8), null);

  assert.equal(getCustomAudioOffsetSec(4, 0), 0.12);
  assert.equal(getCustomAudioOffsetSec(4, 1), 1.68);
  assert.equal(getVoiceClipStartSec({ offsetInSceneSec: Number.NaN }), 0.2);
});

test('fades only the final scene to black', () => {
  assert.equal(getOutroFadeAlpha(3.5, 4, 0, 2), 0);
  assert.equal(getOutroFadeAlpha(3.5, 4, 1, 2), 0);
  assert.ok(Math.abs(getOutroFadeAlpha(3.8, 4, 1, 2) - 0.5) < 1e-9);
  assert.ok(Math.abs(getOutroFadeAlpha(4, 4, 1, 2) - 1) < 1e-9);
});

test('keeps per-character lip-sync mouth adjustments bounded and adjustable', () => {
  assert.deepEqual(getLipSyncMouthSettings({}), {
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  });
  assert.deepEqual(
    getLipSyncMouthSettings({
      lipSyncMouthOffsetX: 0.06,
      lipSyncMouthOffsetY: -0.035,
      lipSyncMouthScale: 1.4,
    }),
    {
      offsetX: 0.06,
      offsetY: -0.035,
      scale: 1.4,
    }
  );
  assert.deepEqual(
    getLipSyncMouthSettings({
      lipSyncMouthOffsetX: 2,
      lipSyncMouthOffsetY: -2,
      lipSyncMouthScale: 4,
    }),
    {
      offsetX: 0.12,
      offsetY: -0.12,
      scale: 1.8,
    }
  );
});

test('infers 4x2 and 4x3 grids accurately for uploaded PNG sprite sheets', () => {
  assert.deepEqual(inferSpriteGridDimensions(1024, 512), {
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  });
  assert.deepEqual(inferSpriteGridDimensions(1376, 768), {
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  });
  assert.deepEqual(inferSpriteGridDimensions(1024, 768), {
    cols: 4,
    rows: 3,
    frameCount: 12,
    fps: 10,
  });
  assert.deepEqual(inferSpriteGridDimensions(1195, 896), {
    cols: 4,
    rows: 3,
    frameCount: 12,
    fps: 10,
  });
});

test('maps Bengali phonemes to accurate 8-viseme lip-sync targets', () => {
  const mbp = sampleTextGuidedLipSync('ম', 0.5, 1.0);
  assert.equal(mbp.viseme, 'mbp');

  const openAh = sampleTextGuidedLipSync('আ', 0.5, 1.0);
  assert.equal(openAh.viseme, 'open_ah');
  assert.ok(openAh.openness > 0.7);

  const roundO = sampleTextGuidedLipSync('ও', 0.5, 1.0);
  assert.equal(roundO.viseme, 'round_o');
  assert.ok((roundO.lipRound || 0) > 0.8);

  const vowelTransitionStart = sampleTextGuidedLipSync('আও', 0.35, 1.0);
  const vowelTransition = sampleTextGuidedLipSync('আও', 0.45, 1.0);
  assert.equal(vowelTransitionStart.viseme, 'open_ah');
  assert.equal(vowelTransition.viseme, 'round_o');
  assert.ok(vowelTransition.openness < vowelTransitionStart.openness);
  assert.ok(vowelTransition.openness > roundO.openness);

  const shout = sampleTextGuidedLipSync('আ!', 0.5, 1.0);
  assert.equal(shout.viseme, 'wide_shout');

  const silentBefore = sampleTextGuidedLipSync('আমি ভালো আছি', -0.1, 2.0);
  assert.equal(silentBefore.viseme, 'closed');
  assert.equal(silentBefore.speechActive, false);

  const silentAfter = sampleTextGuidedLipSync('আমি ভালো আছি', 2.5, 2.0);
  assert.equal(silentAfter.viseme, 'closed');
  assert.equal(silentAfter.speechActive, false);

  const fvSample = sampleTextGuidedLipSync('ফস', 0.1, 1.0);
  assert.equal(fvSample.viseme, 'fv');
  assert.equal(fvSample.speechActive, true);

  assert.equal(sampleTextGuidedLipSync('ফ', 0.5, 1.0).viseme, 'fv');
  assert.equal(sampleTextGuidedLipSync('স', 0.5, 1.0).viseme, 'consonant');
});

test('calibrates built-in sprite mouth anchors and skin tones accurately', () => {
  const byId = new Map(BUILTIN_HYBRID_ASSETS.map((a) => [a.id, a]));
  assert.equal(byId.get('cow_walk_cycle')?.mouthAnchor?.x, 0.2);
  assert.equal(byId.get('goat_talking')?.mouthAnchor?.x, 0.9);
  assert.equal(byId.get('farhan_walk_cycle')?.mouthAnchor?.y, 0.222);
  assert.equal(byId.get('cow_walk_cycle')?.mouthAnchor?.skin, '#dc9d97');
  assert.equal(byId.get('goat_talking')?.mouthAnchor?.skin, '#c99b71');
  assert.equal(byId.get('farhan_walk_cycle')?.mouthAnchor?.skin, '#aa7152');
  assert.ok((byId.get('farhan_scared_reaction')?.mouthAnchor?.y ?? 0) > 0.34);
});

test('splits compound multi-actor clauses while preserving shared subjects', () => {
  assert.deepEqual(splitCompoundActorClauses('ফারহান বসে আছে আর ছাগল লাফ দিল'), [
    'ফারহান বসে আছে',
    'আর ছাগল লাফ দিল',
  ]);
  assert.deepEqual(
    splitCompoundActorClauses('ফারহান রাস্তা দিয়ে হেটে যাচ্ছে পাশে একটি গরু ও ছাগল ঘাস খাচ্ছে'),
    ['ফারহান রাস্তা দিয়ে হেটে যাচ্ছে', 'পাশে একটি গরু ও ছাগল ঘাস খাচ্ছে']
  );
  assert.deepEqual(splitCompoundActorClauses('ফারহান আর ছাগল লাফ দিল'), [
    'ফারহান আর ছাগল লাফ দিল',
  ]);
});

test('enforces universal scene sanity on messy AI or local outputs', () => {
  const catalogMeta = BUILTIN_HYBRID_ASSETS.map((a) => ({
    id: a.id,
    category: a.category,
    format: a.format,
    source: a.source,
  }));

  const dirtyScenes = [
    {
      sceneIndex: 5,
      durationSec: 25,
      backgroundAssetId: 'village_road',
      theme: 'village_road',
      captionTop: 'হাম্বা!',
      characters: [
        {
          id: 'farhan',
          name: 'ফারহান',
          action: 'idle',
          speech: '',
          keyframes: [{ t: 0, x: 0.45, y: 2.5, facing: -1, scale: 1.15 }],
        },
        {
          id: 'cow',
          name: 'গরু',
          action: 'talk',
          speech: 'হাম্বা!',
          keyframes: [
            { t: 0, x: 0.47, y: 0, facing: 1, scale: 1.1 },
            { t: 1, x: 0.47, y: 0, facing: 1, scale: 1.1 },
          ],
        },
        {
          id: 'goat',
          name: 'ছাগল',
          action: 'grazing',
          speech: '',
          spriteAssetId: 'goat_talking',
          keyframes: [{ t: 0, x: 0.5, y: 0, facing: 1, scale: 1.2 }],
        },
        {
          id: 'cow',
          name: 'গরু ডুপ্লিকেট',
          action: 'idle',
          speech: '',
          keyframes: [{ t: 0, x: 0.8, y: 0, facing: -1, scale: 1 }],
        },
      ],
    },
  ];

  const [clean] = enforceUniversalSceneSanity(dirtyScenes, catalogMeta);
  assert.equal(clean.sceneIndex, 0);
  assert.equal(clean.durationSec, 10);
  assert.equal(clean.backgroundAssetId, 'village');
  assert.equal(clean.captionTop, undefined);

  const chars = clean.characters as Array<Record<string, unknown>>;
  assert.equal(chars.length, 3);
  assert.deepEqual(
    chars.map((c) => ((c.keyframes as Array<Record<string, unknown>>)[0] as { x: number }).x),
    [0.16, 0.51, 0.84]
  );

  for (const ch of chars) {
    const kfs = ch.keyframes as Array<Record<string, unknown>>;
    assert.ok(kfs.length >= 2);
    assert.ok(Number(kfs[0].scale) <= 0.86);
    assert.ok(Number(kfs[0].y) >= -0.35 && Number(kfs[0].y) <= 0.85);
  }

  // Farhan at x=0.16 must face inward toward conversation partner rather than off-screen left
  assert.equal(((chars[0].keyframes as Array<Record<string, unknown>>)[0] as { facing: number }).facing, 1);
  // Silent grazing Goat must not keep goat_talking baked open mouth
  assert.equal(chars[2].spriteAssetId, 'goat_eating');
});

test('extracts inline and outer parenthetical stage directions without speaking them aloud', () => {
  const fleeLine = parseDialogueSpeaker('ফারহান: বাচাও বাচাও (দৌড়ে পালাবে)');
  assert.equal(fleeLine.hasSpeakerPrefix, true);
  assert.equal(fleeLine.speakerId, 'farhan');
  assert.equal(fleeLine.spokenText, 'বাচাও বাচাও');
  assert.equal(fleeLine.stageDirections, 'দৌড়ে পালাবে');

  const bracketedLine = parseDialogueSpeaker('গরু: হাম্বা [রেগে তাকিয়ে] ওরে');
  assert.equal(bracketedLine.hasSpeakerPrefix, true);
  assert.equal(bracketedLine.speakerId, 'cow');
  assert.equal(bracketedLine.spokenText, 'হাম্বা ওরে');
  assert.equal(bracketedLine.stageDirections, 'রেগে তাকিয়ে');

  const outerAction = parseDialogueSpeaker('(গরু ফারহানকে তাড়া দিবে)');
  assert.equal(outerAction.hasSpeakerPrefix, false);
  assert.equal(outerAction.stageDirections, 'গরু ফারহানকে তাড়া দিবে');
});

test('preserves stationary actor position and facing across adjacent scenes', () => {
  const scenes = [
    {
      sceneIndex: 0,
      durationSec: 4,
      characters: [
        {
          id: 'farhan',
          action: 'idle',
          keyframes: [
            { t: 0, x: 0.31, y: 0, facing: 1, scale: 1 },
            { t: 1, x: 0.31, y: 0, facing: 1, scale: 1 },
          ],
        },
      ],
    },
    {
      sceneIndex: 1,
      durationSec: 4,
      characters: [
        {
          id: 'farhan',
          action: 'idle',
          keyframes: [
            { t: 0, x: 0.72, y: 0, facing: -1, scale: 0.8 },
            { t: 1, x: 0.72, y: 0, facing: -1, scale: 0.8 },
          ],
        },
      ],
    },
  ];

  const [first, second] = enforceSceneContinuity(scenes);
  const secondFrame = (
    second.characters as Array<{ keyframes: Array<{ x: number; facing: number; scale: number }> }>
  )[0].keyframes[0];
  assert.equal(secondFrame.x, 0.31);
  assert.equal(secondFrame.facing, 1);
  assert.equal(secondFrame.scale, 1);
  assert.equal(first.sceneIndex, 0);
});
