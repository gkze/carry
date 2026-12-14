/*
 * Expected failures for Carry's development, packaging, and release workflows.
 */
import { Schema } from "effect";

/** A subprocess exited with a non-zero status or could not be started. */
export class CommandFailed extends Schema.TaggedError<CommandFailed>()(
  "CommandFailed",
  {
    args: Schema.Array(Schema.String),
    exitCode: Schema.optionalKey(Schema.Int),
    output: Schema.optionalKey(Schema.String),
    program: Schema.String,
    reason: Schema.String,
  },
) {}

/** A release tag did not match `v<major>.<minor>.<patch>`. */
export class InvalidReleaseTag extends Schema.TaggedError<InvalidReleaseTag>()(
  "InvalidReleaseTag",
  { tag: Schema.String },
) {}

/** A GitHub repository slug was not `owner/name`. */
export class InvalidSlug extends Schema.TaggedError<InvalidSlug>()(
  "InvalidSlug",
  { slug: Schema.String },
) {}

/** `packages/carry/package.json` could not be decoded or stamped. */
export class InvalidManifest extends Schema.TaggedError<InvalidManifest>()(
  "InvalidManifest",
  { path: Schema.String, reason: Schema.String },
) {}

/** A post-build or smoke-test assertion failed. */
export class VerifyError extends Schema.TaggedError<VerifyError>()(
  "VerifyError",
  { reason: Schema.String },
) {}

/** A GitHub REST API call failed during release publishing. */
export class ReleaseApiError extends Schema.TaggedError<ReleaseApiError>()(
  "ReleaseApiError",
  { reason: Schema.String, status: Schema.optionalKey(Schema.Int) },
) {}

/** No `.root` marker could be found above the starting directory. */
export class RootNotFound extends Schema.TaggedError<RootNotFound>()(
  "RootNotFound",
  { start: Schema.String },
) {}

/** Every expected failure a dev workflow command can report. */
export const DevError = Schema.Union([
  CommandFailed,
  InvalidManifest,
  InvalidReleaseTag,
  InvalidSlug,
  ReleaseApiError,
  RootNotFound,
  VerifyError,
]);
export type DevError = typeof DevError.Type;

/** One human-readable sentence for an expected dev workflow failure. */
export const describeDevError = (error: DevError): string => {
  switch (error._tag) {
    case "CommandFailed": {
      const invoked = [error.program, ...error.args].join(" ");
      const code =
        error.exitCode === undefined ? "" : ` (exit ${String(error.exitCode)})`;
      const detail =
        error.output === undefined || error.output.length === 0
          ? ""
          : `\n${error.output}`;
      return `${invoked} failed${code}: ${error.reason}${detail}`;
    }
    case "InvalidManifest": {
      return `${error.path}: ${error.reason}`;
    }
    case "InvalidReleaseTag": {
      return `release tag "${error.tag}" must match v<major>.<minor>.<patch>`;
    }
    case "InvalidSlug": {
      return `repository "${error.slug}" must match <owner>/<name>`;
    }
    case "ReleaseApiError": {
      const status =
        error.status === undefined ? "" : ` (HTTP ${String(error.status)})`;
      return `GitHub release API failed${status}: ${error.reason}`;
    }
    case "RootNotFound": {
      return `no .root marker found above ${error.start}`;
    }
    case "VerifyError": {
      return error.reason;
    }
  }
};

const matchDevError = Schema.is(DevError);

/** Whether a failure is an expected dev workflow error. */
export const isDevError = <E>(error: E): error is Extract<E, DevError> =>
  matchDevError(error);
