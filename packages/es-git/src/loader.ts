import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

const target = () => {
  const base = `${process.platform}-${process.arch}`;
  if (process.platform === "win32") return `${base}-msvc`;
  if (process.platform !== "linux") return base;
  // Alpine links ldd to musl. Minimal images may omit ldd entirely.
  const musl =
    fs.existsSync("/etc/alpine-release") ||
    (fs.existsSync("/usr/bin/ldd") &&
      fs.readFileSync("/usr/bin/ldd").includes("musl"));
  return `${base}-${musl ? "musl" : "gnu"}`;
};

const local = path.join(__dirname, "native.node");
const load: (id: string) => unknown = createRequire(__filename);
if (import.meta.main) process.stdout.write(`${target()}\n`);
else
  module.exports = load(
    fs.existsSync(local) ? local : `@gkze/carry-es-git-${target()}`,
  );
