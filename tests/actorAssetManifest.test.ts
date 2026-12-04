import assert from 'node:assert/strict';
import test from 'node:test';
import { parseActorAssetManifest } from '../src/lib/actorAssetManifest';
import {
  getPortraitCharacterScale,
  shouldRenderSceneCaption,
} from '../src/lib/videoComposition';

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
      },
    ],
  });

  assert.equal(entries.length, 1);
  assert.equal(entries[0].frameCount, 8);
  assert.deepEqual(entries[0].keywords, ['goat', 'run', 'ছাগল', 'দৌড়']);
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
  assert.equal(getPortraitCharacterScale(720, 1280, 1, false), 1.4);
  assert.equal(getPortraitCharacterScale(720, 1280, 2, false), 1.24);
  assert.equal(getPortraitCharacterScale(720, 1280, 3, false), 1);
  assert.equal(getPortraitCharacterScale(720, 720, 1, false), 1);
  assert.equal(getPortraitCharacterScale(720, 1280, 2, true), 1);
});
