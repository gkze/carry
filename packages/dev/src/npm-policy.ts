/*
 * Pure packaging decisions for `@gkze/carry`: deriving build entrypoints and
 * externals from `packages/carry/package.json` and stamping release versions.
 */
import { Effect, Schema } from "effect";

import { InvalidManifest } from "./errors";
import { isReleaseVersion } from "./release-policy";

/** The subset of `packages/carry/package.json` that packaging reads. */
export const PackageManifest = Schema.Struct({
  bin: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  exports: Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  optionalDependencies: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String),
  ),
  version: Schema.String,
});
export type PackageManifest = typeof PackageManifest.Type;

const distPrefix = /^\.\/dist\/(?<stem>.+)\.js$/u;

const sourceForTarget = (target: string): readonly string[] => {
  const match = distPrefix.exec(target);
  const stem = match?.groups?.["stem"];
  return stem === undefined ? [] : [`src/${stem}.ts`];
};

/**
 * Derive every `src/*.ts` entrypoint from `bin` and `exports` in sorted order,
 * so `packages/carry/package.json` is the single source of truth.
 */
export const deriveEntrypoints = (
  manifest: PackageManifest,
): readonly string[] => {
  const targets = [
    ...Object.values(manifest.bin ?? {}),
    ...Object.entries(manifest.exports)
      .filter(([key]) => key !== "./package.json")
      .map(([, target]) => target),
  ];
  return [
    ...new Set(targets.flatMap((target) => sourceForTarget(target))),
  ].toSorted((left, right) => left.localeCompare(right));
};

const toExternalSpecifier = (name: string) => {
  const slash = name.indexOf("/");
  return name.startsWith("@") && slash > 0 ? `${name.slice(0, slash)}/*` : name;
};

/**
 * Derive `--external` specifiers from runtime and optional dependencies. Scoped
 * packages collapse to `@scope/*` so subpath imports remain external too.
 */
export const deriveExternals = (
  manifest: PackageManifest,
): readonly string[] => {
  const names = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ];
  return [...new Set(names.map((name) => toExternalSpecifier(name)))].toSorted(
    (left, right) => left.localeCompare(right),
  );
};

/** Build the `bun build` argument vector for `@gkze/carry`. */
export const buildArgs = (manifest: PackageManifest): readonly string[] => [
  "build",
  ...deriveEntrypoints(manifest),
  "--outdir",
  "dist",
  "--target",
  "bun",
  "--splitting",
  ...deriveExternals(manifest).flatMap((specifier) => [
    "--external",
    specifier,
  ]),
];

/** Decode `packages/carry/package.json` with a typed failure on bad input. */
export const decodeManifest = (manifestPath: string, raw: string) =>
  Effect.try({
    catch: (cause) =>
      new InvalidManifest({
        path: manifestPath,
        reason: cause instanceof Error ? cause.message : String(cause),
      }),
    try: (): unknown => JSON.parse(raw),
  }).pipe(
    Effect.flatMap((parsed) =>
      Schema.decodeUnknownEffect(PackageManifest)(parsed).pipe(
        Effect.mapError(
          (cause) =>
            new InvalidManifest({ path: manifestPath, reason: cause.message }),
        ),
      ),
    ),
  );

export const bindingName = "@gkze/carry-es-git";

/** Release builds and published packages cover the same targets. */
export const nativeMatrix = [
  { runner: "macos-15", target: "darwin-arm64" },
  { runner: "macos-15-intel", target: "darwin-x64" },
  { runner: "ubuntu-22.04", target: "linux-x64-gnu" },
  { runner: "ubuntu-22.04-arm", target: "linux-arm64-gnu" },
  { runner: "ubuntu-24.04", target: "linux-x64-musl" },
  { runner: "ubuntu-24.04-arm", target: "linux-arm64-musl" },
  { runner: "windows-2025", target: "win32-x64-msvc" },
  { runner: "windows-11-arm", target: "win32-arm64-msvc" },
] as const;

/** Only the loader is portable. Install the binary matching the host ABI. */
export const nativeRelease = (version: string) => {
  const base = {
    license: "MIT",
    repository: {
      directory: "packages/es-git",
      type: "git",
      url: "git+https://github.com/gkze/carry.git",
    },
    version,
  };
  const platforms = nativeMatrix.map(({ target }) => {
    const [os, cpu, abi] = target.split("-");
    return {
      manifest: {
        ...base,
        cpu: [cpu],
        ...(os === "linux" ? { libc: [abi === "gnu" ? "glibc" : "musl"] } : {}),
        main: "native.node",
        name: `${bindingName}-${target}`,
        os: [os],
      },
      target,
    };
  });
  return {
    loader: {
      ...base,
      main: "index.cjs",
      name: bindingName,
      optionalDependencies: Object.fromEntries(
        platforms.map(({ manifest }) => [manifest.name, version]),
      ),
      types: "index.d.ts",
    },
    platforms,
  };
};

const isDependencies = Schema.is(Schema.Record(Schema.String, Schema.String));

/** Produce a stamped `package.json` string with `version` updated. */
export const stampManifest = (
  manifestPath: string,
  raw: string,
  version: string,
) =>
  Effect.try({
    catch: (cause) =>
      new InvalidManifest({
        path: manifestPath,
        reason: cause instanceof Error ? cause.message : String(cause),
      }),
    try: () => {
      if (!isReleaseVersion(version))
        throw new Error(`expected X.Y.Z semver version, got "${version}"`);
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      )
        throw new Error("manifest root must be a JSON object");
      const dependencies =
        "dependencies" in parsed ? parsed.dependencies : undefined;
      if (dependencies !== undefined && !isDependencies(dependencies))
        throw new Error("manifest dependencies must map names to versions");
      const stamped = {
        ...parsed,
        ...(dependencies?.[bindingName] === undefined
          ? {}
          : { dependencies: { ...dependencies, [bindingName]: version } }),
        version,
      };
      return `${JSON.stringify(stamped, undefined, 2)}\n`;
    },
  });

/** The exact `--version` line `carry` prints for a stamped release. */
export const expectedVersionBanner = (version: string) => `carry v${version}`;
