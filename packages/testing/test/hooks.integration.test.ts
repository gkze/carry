// Boundary exercise hk against a partially staged file and a real index.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

import { git, repositoryTest } from "@carry/testing/fixture";

/* Node's promisify overload for execFile returns a child process handle. */
// oxlint-disable-next-line typescript/strict-void-return
const execute = promisify(execFile);

const setup = async (cwd: string) => {
  await fs.copyFile("hk.pkl", path.join(cwd, "hk.pkl"));
  await fs.mkdir(path.join(cwd, "node_modules"));
  await fs.writeFile(path.join(cwd, ".gitignore"), "node_modules/\n");
  await fs.symlink(
    path.resolve("node_modules/.bin"),
    path.join(cwd, "node_modules/.bin"),
    "dir",
  );
};
const runHook = (cwd: string, hook: string) => {
  const result = execute(
    "hk",
    ["--cd", cwd, "run", hook, ...(hook === "pre-push" ? ["--all"] : [])],
    {
      env: {
        ...process.env,
        PATH: [path.dirname(process.execPath), process.env["PATH"]].join(
          path.delimiter,
        ),
      },
    },
  );
  result.child.stdin?.end();
  return result;
};

await repositoryTest(
  "pre-commit reports formatting without fixing, stashing or staging",
  async ({ upstreamWork: cwd }) => {
    const file = path.join(cwd, "data.json");
    const index = path.join(cwd, ".git/index");
    await setup(cwd);
    await fs.writeFile(file, '{ "staged": true }\n');
    await git(cwd, "add", "data.json");
    const before = await fs.readFile(index);
    const unstaged = '{"unstaged":true}\n';
    await fs.writeFile(file, unstaged);
    const run = () => runHook(cwd, "pre-commit");
    await assert.rejects(run(), /oxfmt|formatting/iu);
    assert.equal(await fs.readFile(file, "utf8"), unstaged);
    assert.deepEqual(await fs.readFile(index), before);
    assert.equal(await git(cwd, "stash", "list"), "");
    await fs.writeFile(file, '{ "unstaged": true }\n');
    await run();
    assert.deepEqual(await fs.readFile(index), before);
  },
);

await repositoryTest(
  "both hooks leave incremental state and the index untouched",
  async ({ upstreamWork: cwd }) => {
    await setup(cwd);
    await fs.copyFile("package.json", path.join(cwd, "package.json"));
    await fs.writeFile(
      path.join(cwd, "tsconfig.json"),
      `{
  "compilerOptions": { "incremental": true, "noEmit": true },
  "files": ["index.ts"]
}
`,
    );
    await fs.writeFile(path.join(cwd, "index.ts"), "export const value = 1;\n");
    const unit = path.join(cwd, "sample.unit.test.ts");
    await fs.writeFile(
      unit,
      'import { test } from "node:test";\n\ntest("sample", () => {});\n',
    );
    await git(cwd, "add", "index.ts");
    const index = path.join(cwd, ".git/index");
    const before = await fs.readFile(index);
    for (const hook of ["pre-commit", "pre-push"]) {
      await runHook(cwd, hook);
      assert.deepEqual(await fs.readFile(index), before);
      assert.ok(!(await fs.readdir(cwd)).includes("tsconfig.tsbuildinfo"));
    }
    // Prove pre-push actually gates the push on unit failures.
    await fs.writeFile(unit, 'throw new Error("unit failure");\n');
    await assert.rejects(runHook(cwd, "pre-push"), /unit failure/u);
    assert.deepEqual(await fs.readFile(index), before);
  },
);
