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
  if (characterCount <= 1) return 1.4;
  if (characterCount === 2) return 1.24;
  return 1;
}
