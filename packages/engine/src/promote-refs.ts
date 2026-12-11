/*
 * The refs a promotion moves: the published branch, each accepted or adapted
 * patch branch, each proposal's review branch, the backup of a replaced
 * published tip, and the deletion of backups beyond the retention.
 */
import type { CarryConfig } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { proposalOf } from "@carry/domain/settlement";
import type { StackManifest } from "@carry/domain/settlement";

import type { RefChange } from "./transaction";

/** Remote refs that keep replaced published tips reachable. */
export const backupPrefix = "refs/carry/backups/";

/** Digits of a commit time in a backup's name, so names sort by time. */
const timeDigits = 12;

/** The backup ref for a replaced published tip committed at `time`. */
export const backupRef = (previous: Sha, time: number) =>
  `${backupPrefix}${String(time).padStart(timeDigits, "0")}-${previous}`;

/** Remote-side branch that holds a patch's adapted proposal. */
export const reviewRef = (patch: string) => `refs/heads/carry/review/${patch}`;

const change = (ref: string, to: Sha, expected?: Sha): RefChange =>
  expected === undefined ? { ref, to } : { expected, ref, to };

/** Every change the manifest implies, leased on what was read. */
export const plannedChanges = (
  {
    config,
    manifest,
  }: { readonly config: CarryConfig; readonly manifest: StackManifest },
  current: ReadonlyMap<string, Sha>,
  backup: string | undefined,
) => {
  const branches = new Map(
    config.patches.map((patch) => [patch.id, patch.branch]),
  );
  const published = `refs/heads/${config.fork.branch}`;
  const changes = [
    change(published, manifest.candidate, current.get(published)),
  ];
  if (backup !== undefined && manifest.previous !== undefined)
    changes.push(change(backup, manifest.previous, current.get(backup)));
  for (const settlement of manifest.settlements) {
    const branch = branches.get(settlement.patch);
    if (
      branch !== undefined &&
      (settlement._tag === "Accepted" || settlement._tag === "Adapted")
    ) {
      const ref = `refs/heads/${branch}`;
      const found = current.get(ref);
      /* A repeated promotion finds the branch already at its new commit. */
      const expected = found === settlement.commit ? found : settlement.source;
      changes.push(change(ref, settlement.commit, expected));
    }
    const proposal = proposalOf(settlement);
    if (proposal !== undefined) {
      const ref = reviewRef(settlement.patch);
      changes.push(change(ref, proposal, current.get(ref)));
    }
  }
  return changes;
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
