export const STORY_LENGTH = { flip: 2, comic: 3 } as const;
export type StoryMode = keyof typeof STORY_LENGTH;

export function groupStories<Item>(items: readonly Item[], mode: StoryMode) {
  const length = STORY_LENGTH[mode];
  const count = Math.floor(items.length / length);
  const groups = Array.from({ length: count }, (_, index) =>
    items.slice(index * length, (index + 1) * length)
  );
  return { groups, remaining: items.slice(count * length) };
}
