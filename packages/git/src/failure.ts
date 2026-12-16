import type * as Es from "@gkze/carry-es-git";
import { Option, Schema } from "effect";

export const Libgit2Meta = Schema.Struct({
  gitClass: Schema.NonEmptyString,
  gitCode: Schema.NonEmptyString,
  rawClass: Schema.Int,
  rawCode: Schema.Int,
});
const decodeLibgit2Meta = Schema.decodeUnknownOption(Libgit2Meta);

type FailureDetails = Partial<typeof Libgit2Meta.Type> & {
  readonly reason: string;
};

/** Only native errors carry libgit2 metadata. Messages are diagnostics. */
export const failureDetails = (cause: unknown): FailureDetails => {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const meta = decodeLibgit2Meta(cause);
  return Option.isSome(meta) ? { ...meta.value, reason } : { reason };
};

const transientClasses: ReadonlySet<string> = new Set([
  "Http",
  "Net",
  "Ssh",
  "Ssl",
] satisfies readonly Es.ErrorClass[]);
const transientCodes: ReadonlySet<string> = new Set([
  "Auth",
  "Certificate",
  "Timeout",
] satisfies readonly Es.ErrorCode[]);
// The git2 crate maps libgit2's internal GIT_RETRY to GenericError.
const gitRetry = -32;
// Libgit2 supplies neither a separate HTTP status nor a protocol error code.
const deterministicHttpStatus = /status code: 4(?!29)\d\d/iu;

/**
 * Whether a libgit2 `GitError` represents a transient transport, network, or
 * remote-server failure rather than a deterministic local or configuration
 * defect.
 */
export const isTransient = (error: FailureDetails) => {
  if (error.rawCode === gitRetry) return true;
  if (error.gitCode !== undefined && transientCodes.has(error.gitCode))
    return true;
  if (error.gitClass === "Os") return error.gitCode !== "NotFound";
  if (error.gitClass === undefined || !transientClasses.has(error.gitClass))
    return false;
  if (
    error.gitClass === "Net" &&
    error.reason.toLowerCase().includes("unsupported url protocol")
  )
    return false;
  return !(
    error.gitClass === "Http" && deterministicHttpStatus.test(error.reason)
  );
};
