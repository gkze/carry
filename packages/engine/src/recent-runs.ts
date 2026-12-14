const historyLimit = 3;

export const recentRuns = <Name extends string>(
  runs: readonly { readonly name: Name; readonly time: number }[],
  current: Name,
): readonly Name[] =>
  runs
    .filter(({ name }) => name !== current)
    .toSorted((left, right) =>
      left.time === right.time
        ? left.name.localeCompare(right.name)
        : right.time - left.time,
    )
    .slice(0, historyLimit)
    .map(({ name }) => name);
