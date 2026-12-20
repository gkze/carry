/** Never choose between multiple independent reproductions. */
export const uniqueRegression = <Id>(
  trials: readonly {
    readonly id: Id;
    readonly basePassed: boolean;
    readonly reproduced: boolean;
  }[],
) => {
  const candidates = trials.filter(
    (trial) => trial.basePassed && trial.reproduced,
  );
  return candidates.length === 1 ? candidates[0]?.id : undefined;
};

interface Revision {
  readonly config: string;
  readonly upstream: string;
}

export const recoveryAllowed = (
  failed: Revision & {
    readonly candidate: string;
    readonly recoveredFrom?: string;
  },
  capture: Revision & { readonly previous?: string },
) =>
  failed.recoveredFrom === undefined &&
  failed.candidate === capture.previous &&
  failed.config === capture.config &&
  failed.upstream === capture.upstream;
