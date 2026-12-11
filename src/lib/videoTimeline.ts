import type {
  CharacterKeyframe,
  VideoScene,
  VideoTimelineEvent,
  VideoVoiceClip,
} from '../types/comic';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  if (/(run|দৌড়|পালা|ভাগ)/.test(normalized)) return 'run';
  if (/(walk|হাঁট|হাট)/.test(normalized)) return 'walk';
  if (/(eat|graz|খা|চর)/.test(normalized)) return 'eat';
  if (/(laugh|হাস)/.test(normalized)) return 'laugh';
  if (/(talk|speak|moo|bleat|কথা|ডাক|হাম্বা)/.test(normalized)) return 'talk';
  if (!normalized || normalized === 'idle' || normalized === 'stand') return 'idle';
  return action;
}

export function createVideoTimelineEvents(
  scenes: VideoScene[],
  voiceClips: VideoVoiceClip[] = [],
  directorPlan: unknown[] = []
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
        .filter((entry) => entry.end > entry.start)
        .sort((a, b) => a.start - b.start);
      let cursor = 0;
      const addActionEvent = (
        action: string,
        start: number,
        end: number,
        startX?: number,
        endX?: number,
        suffix = 'action'
      ) => {
        const xAt = (localTime: number) =>
          positionAt(
            character.keyframes,
            Math.max(0, Math.min(1, localTime / sceneDuration)),
            fallbackX
          );
        events.push({
          id: `scene-${sceneIndex}-${character.id}-${suffix}-${events.length}`,
          sceneIndex,
          character: character.id,
          action: actionForTimeline(action),
          startTime: projectTime + start,
          endTime: projectTime + end,
          startX: Number.isFinite(startX)
            ? Math.max(-0.25, Math.min(1.25, Number(startX)))
            : xAt(start),
          endX: Number.isFinite(endX)
            ? Math.max(-0.25, Math.min(1.25, Number(endX)))
            : xAt(end),
          dialogueText: '',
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
            `action-${planIndex}`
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
      action: 'talk',
      startTime: dialogueStart,
      endTime: dialogueStart + audioDuration,
      startX: positionAt(character.keyframes, startLocalT, fallbackX),
      endX: positionAt(character.keyframes, endLocalT, fallbackX),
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
