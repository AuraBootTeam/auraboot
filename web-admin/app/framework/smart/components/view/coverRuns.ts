/** Keep the source order and one action per record, even with shared covers. */
export function coverRuns<T extends { imageUrl: string }>(items: T[], combine: boolean): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const previous = runs[runs.length - 1];
    if (combine && previous && previous[0].imageUrl === item.imageUrl) previous.push(item);
    else runs.push([item]);
  }
  return runs;
}
