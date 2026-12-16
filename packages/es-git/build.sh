#!/usr/bin/env bash
# Build from verified release inputs. Keep downloads and Cargo state outside
# the workspace package so they cannot enter the published artifact.
set -euo pipefail
cd "$(dirname "$0")"
package=$PWD
cache=../../.cache/es-git
mkdir -p "$cache"
# Bun otherwise substitutes absolute paths from the build machine.
bun build src/loader.ts --target bun --format cjs --outfile index.cjs \
  --define __dirname=runtimeDir --define __filename=runtimeFile \
  --banner 'const runtimeDir=__dirname, runtimeFile=__filename;'
target=$(bun index.cjs | tr -d '\r')
revision=5c57536618951011e861cb009605afbd07c3abc4
upstream=62560ab5776a3836a5a4389573288d79ccb16f7b2930e67ae98beac0c7c58c0d
napi=8e55037284865448ecf329baa86a4d05401f647ebde99f5747b640d32c2c5226

digest() {
  bun -e 'const hash = new Bun.CryptoHasher("sha256");
    for (const file of process.argv.slice(1)) hash.update(await Bun.file(file).arrayBuffer());
    console.log(hash.digest("hex"))' "$@"
}

inputs=$(digest build.sh src/loader.ts patches/*.patch)
compiler=$(rustc -V)
key="$target-$inputs-$compiler"
if [[ -f native.node && -f LICENSE && -f index.d.ts && -f target.txt &&
      -f "$cache/stamp" && $(cat "$cache/stamp") == "$key-$(digest native.node index.d.ts LICENSE target.txt)" ]]; then
  exit 0
fi
cd "$cache"
work=$(mktemp -d build.XXXXXXXX)
scratch="$PWD/$work"
trap 'rm -rf "$scratch"' EXIT

extract() {
  local archive="$2.tar.gz"
  if [[ ! -f "$archive" ]]; then
    curl -fsSL --retry 3 "$1" -o "$work/download"
    [[ $(digest "$work/download") == "$2" ]] || { echo "Checksum mismatch for $1" >&2; exit 1; }
    mv "$work/download" "$archive"
  fi
  [[ $(digest "$archive") == "$2" ]] || { echo "Corrupt $archive" >&2; exit 1; }
  mkdir "$work/$3"
  tar -xzf "$archive" -C "$work/$3" --strip-components=1
}

extract "https://codeload.github.com/toss/es-git/tar.gz/$revision" "$upstream" source
extract "https://static.crates.io/crates/napi/napi-3.8.6.crate" "$napi" napi
patch -d "$work/napi" -p1 -F0 -f < "$package/patches/napi-properties.patch"
for change in "$package"/patches/[0-9]*.patch; do
  patch -d "$work/source" -p1 -F0 -f < "$change"
done

case "$target" in
  darwin-*) lib=libes_git.dylib ;;
  win32-*) lib=es_git.dll ;;
  linux-*-musl) lib=libes_git.so; export RUSTFLAGS="-C target-feature=-crt-static" ;;
  linux-*) lib=libes_git.so ;;
  *) echo "Unsupported target $target" >&2; exit 1 ;;
esac

cargo build --release --locked --manifest-path "$work/source/Cargo.toml" \
  --config "paths=[\"$work/napi\"]" --target-dir target
cp "target/release/$lib" "$work/native.node"
cp "$work/source/"{LICENSE,index.d.ts} "$package/"
mv "$work/native.node" "$package/native.node"
echo "$target" > "$package/target.txt"
cd "$package"
outputs=$(digest native.node index.d.ts LICENSE target.txt)
echo "$key-$outputs" > "$cache/stamp"
