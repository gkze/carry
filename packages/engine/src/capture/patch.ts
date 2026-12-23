/*
 * The checks capture makes on each patch branch: it carries exactly one own
 * commit above its dependencies, and its base is in upstream's history or, when
 * upstream rewrote its history, in the history the published stack was built
 * on.
 */
import { Effect } from "effect";

import { InvalidPatch } from "#src/errors";
import { lineage } from "#src/lineage";
import type { Lineage } from "#src/lineage";
import type { Patch } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import { patchIdTrailer } from "@carry/domain/trailers";
import { isAncestor } from "@carry/git/history";
import type { Repository } from "@carry/git/repository";

/**
 * Why a patch branch's lineage is not exactly one own commit above its
 * dependencies, or `undefined` when it is.
 */
export const lineageProblem = (
  patch: Patch,
  plan: Plan,
  { commits }: Lineage,
) => {
  const allowed = new Set<PatchId>([
    patch.id,
    ...(plan.closure.get(patch.id) ?? []),
  ]);
  const [tip] = commits;
  if (tip?.patch !== patch.id)
    return (
      `the tip of ${patch.branch} must carry ` +
      `${patchIdTrailer}: ${patch.id}. For a single local patch commit, ` +
      `run carry patch save ${patch.id} from the control checkout`
    );
  const stranger = commits.find((entry) => !allowed.has(entry.patch));
  if (stranger !== undefined)
    return (
      `${stranger.id} carries ${stranger.patch}, which is neither this ` +
      "patch nor a dependency"
    );
  return commits.filter((entry) => entry.patch === patch.id).length === 1
    ? undefined
    : `${patch.branch} must have exactly one own commit`;
};

export interface PatchCapture {
  readonly patch: Patch;
  readonly plan: Plan;
  /** The base the published stack was built on, when there is one. */
  readonly published?: Sha;
  readonly repository: Repository;
  /** The fetched patch branch; `undefined` when it does not exist. */
  readonly source: Sha | undefined;
  readonly upstream: Sha;
}

/** Check a fetched patch branch and record its source. */
export const checkPatch = (input: PatchCapture) =>
  Effect.gen(function* () {
    const { patch, repository, source, upstream } = input;
    const invalid = (reason: string) =>
      new InvalidPatch({ patch: patch.id, reason });
    if (source === undefined)
      return yield* invalid(`branch ${patch.branch} does not exist`);
    const found = yield* lineage(repository, source);
    const problem = lineageProblem(patch, input.plan, found);
    if (problem !== undefined) return yield* invalid(problem);
    const { boundary } = found;
    if (yield* isAncestor(repository, boundary, upstream))
      return { rewritten: false, source: { patch: patch.id, source } };
    const { published } = input;
    if (
      published !== undefined &&
      (yield* isAncestor(repository, boundary, published))
    )
      return { rewritten: true, source: { patch: patch.id, source } };
    return yield* invalid(
      `${patch.branch} is based on ${boundary}, which is not in upstream's ` +
        "history; rebase it onto upstream",
    );
  });
