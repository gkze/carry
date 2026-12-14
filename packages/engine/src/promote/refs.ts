/*
 * The refs a promotion moves: the published branch, each accepted or adapted
 * patch branch, each proposal's review branch, the backup of a replaced
 * published tip, and the deletion of backups beyond the retention.
 */
import type { CarryConfig } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { proposalOf } from "@carry/domain/settlement";
import type { StackManifest } from "@carry/domain/settlement";

import { headRef, reviewRef } from "../run";
import type { RefChange } from "../transaction";

export { reviewRef } from "../run";

/** Remote refs that keep replaced published tips reachable. */
export const backupPrefix = "refs/carry/backups/";

/** Digits of a commit time in a backup's name, so names sort by time. */
const timeDigits = 12;

/** The backup ref for a replaced published tip committed at `time`. */
export const backupRef = (previous: Sha, time: number) =>
  `${backupPrefix}${String(time).padStart(timeDigits, "0")}-${previous}`;

const change = (ref: string, to: Sha, expected?: Sha): RefChange =>
  expected === undefined ? { ref, to } : { expected, ref, to };

interface PromotionPlan {
  readonly config: CarryConfig;
  readonly manifest: StackManifest;
}

/** Unique remote ref names that a promotion needs to read before applying. */
export const trackedRefs = (
  { config, manifest }: PromotionPlan,
  backup: string | undefined,
): readonly string[] => {
  const branches = new Map(
    config.patches.map((patch) => [patch.id, patch.branch]),
  );
  const settlementRefs = manifest.settlements.flatMap((settlement) => {
    const branch = branches.get(settlement.patch);
    const branchRefs =
      branch !== undefined &&
      (settlement._tag === "Accepted" || settlement._tag === "Adapted")
        ? [headRef(branch)]
        : [];
    const reviewRefs =
      proposalOf(settlement) === undefined ? [] : [reviewRef(settlement.patch)];
    return [...branchRefs, ...reviewRefs];
  });
  return [
    ...new Set([
      headRef(config.fork.branch),
      ...(backup !== undefined && manifest.previous !== undefined
        ? [backup]
        : []),
      ...settlementRefs,
    ]),
  ];
};

/** Pending changes implied by the manifest, leased on `current`. */
export const plannedChanges = (
  { config, manifest }: PromotionPlan,
  current: ReadonlyMap<string, Sha>,
  backup: string | undefined,
) => {
  const branches = new Map(
    config.patches.map((patch) => [patch.id, patch.branch]),
  );
  const published = headRef(config.fork.branch);
  const settlementChanges = manifest.settlements.flatMap((settlement) => {
    const branch = branches.get(settlement.patch);
    const branchChange =
      branch !== undefined &&
      (settlement._tag === "Accepted" || settlement._tag === "Adapted")
        ? (() => {
            const ref = headRef(branch);
            const found = current.get(ref);
            // Repeated promotion finds the branch already at its new commit.
            const expected =
              found === settlement.commit ? found : settlement.source;
            return [change(ref, settlement.commit, expected)];
          })()
        : [];
    const proposal = proposalOf(settlement);
    const reviewChange =
      proposal === undefined
        ? []
        : [
            change(
              reviewRef(settlement.patch),
              proposal,
              current.get(reviewRef(settlement.patch)),
            ),
          ];
    return [...branchChange, ...reviewChange];
  });
  const changes = [
    change(published, manifest.candidate, current.get(published)),
    ...(backup !== undefined && manifest.previous !== undefined
      ? [change(backup, manifest.previous, current.get(backup))]
      : []),
    ...settlementChanges,
  ];
  return changes.filter(({ ref, to }) => current.get(ref) !== to);
};

/** Deletions of the oldest backups beyond `keep`, once `adding` is added. */
export const expiredBackups = (
  existing: ReadonlyMap<string, Sha>,
  adding: string | undefined,
  keep: number,
): RefChange[] => {
  const names = [
    ...new Set([...existing.keys(), ...(adding === undefined ? [] : [adding])]),
  ].toSorted();
  return names
    .slice(0, Math.max(0, names.length - keep))
    .filter((ref) => ref !== adding)
    .flatMap((ref) => {
      const expected = existing.get(ref);
      return expected === undefined ? [] : [{ expected, ref }];
    });
};
