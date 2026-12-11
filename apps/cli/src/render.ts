/*
 * Plain-text renderings of settlements and manifests for the terminal.
 */
import type { Settlement, StackManifest } from "@carry/domain/settlement";

/** One line per settlement, in plan order. */
export const describeSettlement = (settlement: Settlement) => {
  switch (settlement._tag) {
    case "Accepted": {
      return `${settlement.patch}: accepted`;
    }
    case "Adapted": {
      return `${settlement.patch}: adapted (${settlement.summary})`;
    }
    case "Held": {
      return `${settlement.patch}: held (${settlement.reason})${
        settlement.proposal === undefined
          ? ""
          : `; proposal ${settlement.proposal}`
      }`;
    }
    case "Dropped": {
      return `${settlement.patch}: dropped (${settlement.reason})${
        settlement.proposal === undefined
          ? ""
          : `; proposal ${settlement.proposal}`
      }`;
    }
    case "Subsumed": {
      return `${settlement.patch}: subsumed (already in upstream)`;
    }
  }
};

export const describeManifest = (manifest: StackManifest) =>
  [
    `run ${manifest.run}: ${manifest.candidate} on ${manifest.upstream}`,
    ...manifest.settlements.map(describeSettlement),
  ].join("\n");
