/*
 * Promotion's check of one settlement in the manifest: an accepted revision is
 * its patch replayed onto its derived base, a held revision is the published
 * one replayed, an adapted revision stays within its bounds, a dropped patch
 * is droppable, and every proposal sits on its derived base and carries its
 * patch.
 */
import { Effect } from "effect";

import { publishedRevision } from "#src/lineage";
import { patchMessage } from "#src/messages";
import type { Patch } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import { proposalOf } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";
import { patchIdTrailer, trailerValues } from "@carry/domain/trailers";
import { commit as readCommit } from "@carry/git/history";

import { checkAdapted, ownTip } from "./adapted";
import {
  deriveBase,
  invalid,
  onDerivedBase,
  replayed,
  replayStep,
} from "./replay";
import type { Deriving } from "./replay";

type Tagged<Tag extends Settlement["_tag"]> = Extract<
  Settlement,
  { readonly _tag: Tag }
>;

/** Verify a review proposal sits on its derived base and carries `patch`. */
export const checkProposal = (context: Deriving, patch: PatchId, commit: Sha) =>
  Effect.gen(function* () {
    const base = yield* onDerivedBase(context, patch, commit);
    const { message } = yield* readCommit(context.worktree.repository, commit);
    if (trailerValues(message, patchIdTrailer).join(",") !== patch)
      return yield* invalid(`proposal ${commit} does not carry ${patch}`);
    return base;
  });

const checkAccepted = (
  context: Deriving,
  patch: Patch,
  settlement: Tagged<"Accepted">,
) =>
  Effect.gen(function* () {
    yield* ownTip(context, settlement);
    const base = yield* onDerivedBase(context, patch.id, settlement.commit);
    const derived = yield* replayed(context, {
      allowed: settlement.regenerated ?? [],
      base,
      claimed: settlement.commit,
      commit: settlement.source,
      message: patchMessage(patch.id),
    });
    if (derived !== settlement.commit)
      return yield* invalid(
        `${settlement.commit} is not ${patch.id}'s revision replayed`,
      );
  });

const checkHeld = (
  context: Deriving,
  patch: Patch,
  settlement: Tagged<"Held">,
) =>
  Effect.gen(function* () {
    const { manifest } = context;
    if (manifest.previous === undefined)
      return yield* invalid(`${patch.id} is held with nothing published`);
    const carried = yield* publishedRevision(
      context.worktree.repository,
      manifest.previous,
      patch.id,
    );
    if (carried?.source !== settlement.source)
      return yield* invalid(
        `the published stack does not carry ${settlement.source}`,
      );
    const base = yield* onDerivedBase(context, patch.id, settlement.commit);
    const derived = yield* replayed(context, {
      allowed: settlement.regenerated ?? [],
      base,
      claimed: settlement.commit,
      commit: carried.commit,
      message: patchMessage(patch.id),
    });
    if (derived !== settlement.commit)
      return yield* invalid(
        `${settlement.commit} is not ${patch.id}'s published revision`,
      );
  });

const checkSubsumed = (
  context: Deriving,
  patch: Patch,
  settlement: Tagged<"Subsumed">,
) =>
  Effect.gen(function* () {
    yield* ownTip(context, settlement);
    const base = yield* deriveBase(context, patch.id);
    const result = yield* replayStep(context, {
      base,
      commit: settlement.source,
      message: patchMessage(patch.id),
    });
    if (result._tag !== "Unchanged")
      return yield* invalid(
        `${patch.id} is marked subsumed but still changes its base`,
      );
  });

/** Check one settlement of the manifest; returns the proposal's base if any. */
export const checkSettlement = (context: Deriving, settlement: Settlement) =>
  Effect.gen(function* () {
    const patch = context.patches.get(settlement.patch);
    if (patch === undefined)
      return yield* invalid(`${settlement.patch} is not configured`);
    const proposed = proposalOf(settlement);
    const proposalBase =
      proposed === undefined
        ? undefined
        : yield* checkProposal(context, patch.id, proposed);
    switch (settlement._tag) {
      case "Dropped": {
        if (!patch.droppable)
          return yield* invalid(`${patch.id} is dropped but not droppable`);
        break;
      }
      case "Accepted": {
        yield* checkAccepted(context, patch, settlement);
        break;
      }
      case "Held": {
        yield* checkHeld(context, patch, settlement);
        break;
      }
      case "Adapted": {
        yield* checkAdapted(context, patch, settlement);
        break;
      }
      case "Subsumed": {
        yield* checkSubsumed(context, patch, settlement);
        break;
      }
    }
    return proposalBase;
  });
