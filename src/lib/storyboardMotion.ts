import type { CharacterKeyframe } from '../types/comic';

export function createCompanionWalkKeyframes(
  actorIndex: number,
  actorCount: number
): CharacterKeyframe[] {
  if (
    !Number.isInteger(actorCount) ||
    actorCount < 1 ||
    actorCount > 3 ||
    !Number.isInteger(actorIndex) ||
    actorIndex < 0 ||
    actorIndex >= actorCount
  ) {
    throw new RangeError('Companion walk actor index/count is out of range.');
  }

  const laneSpacing = actorCount === 1 ? 0 : actorCount === 2 ? 0.24 : 0.2;
  const centerStart = actorCount === 1 ? 0.18 : actorCount === 2 ? 0.24 : 0.3;
  const centerEnd = actorCount === 1 ? 0.82 : actorCount === 2 ? 0.48 : 0.6;
  const laneOffset = (actorIndex - (actorCount - 1) / 2) * laneSpacing;
  const scale = actorCount === 3 ? 0.86 : 1;

  return [
    { t: 0, x: centerStart + laneOffset, y: 0, facing: 1, scale },
    { t: 1, x: centerEnd + laneOffset, y: 0, facing: 1, scale },
  ];
}
