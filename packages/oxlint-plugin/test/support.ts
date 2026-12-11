import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const repositoryRootMarker = ".root";

/**
 * Find the checkout as `findRoot` does, by the nearest `.root` file. Tests
 * resolve it natively so this helper stays independent of Effect services.
 */
const findRepository = async (directory: string): Promise<string> => {
  try {
    if ((await fs.stat(path.join(directory, repositoryRootMarker))).isFile())
      return directory;
    throw new Error("Repository root marker must be a file.");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  const parent = path.dirname(directory);
  if (parent === directory)
    throw new Error("No .root repository marker found.");
  return findRepository(parent);
};

/** Root of the checkout that contains this helper. */
export const repository = await findRepository(import.meta.dirname);
/* Node supplies a custom promisify overload; its callback returns a handle. */
// oxlint-disable-next-line typescript/strict-void-return
const exec = promisify(execFile);
const diagnosticLimit = 16_777_216;
const executableMode = 0o755;

/** Exercise real executable boundaries with a bounded diagnostic buffer. */
export const execute = async (
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
) => {
  try {
    return await exec(file, args, {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer: diagnosticLimit,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      "stdout" in error &&
      typeof error.stdout === "string"
    )
      error.message += `\n${error.stdout}`;
    throw error;
  }
};

/** Every integration fixture owns its temporary filesystem tree. */
export const fixture = async (
  use: (directory: string) => Promise<void>,
): Promise<void> => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "carry fixture "));
  try {
    await use(directory);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
};

/** Native executable mocks keep arguments and environment observable. */
export const writeExecutable = async (
  file: string,
  source: string,
): Promise<void> => {
  await fs.writeFile(file, `#!/usr/bin/env bun\n${source}\n`, {
    mode: executableMode,
  });
};
