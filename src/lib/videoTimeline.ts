import type {
  CharacterKeyframe,
  VideoScene,
  VideoTimelineEvent,
  VideoVoiceClip,
} from '../types/comic';
import { normalizeDirectorAction } from './actorVideoAssets';

export const VOICE_BEAT_BUFFER_SEC = 0.15;
export const DIALOGUE_START_DELAY_SEC = 0.1;
export const SILENT_ACTION_MIN_SEC = 1.5;
export const SILENT_ACTION_MAX_SEC = 2;

export function getDialogueDeduplicationKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

export function deduplicateDialogueEntries<T extends { text: string }>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = getDialogueDeduplicationKey(entry.text);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function deduplicateDirectorTimelineDialogue(
  events: Record<string, unknown>[]
): Record<string, unknown>[] {
  const seen = new Set<string>();
  return events.map((event) => {
    const text = String(event.dialogueText ?? event.dialogue ?? '').trim();
    const dialogueKey = getDialogueDeduplicationKey(text);
    if (!dialogueKey) return event;

    const key = `${Number(event.sceneIndex)}:${dialogueKey}`;
    if (!seen.has(key)) {
      seen.add(key);
      return event;
    }

    const action = String(event.action || '').toLowerCase();
    return {
      ...event,
      dialogue: '',
      dialogueText: '',
      ...(action === 'talk' || action === 'talking' || action === 'speak'
        ? { action: 'idle' }
        : {}),
    };
  });
}

function defaultX(scene: VideoScene, charIndex: number): number {
  if (scene.characters.length === 1) return 0.5;
  const character = scene.characters[charIndex];
  if (character.side === 'left') return 0.28;
  if (character.side === 'right') return 0.72;
  return 0.5;
}

function positionAt(charKeyframes: CharacterKeyframe[] | undefined, t: number, fallback: number): number {
  const frames = Array.isArray(charKeyframes)
    ? [...charKeyframes].filter((frame) => Number.isFinite(frame.t) && Number.isFinite(frame.x))
    : [];
  if (frames.length === 0) return fallback;
  frames.sort((a, b) => a.t - b.t);
  if (t <= frames[0].t) return frames[0].x;
  if (t >= frames[frames.length - 1].t) return frames[frames.length - 1].x;

  for (let index = 0; index < frames.length - 1; index++) {
    const start = frames[index];
    const end = frames[index + 1];
    if (t < start.t || t > end.t) continue;
    const progress = (t - start.t) / Math.max(0.001, end.t - start.t);
    return start.x + (end.x - start.x) * progress;
  }
  return fallback;
}

function actionForTimeline(action: string): string {
  const normalized = action.toLowerCase();
  if (/(laugh|হাস)/.test(normalized)) return 'happy_laugh';
  return normalizeDirectorAction(action);
}

export function getDialogueStartTimeAfterActions(
  directorPlan: unknown[],
  sceneIndex: number,
  characterId: string,
  requestedStart: number,
  sceneDuration = Infinity
): number {
  const previousActionEnd = directorPlan
    .filter(
      (event): event is Record<string, unknown> =>
        isRecord(event) &&
        Number(event.sceneIndex) === sceneIndex &&
        event.character === characterId &&
        Number(event.startTime) <= requestedStart &&
        !String(event.audioUrl || '').trim() &&
        !String(event.dialogueText ?? event.dialogue ?? '').trim() &&
        !['idle', 'talking'].includes(
          normalizeDirectorAction(typeof event.action === 'string' ? event.action : undefined)
        )
    )
    .map((event) => {
      const start = Number(event.startTime);
      const end = Number(event.endTime);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return Number.NaN;
      const duration = Math.max(
        SILENT_ACTION_MIN_SEC,
        Math.min(SILENT_ACTION_MAX_SEC, end - start)
      );
      return Math.min(sceneDuration, start + duration);
    })
    .filter(Number.isFinite)
    .reduce((latest, endTime) => Math.max(latest, endTime), -Infinity);

  if (Number.isFinite(previousActionEnd)) {
    return Math.max(0, previousActionEnd) + DIALOGUE_START_DELAY_SEC;
  }
  return DIALOGUE_START_DELAY_SEC;
}

