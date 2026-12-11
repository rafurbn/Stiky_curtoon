export interface TimedVoiceClip {
  sceneIndex: number;
  charIndex: number;
  offsetInSceneSec: number;
  durationSec: number;
}

export const DEFAULT_VOICE_CLIP_OFFSET_SEC = 0.2;

export interface LipSyncMouthSettings {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export function getLipSyncMouthSettings(settings: {
  lipSyncMouthOffsetX?: number;
  lipSyncMouthOffsetY?: number;
  lipSyncMouthScale?: number;
}): LipSyncMouthSettings {
  const clamp = (value: number, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  return {
    offsetX: clamp(settings.lipSyncMouthOffsetX ?? 0, -0.12, 0.12, 0),
    offsetY: clamp(settings.lipSyncMouthOffsetY ?? 0, -0.12, 0.12, 0),
    scale: clamp(settings.lipSyncMouthScale ?? 1, 0.5, 1.8, 1),
  };
}

export function getVoiceClipStartSec(clip: Pick<TimedVoiceClip, 'offsetInSceneSec'>): number {
  const offset = Number(clip.offsetInSceneSec);
  return Number.isFinite(offset) ? Math.max(0, offset) : DEFAULT_VOICE_CLIP_OFFSET_SEC;
}

export function getVoiceClipDurationSec(clip: Pick<TimedVoiceClip, 'durationSec'>): number {
  const duration = Number(clip.durationSec);
  return Number.isFinite(duration) ? Math.max(0, duration) : 0;
}

export function findActiveVoiceClip<T extends TimedVoiceClip>(
  clips: readonly T[],
  sceneIndex: number,
  localT: number
): T | null {
  return (
    clips
      .filter((clip) => clip.sceneIndex === sceneIndex)
      .sort((a, b) => getVoiceClipStartSec(b) - getVoiceClipStartSec(a))
      .find((clip) => {
        const start = getVoiceClipStartSec(clip);
        const end = start + getVoiceClipDurationSec(clip);
        return localT >= start && localT < end;
      }) ?? null
  );
}

export function getCustomAudioOffsetSec(sceneDurationSec: number, charIndex: number): number {
  const sceneDuration = Math.max(1.5, Number(sceneDurationSec) || 4);
  return charIndex === 0 ? 0.12 : Math.min(sceneDuration * 0.42, 1.8);
}

export function getOutroFadeAlpha(
  localT: number,
  sceneDurationSec: number,
  sceneIndex: number,
  sceneCount: number
): number {
  if (sceneCount <= 0 || sceneIndex !== sceneCount - 1) return 0;
  const fadeDurationSec = 0.4;
  const fadeStart = Math.max(0, sceneDurationSec - fadeDurationSec);
  return Math.max(0, Math.min(1, (localT - fadeStart) / fadeDurationSec));
}

export function shouldRenderSceneCaption(
  sceneCaption: string | undefined,
  activeSubtitle: string
): boolean {
  const normalize = (text: string) =>
    text.toLocaleLowerCase().replace(/[\s:：,.!?।'"“”‘’]+/g, '');
  const caption = normalize(sceneCaption || '');
  const subtitle = normalize(activeSubtitle);

  if (!caption) return false;
  return !(
    caption === subtitle ||
    (caption.length >= 8 && subtitle.startsWith(caption))
  );
}

export function getPortraitCharacterScale(
  width: number,
  height: number,
  characterCount: number,
  splitScreen: boolean
): number {
  if (height <= width || splitScreen) return 1;
  if (characterCount <= 1) return 1.25;
  if (characterCount === 2) return 0.94;
  return 0.96;
}
