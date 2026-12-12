// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import { test } from "node:test";

import { lintFixtures } from "./compact-fixtures";

const rule = "no-hardcoded-root-traversal";
const source = "packages/component/src";
const marker = { name: ".root", source: "" };
const pathImport = 'import path from "node:path";\n';

interface Case {
  readonly name: string;
  readonly reported: number;
  readonly source: string;
}

const lintCases = async (
  cases: readonly Case[],
  extra: readonly { readonly name: string; readonly source: string }[],
) => {
  const result = await lintFixtures(rule, [
    ...extra,
    ...cases.map((entry) => ({
      name: `${source}/${entry.name}.ts`,
      source: entry.source,
    })),
  ]);
  for (const entry of cases)
    assert.equal(
      result.diagnostics.filter(
        ({ filename }) => filename === `${entry.name}.ts`,
      ).length,
      entry.reported,
      `${entry.name}: ${entry.source}`,
    );
};

await test(`root traversal reports climbs that reach the repository root and \
permits component-local climbs`, () =>
  lintCases(
    [
      {
        name: "url-root",
        reported: 1,
        source: 'export const root = new URL("../../../", import.meta.url);',
      },
      {
        name: "url-root-descent",
        reported: 1,
        source:
          'export const build = new URL("../../../.build", import.meta.url);',
      },
      {
        name: "url-above-root",
        reported: 1,
        source:
          'export const outside = new URL("../../../../x", import.meta.url);',
      },
      {
        name: "dirname-join",
        reported: 1,
        source: `${pathImport}export const root = path.join(\
import.meta.dirname, "..", "..", "..", "apps");`,
      },
      {
        name: "marker",
        reported: 1,
        source:
          'import { resolve as resolvePath } from "node:path";\n' +
          'export const marker = resolvePath("..", ".root");',
      },
      {
        name: "process-relative",
        reported: 1,
        source: `${pathImport}export const up = path.resolve("..", "..");`,
      },
      {
        name: "component-local",
        reported: 0,
        source:
          `${pathImport}export const component = new URL("../", ` +
          "import.meta.url);\n" +
          'export const manifest = new URL("../package.json", ' +
          "import.meta.url);\n" +
          'export const sibling = new URL("../../other/x", ' +
          "import.meta.url);\n" +
          "export const library = path.join(import.meta.dirname, " +
          '"..", "lib");\n' +
          'export const relative = path.join(".." + 1);\n',
      },
    ],
    [marker],
  ));

await test(`root traversal resolves aliases, require, and globals while \
respecting shadowing`, () =>
  lintCases(
    [
      {
        name: "aliases",
        reported: 3,
        source:
          'const up = "../../..";\nconst base = import.meta.url;\n' +
          "export const a = new URL(up, base);\n" +
          'const paths = { up: `..${"/"}../..` };\n' +
          "export const b = new URL(paths.up, import.meta.url);\n" +
          "const { URL: GlobalUrl } = globalThis;\n" +
          'export const c = new GlobalUrl("../../../", import.meta.url);\n',
      },
      {
        name: "global-object",
        reported: 2,
        source:
          "const g = globalThis;\n" +
          'export const a = new globalThis.URL("../../../", ' +
          "import.meta.url);\n" +
          'export const b = new g.URL("../../../", import.meta.url);\n',
      },
      {
        name: "required",
        reported: 1,
        source:
          'const paths = require("node:path");\n' +
          "export const up = paths.resolve(import.meta.dirname, " +
          '"../../..");\n',
      },
      {
        name: "shadowed",
        reported: 0,
        source:
          "export const a = (URL: new (s: string, b: string) => object) =>\n" +
          '  new URL("../../../", import.meta.url);\n' +
          "export const b = (require: (s: string) => typeof import(" +
          '"node:path")) =>\n' +
          '  require("node:path").resolve(import.meta.dirname, "../../..");\n',
      },
    ],
    [marker],
  ));

await test(`root traversal distrusts global URL replacement and mutated \
projections`, () =>
  lintCases(
    [
      {
        name: "mutation-after",
        reported: 1,
        source:
          'export const root = new URL("../../../", import.meta.url);\n' +
          "Object.assign(globalThis, { URL: class {} });\n",
      },
      {
        name: "captured-before",
        reported: 1,
        source:
          "const Captured = URL;\nglobalThis.URL = class {} as never;\n" +
          'export const root = new Captured("../../../", import.meta.url);\n',
      },
      {
        name: "prototype",
        reported: 1,
        source:
          "Object.setPrototypeOf(globalThis, null);\n" +
          'export const root = new URL("../../../", import.meta.url);\n',
      },
      {
        name: "mutation-before",
        reported: 0,
        source:
          "declare const patch: object;\nObject.assign(globalThis, patch);\n" +
          'export const root = new URL("../../../", import.meta.url);\n',
      },
      {
        name: "aliased-mutation",
        reported: 0,
        source:
          "const g = globalThis;\n" +
          'g.Object.defineProperty(globalThis, "URL", { value: class {} });\n' +
          'export const a = new URL("../../../", import.meta.url);\n',
      },
      {
        name: "reflect-mutation",
        reported: 0,
        source:
          'Reflect.set(globalThis, "URL", class {});\n' +
          'export const a = new URL("../../../", import.meta.url);\n',
      },
      {
        name: "dynamic-mutation",
        reported: 0,
        source:
          "export const patch = () => {\n" +
          "  globalThis.URL = class {} as never;\n};\n" +
          'export const a = new URL("../../../", import.meta.url);\n',
      },
      {
        name: "projection-mutation",
        reported: 0,
        source:
          "declare const update: object;\n" +
          'const assigned = { up: "../../.." };\n' +
          "Object.assign(assigned, update);\n" +
          "export const a = new URL(assigned.up, import.meta.url);\n" +
          'const reflected = { up: "../../.." };\n' +
          'Reflect.set(reflected, "up", "./");\n' +
          "export const b = new URL(reflected.up, import.meta.url);\n",
      },
    ],
    [marker],
  ));

await test(`root traversal outside a marked repository reports only pure \
ancestor paths`, () =>
  lintCases(
    [
      {
        name: "unmarked",
        reported: 1,
        source:
          'export const a = new URL("../../../", import.meta.url);\n' +
          'export const b = new URL("../../../.build", import.meta.url);\n',
      },
    ],
    [],
  ));
