/*
 * Evolution: `version` names the document format. Fields added later are
 * optional with defaults, so an older document keeps decoding under the same
 * version. A change an older document cannot express takes a new version and a
 * migration in `decodeConfig`, never a silent reinterpretation.
 */
import { createHash } from "node:crypto";

import { Effect, Schema, SchemaGetter } from "effect";

import {
  BranchName,
  ConfigDigest,
  distinctForkRefs,
  PatchId,
} from "./identifiers";
import { WorkflowSelection } from "./workflows";

const none = <A>() => Effect.succeed<readonly A[]>([]);
const no = Effect.succeed(false);

export const Command = Schema.NonEmptyArray(Schema.String);
export type Command = typeof Command.Type;

/** One maintained change, carried as its branch's tip commit. */
export const Patch = Schema.Struct({
  branch: BranchName,
  /** Why the patch exists. Repair agents receive it as the patch's intent. */
  description: Schema.optionalKey(Schema.String),
  /**
   * Leave the patch out of a stack when neither its current nor its last
   * shipped revision applies. Without it, such a patch fails the refresh. A
   * patch that requires a dropped patch is dropped too when it is droppable
   * itself, and fails the refresh otherwise.
   */
  droppable: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(no)),
  id: PatchId,
  /** Patches this one is built on; they apply first and form its base. */
  requires: Schema.Array(PatchId).pipe(
    Schema.withDecodingDefaultKey(none<string>()),
  ),
  /** An adapted revision of a sensitive patch is proposed, never shipped. */
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(no)),
  /** Checks for this patch alone, run on its own candidate. */
  verify: Schema.Array(Command).pipe(
    Schema.withDecodingDefaultKey(none<Command>()),
  ),
  workflows: Schema.optionalKey(WorkflowSelection),
});
export type Patch = typeof Patch.Type;

/** A positive integer count or limit. */
export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** Supported model providers named in `repair.model`. */
export const modelProviders = [
  "anthropic",
  "openai",
  "opencode",
  "radius",
] as const;
export const ModelProvider = Schema.Literals(modelProviders);
export type ModelProvider = typeof ModelProvider.Type;

/** A parsed `<provider>/<model>` reference. */
export const ModelRef = Schema.Struct({
  name: Schema.NonEmptyString,
  provider: ModelProvider,
});
export type ModelRef = typeof ModelRef.Type;

const modelPattern = new RegExp(
  `^(?<provider>${modelProviders.join("|")})/(?<name>[\\w.:/-]+)$`,
  "u",
);

/** Parse `<provider>/<model>` into its typed provider and model identifier. */
export const parseModel = (model: string): ModelRef | undefined => {
  const match = modelPattern.exec(model);
  const rawProvider = match?.groups?.["provider"];
  const name = match?.groups?.["name"];
  const provider = modelProviders.find((entry) => entry === rawProvider);
  return provider === undefined || name === undefined
    ? undefined
    : { name, provider };
};

/** Wire `<provider>/<model>` string decoded once into a typed `ModelRef`. */
export const ModelSpec = Schema.String.check(
  Schema.isPattern(modelPattern),
).pipe(
  Schema.decodeTo(ModelRef, {
    decode: SchemaGetter.transform(
      (value) => parseModel(value) ?? { name: "", provider: modelProviders[0] },
    ),
    encode: SchemaGetter.transform(
      ({ name, provider }) => `${provider}/${name}`,
    ),
  }),
);

/** The most model turns a repair attempt may take unless configured. */
const defaultMaxTurns = 30;

/**
 * How a failing patch is repaired. The model is named here, as
 * `<provider>/<model>`; its credentials come from the host's environment.
 */
export const RepairPolicy = Schema.Struct({
  /** Optional estimated prices and stop threshold for a single repair. */
  cost: Schema.optionalKey(
    Schema.Struct({
      inputUsdPerMillion: Schema.Number.check(
        Schema.isFinite(),
        Schema.isGreaterThan(0),
      ),
      maxUsd: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0)),
      outputUsdPerMillion: Schema.Number.check(
        Schema.isFinite(),
        Schema.isGreaterThan(0),
      ),
    }),
  ),
  downstream: Schema.optionalKey(Schema.NonEmptyArray(Command)),
  githubDiscussions: Schema.optionalKey(Schema.Boolean),
  /**
   * The agent runtime that runs each model turn: `effect` (Effect AI) or `pi`
   * (the Pi agent runtime). Both run the same tools under the same limits.
   */
  harness: Schema.Literals(["effect", "pi"]).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("effect" as const)),
  ),
  maxHistoryChars: Schema.optionalKey(PositiveInt),
  maxTokens: Schema.optionalKey(PositiveInt),
  /** The most model turns one repair may take before it is abandoned. */
  maxTurns: PositiveInt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultMaxTurns)),
  ),
  model: ModelSpec,
  priorRuns: Schema.optionalKey(Schema.Boolean),
  progressTurns: Schema.optionalKey(PositiveInt),
  stack: Schema.optionalKey(Schema.Boolean),
});
export type RepairPolicy = typeof RepairPolicy.Type;

