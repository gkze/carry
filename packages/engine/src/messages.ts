/*
 * The trailers Carry sets on the commits it creates. A patch commit names only
 * its patch, so replaying an unchanged patch onto an unchanged base reproduces
 * it exactly. A stack commit also names the patch commit it was replayed from,
 * which is what promotion advances the patch branch to; an unchanged stack
 * therefore reproduces itself too.
 */
import type { PatchId, Sha } from "@carry/domain/identifiers";
import {
  patchIdTrailer,
  patchSourceTrailer,
  withTrailers,
} from "@carry/domain/trailers";

/** The message of a patch's own commit on its base. */
export const patchMessage = (patch: PatchId) => (original: string) =>
  withTrailers(
    original,
    [{ key: patchIdTrailer, value: patch }],
    [patchSourceTrailer],
  );

/** The message of a commit in the published stack. */
export const stackMessage = (patchCommit: Sha) => (original: string) =>
  withTrailers(original, [{ key: patchSourceTrailer, value: patchCommit }]);
