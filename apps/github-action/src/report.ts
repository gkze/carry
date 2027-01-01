/*
 * How a manifest appears in a GitHub Actions run: workflow-command
 * annotations, a step summary, and step outputs. Everything here is pure; the
 * entry point owns writing it.
 */
import { isReviewManifest, proposalOf } from "@carry/domain/settlement";
import type {
  PromotionManifest,
  ReviewManifest,
  Settlement,
  StackManifest,
} from "@carry/domain/settlement";
import type { Promotion } from "@carry/engine/promote";

/** Escape a workflow command's message, per the runner's command grammar. */
export const escapeData = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** Escape a workflow command property, which also ends at `:` or `,`. */
export const escapeProperty = (text: string) =>
  escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

const annotate =
  (level: "error" | "notice" | "warning", title: string) => (message: string) =>
    `::${level} title=${escapeProperty(title)}::${escapeData(message)}`;

const annotationFor = (settlement: Settlement) => {
  switch (settlement._tag) {
    case "Accepted": {
      return;
    }
    case "Adapted": {
      return annotate(
        "notice",
        `Adapted ${settlement.patch}`,
      )(settlement.summary);
    }
    case "Held": {
      return annotate("warning", `Held ${settlement.patch}`)(settlement.reason);
    }
    case "Dropped": {
      return annotate(
        "warning",
        `Dropped ${settlement.patch}`,
      )(settlement.reason);
    }
    case "Subsumed": {
      return annotate(
        "notice",
        `Subsumed ${settlement.patch}`,
      )("already present in base");
    }
  }
};

/** One annotation for every patch that did not ship its current revision. */
export const annotations = (manifest: StackManifest) =>
  manifest.settlements.flatMap((settlement) => {
    const line = annotationFor(settlement);
    return line === undefined ? [] : [line];
  });

/** An error annotation for a failed step. */
export const failure = (message: string) => annotate("error", "Carry")(message);

/** Enough of an object name to recognise it in a summary. */
const abbreviation = 12;

const cell = (text: string) =>
  text
    .replaceAll("|", String.raw`\|`)
    .replaceAll("\r", "")
    .replaceAll("\n", " ");

const outcome = (settlement: Settlement) => {
  switch (settlement._tag) {
    case "Accepted": {
      return "";
    }
    case "Adapted": {
      return settlement.summary;
    }
    case "Held":
    case "Dropped": {
      return settlement.reason;
    }
    case "Subsumed": {
      return "already present in base";
    }
  }
};

const settlementTable = (settlements: readonly Settlement[]) => [
  "| Patch | Outcome | Detail |",
  "| --- | --- | --- |",
  ...settlements.map(
    (settlement) =>
      `| ${settlement.patch} | ${settlement._tag} | ` +
      `${cell(outcome(settlement))} |`,
  ),
  "",
];

/** A Markdown step summary of every settlement. */
export const summary = (manifest: StackManifest) =>
  [
    `## Carry run \`${manifest.run}\``,
    "",
    `Upstream \`${manifest.upstream.slice(0, abbreviation)}\` → stack ` +
      `\`${manifest.candidate.slice(0, abbreviation)}\``,
    "",
    ...settlementTable(manifest.settlements),
  ].join("\n");

const patches = (manifest: StackManifest, tag: Settlement["_tag"]) =>
  manifest.settlements
    .filter(({ _tag }) => _tag === tag)
    .map(({ patch }) => patch)
    .join(",");

const reviewedPatches = (manifest: PromotionManifest) =>
  isReviewManifest(manifest)
    ? manifest.proposals.map(({ patch }) => patch).join(",")
    : manifest.settlements
        .filter((settlement) => proposalOf(settlement) !== undefined)
        .map(({ patch }) => patch)
        .join(",");

/** Step outputs for a refresh. */
export const refreshOutputs = (
  manifest: StackManifest,
  file: string,
  transfer: string,
) => ({
  adapted: patches(manifest, "Adapted"),
  candidate: manifest.candidate,
  dropped: patches(manifest, "Dropped"),
  held: patches(manifest, "Held"),
  manifest: file,
  reviews: reviewedPatches(manifest),
  run: manifest.run,
  subsumed: patches(manifest, "Subsumed"),
  transfer,
});

/** Step outputs for a blocked refresh that still produced review proposals. */
export const blockedReviewOutputs = (
  manifest: ReviewManifest,
  file: string,
  transfer: string,
) => ({
  manifest: file,
  reviews: reviewedPatches(manifest),
  run: manifest.run,
  transfer,
});

/** Step outputs for a promotion. */
export const promoteOutputs = (
  manifest: PromotionManifest,
  promotion: Promotion,
) => ({
  candidate: promotion.candidate ?? "",
  guarantee: promotion._tag === "Promoted" ? promotion.guarantee : "unchanged",
  promotion: promotion._tag,
  reviews: reviewedPatches(manifest),
});

/**
 * A Markdown step summary for a refresh that failed: the reason, and every
 * patch that settled before it.
 */
export const failureSummary = (
  run: string,
  reason: string,
  settlements: readonly Settlement[],
) =>
  [
    `## Carry run \`${run}\` failed`,
    "",
    reason,
    "",
    ...(settlements.length === 0 ? [] : settlementTable(settlements)),
  ].join("\n");

/**
 * Render outputs for `$GITHUB_OUTPUT`. Each value uses the heredoc form with a
 * delimiter that does not occur in it, so no value can inject another output.
 */
export const renderOutputs = (
  outputs: Readonly<Record<string, string>>,
  delimiter: (value: string) => string,
) =>
  Object.entries(outputs)
    .map(([name, value]) => {
      const end = delimiter(value);
      return `${name}<<${end}\n${value}\n${end}\n`;
    })
    .join("");