/**
 * Files Carry regenerates instead of merging, such as lockfiles. When replaying
 * a commit conflicts only in matching paths, those paths are restored to the
 * base's version and `command` runs to regenerate them.
 */
export const Regeneration = Schema.Struct({
  command: Command,
  /** Repository paths; `*` matches within one path component. */
  paths: Schema.NonEmptyArray(Schema.NonEmptyString),
});
export type Regeneration = typeof Regeneration.Type;

/** The default most minutes one check or regeneration command may run. */
const defaultTimeoutMinutes = 30;

/** How checks and regeneration commands run. */
export const CheckPolicy = Schema.Struct({
  /**
   * Variables passed through from Carry's environment in addition to a fixed
   * set (`PATH`, `HOME`, locale, temporary directory). Nothing else reaches a
   * check, so forge tokens and model keys stay out of repository code.
   */
  environment: Schema.Array(Schema.NonEmptyString).pipe(
    Schema.withDecodingDefaultKey(none<string>()),
  ),
  /** Require Linux Bubblewrap isolation for checks and regeneration. */
  sandbox: Schema.optionalKey(Schema.Literal("bubblewrap")),
  /** The most minutes one command may run before it is killed and fails. */
  timeoutMinutes: PositiveInt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultTimeoutMinutes)),
  ),
});
export type CheckPolicy = typeof CheckPolicy.Type;

const defaultRuns = 10;
const defaultBackups = 30;

/** How much local run state and how many remote backups Carry keeps. */
export const Retention = Schema.Struct({
  /** Remote `refs/carry/backups/*` refs kept, newest first. */
  backups: PositiveInt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultBackups)),
  ),
  /** Local runs (refs, worktrees, manifests) kept, newest first. */
  runs: PositiveInt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultRuns)),
  ),
});
export type Retention = typeof Retention.Type;

/** Spell out `.git` case variants because JSON Schema has no regex flags. */
const stripPathPattern = new RegExp(
  String.raw`^(?!\/|[a-zA-Z]:)(?!.*(?:^|\/)(?:\.{1,2}|\.[gG][iI][tT])` +
    String.raw`(?:\/|$))[^\\\0\r\n]+$`,
  "u",
);

export const StripPath = Schema.NonEmptyString.check(
  Schema.isPattern(stripPathPattern),
);
/** Every field of the struct takes its own default. */
const allDefaults = <Struct extends Schema.Top>(schema: Struct) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed({})));

export const CarryConfig = Schema.Struct({
  checks: allDefaults(CheckPolicy),
  /** Maximum independent patches settling at once. Defaults to serial. */
  concurrency: Schema.optionalKey(PositiveInt),
  fork: Schema.Struct({
    /** The branch Carry publishes: upstream plus the shipped patches. */
    branch: BranchName,
    /** A remote name or URL that holds the patch and published branches. */
    remote: Schema.NonEmptyString,
  }),
  patches: Schema.Array(Patch),
  regenerate: Schema.Array(Regeneration).pipe(
    Schema.withDecodingDefaultKey(none<Regeneration>()),
  ),
  /** Without it, a failing patch is held or dropped without repair. */
  repair: Schema.optionalKey(RepairPolicy),
  retention: allDefaults(Retention),
  /**
   * Relative paths or directories removed from the published stack tip after
   * verification (for example, `[".github/workflows"]` so upstream workflows
   * never trigger on the published branch).
   */
  strip: Schema.Array(StripPath).pipe(
    Schema.withDecodingDefaultKey(none<string>()),
  ),
  upstream: Schema.Struct({
    /**
     * Send the forge token when fetching upstream. Off by default, so a token
     * for the fork never reaches another host.
     */
    authenticate: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(no)),
    branch: BranchName,
    url: Schema.NonEmptyString,
  }),
  /** Checks for the assembled stack, run once after every patch settles. */
  verify: Schema.Array(Command).pipe(
    Schema.withDecodingDefaultKey(none<Command>()),
  ),
  version: Schema.Literal(1),
  workflows: Schema.optionalKey(WorkflowSelection),
}).check(distinctForkRefs);
export type CarryConfig = typeof CarryConfig.Type;
/** Authored configuration before defaults, brands and model parsing. */
export type CarryConfigInput = typeof CarryConfig.Encoded;

/**
 * Decode a configuration document. Unknown keys are rejected so a misspelled
 * policy field cannot silently fall back to its default.
 */
export const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CarryConfig),
  { onExcessProperty: "error" },
);

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .toSorted(([left], [right]) => {
          if (left < right) return -1;
          return left > right ? 1 : 0;
        })
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  return value;
};

/**
 * Bind a run and its manifest to one policy for resumption and promotion.
 * Descriptions and retention do not change the stack and stay out of the
 * digest.
 */
export const configDigest = (config: CarryConfig) => {
  const { retention: _retention, ...policy } = config;
  return ConfigDigest.make(
    createHash("sha256")
      .update(
        JSON.stringify(
          canonicalize({
            ...policy,
            patches: policy.patches.map(
              ({ description: _description, ...patch }) => patch,
            ),
          }),
        ),
      )
      .digest("hex"),
  );
};
