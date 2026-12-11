#!/usr/bin/env bun
import path from "node:path";
import process from "node:process";

/*
 * The action's install step. Carry's dependencies are installed for
 * production; the optional Pi harness only when the fork's configuration
 * names it, so most forks install a smaller tree. It runs before anything is
 * installed, so it uses Bun's own APIs only.
 */
import { file, spawn } from "bun";

const repositoryRootMarker = ".root";

/** The action's checkout: the nearest ancestor that holds a `.root` file. */
const findRoot = async (directory: string): Promise<string> => {
  if (await file(path.join(directory, repositoryRootMarker)).exists())
    return directory;
  const parent = path.dirname(directory);
  if (parent === directory)
    throw new Error("No .root repository marker found.");
  return findRoot(parent);
};

/*
 * The step environment is the action's input boundary, as it is for
 * `main.ts`; action.yml passes the inputs here as environment variables.
 */
const configInput = process.env["CARRY_CONFIG"];
const repositoryInput = process.env["CARRY_REPOSITORY"];
const repository = repositoryInput ?? ".";
const config = configInput ?? ".carry/config.json";

/** Whether the configuration's repair policy uses the Pi harness. */
const usesPi = async () => {
  try {
    const parsed: unknown = await file(path.resolve(repository, config)).json();
    const repair =
      typeof parsed === "object" && parsed !== null && "repair" in parsed
        ? parsed.repair
        : undefined;
    return (
      typeof repair === "object" &&
      repair !== null &&
      "harness" in repair &&
      repair.harness === "pi"
    );
  } catch {
    /* The run step reports an unreadable configuration properly. */
    return false;
  }
};

const args = ["install", "--frozen-lockfile", "--production"];
if (!(await usesPi())) args.push("--omit", "optional");
const child = spawn([process.execPath, ...args], {
  cwd: await findRoot(import.meta.dir),
  stdio: ["ignore", "inherit", "inherit"],
});
process.exitCode = await child.exited;