function facingFromEvent(
  eventFacing: unknown,
  startX: number,
  endX: number,
  character: VideoScene['characters'][number]
): 'left' | 'right' {
  if (eventFacing === 'left' || eventFacing === 'right') return eventFacing;
  if (Math.abs(endX - startX) > 0.001) return endX < startX ? 'left' : 'right';
  return character.side === 'right' ? 'left' : 'right';
}

export function createVideoTimelineEvents(
  scenes: VideoScene[],
  voiceClips: VideoVoiceClip[] = [],
  directorPlan: unknown[] = [],
  planCoordinates: 'percent' | 'normalized' = 'percent'
): VideoTimelineEvent[] {
  const events: VideoTimelineEvent[] = [];
  const sceneStarts: number[] = [];
  let projectTime = 0;

  scenes.forEach((scene, sceneIndex) => {
    sceneStarts.push(projectTime);
    const sceneDuration = Math.max(1.5, scene.durationSec);
    const plannedEvents = directorPlan.filter(
      (event): event is Record<string, unknown> =>
        isRecord(event) && Number(event.sceneIndex) === sceneIndex
    );

    scene.characters.forEach((character, charIndex) => {
      const fallbackX = defaultX(scene, charIndex);
      const characterPlan = plannedEvents
        .filter((event) => event.character === character.id)
        .map((event) => ({
          event,
          start: Number(event.startTime),
          end: Number(event.endTime),
        }))
        .filter(
          (entry) =>
            Number.isFinite(entry.start) &&
            Number.isFinite(entry.end) &&
            entry.end > entry.start
        )
        .map((entry) => ({
          ...entry,
          start: Math.max(0, Math.min(sceneDuration, entry.start)),
          end: Math.max(0, Math.min(sceneDuration, entry.end)),
        }))
        .map((entry) => {
          const action = normalizeDirectorAction(
            typeof entry.event.action === 'string' ? entry.event.action : character.action
          );
          const hasDialogue = String(
            entry.event.dialogueText ?? entry.event.dialogue ?? ''
          ).trim().length > 0;
          if (hasDialogue || action === 'idle' || action === 'talking') return entry;

          const duration = entry.end - entry.start;
          const boundedDuration = Math.max(
            SILENT_ACTION_MIN_SEC,
            Math.min(SILENT_ACTION_MAX_SEC, duration)
          );
          return {
            ...entry,
            end: Math.min(sceneDuration, entry.start + boundedDuration),
          };
        })
        .filter((entry) => entry.end > entry.start)
        .sort((a, b) => a.start - b.start);
      let cursor = 0;
      const addActionEvent = (
        action: string,
        start: number,
        end: number,
        startX?: number,
        endX?: number,
        suffix = 'action',
        facing?: unknown,
        dialogueText = ''
      ) => {
        const xAt = (localTime: number) =>
          positionAt(
            character.keyframes,
            Math.max(0, Math.min(1, localTime / sceneDuration)),
            fallbackX
          );
        const coordinateScale = planCoordinates === 'percent' ? 0.01 : 1;
        const normalizedStartX = Number.isFinite(startX)
          ? Math.max(-0.2, Math.min(1.2, Number(startX) * coordinateScale))
          : xAt(start);
        let normalizedEndX = Number.isFinite(endX)
          ? Math.max(-0.2, Math.min(1.2, Number(endX) * coordinateScale))
          : xAt(end);
        const normalizedAction = normalizeDirectorAction(action);
        if (
          ['walk', 'run', 'step_back'].includes(normalizedAction) &&
          Math.abs(normalizedEndX - normalizedStartX) < 0.02
        ) {
          const direction =
            facing === 'left' || (facing !== 'right' && character.side === 'right') ? -1 : 1;
          const movedX = Math.max(
            -0.2,
            Math.min(1.2, normalizedStartX + direction * 0.18)
          );
          if (Math.abs(movedX - normalizedStartX) >= 0.02) {
            normalizedEndX = movedX;
          }
        }
        events.push({
          id: `scene-${sceneIndex}-${character.id}-${suffix}-${events.length}`,
          sceneIndex,
          character: character.id,
          action: actionForTimeline(action),
          startTime: projectTime + start,
          endTime: projectTime + end,
          startX: normalizedStartX,
          endX: normalizedEndX,
          facing: facingFromEvent(facing, normalizedStartX, normalizedEndX, character),
          dialogueText,
          audioUrl: '',
        });
      };

      if (characterPlan.length === 0) {
        addActionEvent(
          character.action,
          0,
          sceneDuration,
          undefined,
          undefined,
          'action'
        );
      } else {
        characterPlan.forEach(({ event, start, end }, planIndex) => {
          const normalizedStart = Math.max(cursor, start);
          if (normalizedStart > cursor) {
            addActionEvent(
              'idle',
              cursor,
              normalizedStart,
              undefined,
              undefined,
              `idle-${planIndex}`
            );
          }
          if (end <= normalizedStart) return;
          addActionEvent(
            typeof event.action === 'string' ? event.action : character.action,
            normalizedStart,
            end,
            Number(event.startX),
            Number(event.endX),
            `action-${planIndex}`,
            event.facing,
            typeof event.dialogue === 'string'
              ? event.dialogue
              : typeof event.dialogueText === 'string'
                ? event.dialogueText
                : ''
          );
          cursor = Math.max(cursor, end);
        });
        if (cursor < sceneDuration) {
          addActionEvent('idle', cursor, sceneDuration, undefined, undefined, 'idle-end');
        }
      }
    });

    projectTime += sceneDuration;
  });

  voiceClips.forEach((clip) => {
    const scene = scenes[clip.sceneIndex];
    const character = scene?.characters[clip.charIndex];
    const audioDuration = Number.isFinite(clip.durationSec) ? Math.max(0, clip.durationSec) : 0;
    if (!scene || !character || audioDuration <= 0 || !clip.audioDataUrl) return;

    const fallbackX = defaultX(scene, clip.charIndex);
    const sceneStart = sceneStarts[clip.sceneIndex] ?? 0;
    const dialogueStart = sceneStart + Math.max(0, clip.offsetInSceneSec);
    const startLocalT = Math.max(0, Math.min(1, clip.offsetInSceneSec / Math.max(1.5, scene.durationSec)));
    const endLocalT = Math.max(
      startLocalT,
      Math.min(1, (clip.offsetInSceneSec + audioDuration) / Math.max(1.5, scene.durationSec))
    );

    events.push({
      id: `scene-${clip.sceneIndex}-${character.id}-dialogue`,
      sceneIndex: clip.sceneIndex,
      character: character.id,
      action: 'talking',
      startTime: dialogueStart,
      endTime: dialogueStart + audioDuration,
      startX: positionAt(character.keyframes, startLocalT, fallbackX),
      endX: positionAt(character.keyframes, endLocalT, fallbackX),
      facing: character.side === 'right' ? 'left' : 'right',
      dialogueText: clip.text,
      audioUrl: clip.audioDataUrl,
    });
  });

  return events.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
}

export function findActiveTimelineEvent(
  events: VideoTimelineEvent[] | undefined,
  currentTime: number,
  sceneIndex?: number,
  dialogueOnly = false
): VideoTimelineEvent | null {
  if (!Array.isArray(events)) return null;
  return (
    events.find(
      (event) =>
        (sceneIndex === undefined || event.sceneIndex === sceneIndex) &&
        (!dialogueOnly || event.dialogueText.trim().length > 0) &&
        currentTime >= event.startTime &&
        currentTime < event.endTime
    ) ?? null
  );
}

export function getTimelineXAtTime(event: VideoTimelineEvent, currentTime: number): number {
  const progress = Math.max(
    0,
    Math.min(
      1,
      (currentTime - event.startTime) / Math.max(0.001, event.endTime - event.startTime)
    )
  );
  return event.startX + (event.endX - event.startX) * progress;
}
