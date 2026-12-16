import type { RefChange } from "#src/transaction";
/*
 * The refs a promotion moves: the published branch, each accepted or adapted
 * patch branch, each proposal's review branch, the backup of a replaced
 * published tip, and the deletion of backups beyond the retention.
 */
import type { CarryConfig } from "@carry/domain/config";
import { branchRef, reviewRef } from "@carry/domain/identifiers";
import type { Sha } from "@carry/domain/identifiers";
import { proposalOf } from "@carry/domain/settlement";
import type { StackManifest } from "@carry/domain/settlement";

export { reviewRef } from "@carry/domain/identifiers";

/** Remote refs that keep replaced published tips reachable. */
export const backupPrefix = "refs/carry/backups/";

/** Digits of a commit time in a backup's name, so names sort by time. */
const timeDigits = 12;

/** The backup ref for a replaced published tip committed at `time`. */
export const backupRef = (previous: Sha, time: number) =>
  `${backupPrefix}${String(time).padStart(timeDigits, "0")}-${previous}`;

interface PromotionPlan {
  readonly config: CarryConfig;
  readonly manifest: StackManifest;
}

interface RefTarget {
  readonly ref: string;
  readonly to: Sha;
  /** Patch updates must still be leased on their original source. */
  readonly source?: Sha;
}

/** One projection drives both the remote read and its leased updates. */
export const refTargets = (
  { config, manifest }: PromotionPlan,
  backup: string | undefined,
): readonly RefTarget[] => {
  const branches = new Map(
    config.patches.map((patch) => [patch.id, patch.branch]),
  );
  return [
    { ref: branchRef(config.fork.branch), to: manifest.candidate },
    ...(backup !== undefined && manifest.previous !== undefined
      ? [{ ref: backup, to: manifest.previous }]
      : []),
    ...manifest.settlements.flatMap<RefTarget>((settlement) => {
      const branch = branches.get(settlement.patch);
      if (
        branch !== undefined &&
        (settlement._tag === "Accepted" || settlement._tag === "Adapted")
      )
        return [
          {
            ref: branchRef(branch),
            source: settlement.source,
            to: settlement.commit,
          },
        ];
      const proposal = proposalOf(settlement);
      return proposal === undefined
        ? []
        : [{ ref: reviewRef(settlement.patch), to: proposal }];
    }),
  ];
};

export const plannedChanges = (
  targets: readonly RefTarget[],
  current: ReadonlyMap<string, Sha>,
): readonly RefChange[] =>
  targets.flatMap<RefChange>(({ ref, source, to }) => {
    const found = current.get(ref);
    if (found === to) return [];
    const expected = source ?? found;
    return [expected === undefined ? { ref, to } : { expected, ref, to }];
  });

/** Reserve the replaced tip's slot even if upstream rewound its timestamp. */
export const expiredBackups = (
  existing: ReadonlyMap<string, Sha>,
  adding: string | undefined,
  keep: number,
): RefChange[] => {
  const available = adding === undefined ? keep : keep - 1;
  const names = [...existing.keys()].filter((ref) => ref !== adding).toSorted();
  return names
    .slice(0, Math.max(0, names.length - available))
    .flatMap((ref) => {
      const expected = existing.get(ref);
      return expected === undefined ? [] : [{ expected, ref }];
    });
};
