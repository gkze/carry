# Carry's es-git binding

This private workspace builds the
[es-git 0.7.0 source](https://github.com/toss/es-git/tree/5c57536618951011e861cb009605afbd07c3abc4).
The published npm package already contains compiled code. Changing the
JavaScript alone cannot recover native error fields or extend repository
handles. Carry keeps a single native module and the upstream Cargo lockfile.

Run `bun install` at the root. The postinstall script verifies both archives,
applies the patches with zero fuzz in a disposable directory and compiles the
host binary. The loader, declarations, upstream license, target and binary are
generated locally. Rebuild explicitly with `bash packages/es-git/build.sh`. The
cache under `.cache/es-git` can be discarded. Hooks never build the module.

The napi-rs 3.8.6 crate is pinned by upstream's Cargo.lock. Its
[MIT license](https://github.com/napi-rs/napi-rs/blob/5ed87dd7e930961e9273f95cd0ed77c2da967bc1/LICENSE)
ships as `LICENSE-napi`. Its patch carries owned error properties from Rust
workers to the JS thread. Cargo uses a local path override confined to this
build. The numbered patches populate those properties from git2, expose parent
and graph queries, and create anonymous remotes. Native ref updates and
enumeration avoid scratch tags and keep linked checkouts on the common ref
store. Each API addition includes a change to upstream's TypeScript
declarations. Keep native and adapter tests together in `packages/git/test`.

For upgrades, update the release revision and SHA-256 in `build.sh`, check the
napi version and checksum against upstream Cargo.lock, then drop patches
absorbed upstream and refresh the rest against clean sources. Run `bun install`
and `bun run check`. The release workflow builds each target and publishes
matching optional binary packages before the loader and Carry.

## npm distribution

The release matrix in `packages/dev/src/npm-policy.ts` targets x64 and arm64 for
macOS, Windows (MSVC), Linux (glibc) and Alpine Linux (musl). Linux glibc builds
use Ubuntu 22.04 runners with glibc 2.35. The regular test job uses Ubuntu
24.04. Compatibility with older glibc releases is unverified. Carry targets Bun
and does not ship the upstream Android packages.

Run the Release workflow manually to check all targets without publishing. Only
a version tag push enables the two publication jobs. Each matrix job loads its
own binary before uploading it. The release job expects
`packages/es-git/artifacts/<target>/native.node` for every target. It stages
each platform package alongside the portable loader, checks that the loader
resolves a patched binary, and publishes platforms, loader, then Carry with the
same exact version. The npm token needs publish access to `@gkze/carry`,
`@gkze/carry-es-git` and all `@gkze/carry-es-git-<target>` packages. A partial
release can be retried for the same immutable tag.

Run `bun run verify:npm` to exercise the host package layout in a temporary
consumer directory. A local npm publish dry run stages only the host binary.
Published packages do not run the source build on install.
