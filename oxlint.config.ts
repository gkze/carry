// Keep accepted rules and their path exceptions in one policy authority.
/* oxlint-disable eslint/max-lines */
import { defineConfig } from "oxlint";

import { unitFilesFor } from "#test-policy";

/*
 * Derived from the gkze/universe root policy at
 * a6443901d0b63a4762649ead1ab42668f2719e04. Universe-only overrides (Tangram,
 * bootstrap, Mise) are not carried; the shared rules and their rationale are.
 */
const effectFactories =
  "^(?:Activity|Argument|Command|Config|Context|Data|Flag|Layer|Schema|" +
  "Workflow)[.]";
const execParameters = 4;
const lifecycleLimits = { dependencies: 12, lines: 180, statements: 60 };
// `-1` is the conventional last-element index for `at` and `slice`.
const ordinaryNumbers = [-1, 0, 1, 2];
const sourceFiles = [
  "apps/*/src/**/*.ts",
  "apps/*/test/**/*.ts",
  "packages/*/src/**/*.ts",
  "packages/*/test/**/*.ts",
  "*.config.ts",
];
const testFiles = ["apps/*/test/**/*.ts", "packages/*/test/**/*.ts"];

/*
 * Root policy: always run with `--disable-nested-config`. The Oxc config loader
 * requires a default export.
 */
// oxlint-disable-next-line import/no-default-export
export default defineConfig({
  categories: {
    correctness: "error",
    // Rules still under development; `all` excludes these, so opt in.
    nursery: "error",
    pedantic: "error",
    perf: "error",
    restriction: "error",
    // Consistency and layout preferences the formatter does not own.
    style: "error",
    // Code that is most likely wrong or useless.
    suspicious: "error",
  },
  env: {
    // Latest ECMAScript globals only; runtime globals are granted per path.
    builtin: true,
  },
  jsPlugins: [
    { name: "carry", specifier: "@carry/oxlint-plugin" },
    { name: "landmines", specifier: "@interfere/landmines" },
    /*
     * ESLint Stylistic owns the two layout checks that Oxlint lacks natively
     * and Oxfmt cannot fix: it never wraps strings or comments. Only those
     * rules are enabled; Oxfmt owns all other formatting.
     */
    "@stylistic/eslint-plugin",
  ],
  options: {
    denyWarnings: true,
    maxWarnings: 0,
    // An `oxlint-disable` directive that suppresses nothing is an error.
    reportUnusedDisableDirectives: "error",
    // Legacy `eslint-disable` comments suppress nothing.
    respectEslintDisableDirectives: false,
    // Enable rules that need type information (via `oxlint-tsgolint`).
    typeAware: true,
    // The separate compiler task owns type errors.
    typeCheck: false,
  },
  overrides: [
    /*
     * A native addon must load synchronously and export its runtime symbols
     * through CommonJS. Resolve from the installed file after bundling.
     */
    {
      files: ["packages/es-git/src/loader.ts"],
      rules: {
        "import/no-commonjs": "off",
        "node/no-sync": "off",
        "unicorn/prefer-module": "off",
      },
    },
    {
      env: { node: true },
      files: sourceFiles,
      rules: {
        /*
         * Effect generators are anonymous bodies; ordinary functions stay
         * named.
         */
        "eslint/func-names": ["error", "always", { generators: "never" }],
        "eslint/id-length": ["error", { exceptions: ["_", "E", "R", "A"] }],
        "eslint/max-lines-per-function": ["error", lifecycleLimits.lines],
        "eslint/max-statements": ["error", lifecycleLimits.statements],
        /*
         * Effect exposes capitalized service, schema, workflow, and CLI
         * factories as members of these namespace imports.
         */
        "eslint/new-cap": [
          "error",
          { capIsNewExceptionPattern: effectFactories },
        ],
        // Type-only imports remain erased and may be grouped separately.
        "eslint/no-duplicate-imports": [
          "error",
          { allowSeparateTypeImports: true },
        ],
        /*
         * A schema and its decoded type share one name; the compiler owns
         * real redeclarations.
         */
        "eslint/no-redeclare": "off",
        "eslint/no-ternary": "off",
        /*
         * Modern TS optionality, immutable object composition and expression
         * branches.
         */
        "eslint/no-undefined": "off",
        "eslint/no-underscore-dangle": ["error", { allow: ["_tag"] }],
        "eslint/one-var": ["error", "never"],
        "import/exports-last": "off",
        // Named exports stay with their declarations and owning documentation.
        "import/group-exports": "off",
        // Node-compatible APIs are the selected runtime boundary.
        "import/no-nodejs-modules": "off",
        // Semantic docs are required; duplicating every TS signature is not.
        "jsdoc/require-param": "off",
        // TypeScript owns type syntax; documentation describes semantics.
        "jsdoc/require-param-type": "off",
        "jsdoc/require-returns": "off",
        "jsdoc/require-returns-type": "off",
        "node/no-top-level-await": "off",
        // Immutable functional `reduce` spreads small domain accumulators.
        "oxc/no-accumulating-spread": "off",
        "oxc/no-async-await": "off",
        "oxc/no-optional-chaining": "off",
        "oxc/no-rest-spread-properties": "off",
        /*
         * Effect combinators take continuations such as `(error) => ...`;
         * Carry's sources do not use promise callbacks.
         */
        "promise/prefer-await-to-callbacks": "off",
        /*
         * Generator early failures return never; successful void paths fall
         * through.
         */
        "typescript/consistent-return": "off",
        /*
         * Effect APIs infer precise success/error/environment types. Explicit
         * annotations and deep-readonly demands erase or duplicate that
         * contract.
         */
        "typescript/explicit-function-return-type": "off",
        "typescript/explicit-module-boundary-types": "off",
        "typescript/prefer-readonly-parameter-types": "off",
        // Forwarding a promise should preserve the existing async boundary.
        "typescript/promise-function-async": "off",
        /*
         * Effect composition is nested, with lifecycle statements kept under
         * one owner.
         */
        "unicorn/max-nested-calls": ["error", { max: 5 }],
        /*
         * False-positives on Effect's data-first `Effect.forEach` and
         * `Result.flatMap` calls.
         */
        "unicorn/no-array-method-this-argument": "off",
        // Functional/declarative transforms prefer `reduce` over `for` loops.
        "unicorn/no-array-reduce": "off",
        "unicorn/no-await-expression-member": "off",
        /*
         * Effect errors are classes produced by calling `TaggedError`; Carry
         * never throws, so the heuristic only sees those factories.
         */
        "unicorn/throw-new-error": "off",
      },
    },
    {
      files: testFiles,
      rules: {
        // End-to-end lifecycle assertions stay in one bounded test.
        "eslint/max-lines-per-function": ["error", lifecycleLimits.lines],
        "eslint/max-statements": ["error", lifecycleLimits.statements],
        /*
         * Fixture assembly and node:test registration are intentionally
         * ordered.
         */
        "eslint/no-await-in-loop": "off",
        "eslint/no-bitwise": "off",
        /*
         * Fixture modes, exit statuses and protocol fields are literal
         * expectations.
         */
        "eslint/no-magic-numbers": "off",
        "eslint/no-template-curly-in-string": "off",
        // Integration tests exercise real filesystem and process boundaries.
        "import/max-dependencies": ["error", lifecycleLimits.dependencies],
        // Tests isolate Git from the developer's configuration.
        "node/no-process-env": "off",
        // Fixtures decode and run pure schemas synchronously; no I/O blocks.
        "node/no-sync": "off",
        // Null is a meaningful JSON fixture value.
        "unicorn/no-null": "off",
      },
    },
    // The lint loader builds the test graph before linting any file.
    { files: ["test-policy.config.ts"], rules: { "node/no-sync": "off" } },
    // Enforce the same restrictions on every module reachable from units.
    {
      files: unitFilesFor(import.meta.dirname),
      rules: {
        "eslint/no-restricted-globals": [
          "error",
          "process",
          "Bun",
          "fetch",
          "crypto",
          "Date",
          "performance",
          "setTimeout",
          "setInterval",
          "setImmediate",
          "WebSocket",
          "Worker",
          "require",
          "globalThis",
          "global",
        ],
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [
              { allowImportNames: ["createHash"], name: "node:crypto" },
              {
                allowImportNames: [
                  "Duration",
                  "Effect",
                  "Exit",
                  "Fiber",
                  // JSON Schema projection is deterministic and needs no I/O.
                  "JsonSchema",
                  "Option",
                  "Result",
                  "Schema",
                  "SchemaGetter",
                ],
                name: "effect",
              },
              { allowImportNames: ["TestClock"], name: "effect/testing" },
            ],
          },
        ],
        "eslint/no-restricted-properties": [
          "error",
          { object: "Math", property: "random" },
          { object: "Effect", property: "sleep" },
          { object: "Effect", property: "delay" },
        ],
      },
    },
    {
      // The step environment is the Action's input boundary.
      files: ["apps/github-action/src/main.ts", "packages/testing/src/*.ts"],
      rules: { "node/no-process-env": "off" },
    },
    {
      // The libgit2 index entry flags hold the merge stage as a bit field.
      files: ["packages/git/src/worktree.ts"],
      rules: { "eslint/no-bitwise": "off" },
    },
    {
      // Lint visitors are synchronous, so repository discovery cannot await.
      files: ["packages/oxlint-plugin/src/rules/repository-boundary.ts"],
      rules: { "node/no-sync": "off" },
    },
    {
      /*
       * Disposable per-test Git fixtures and the Action subprocess E2E suite
       * spawn the real process under test per case for strict isolation.
       */
      files: [
        "apps/github-action/test/action.e2e.test.ts",
        "packages/testing/src/fixture.ts",
      ],
      rules: { "landmines/no-cold-start-in-test": "off" },
    },
    {
      // Vendored from gkze/universe; keep its upstream file layout intact.
      files: ["packages/oxlint-plugin/**"],
      rules: { "landmines/no-prefix-cluster": "off" },
    },
    {
      // Process helpers forward the native executable boundary's arguments.
      files: ["packages/oxlint-plugin/test/support.ts"],
      rules: {
        "eslint/max-params": ["error", execParameters],
        "promise/avoid-new": "off",
        "promise/prefer-await-to-callbacks": "off",
        "promise/prefer-await-to-then": "off",
      },
    },
  ],
  plugins: [
    "eslint",
    "typescript",
    "unicorn",
    "oxc",
    "import",
    "jsdoc",
    "node",
    "promise",
  ],
  rules: {
    /*
     * A strict 80-column policy. Only lines Oxfmt never breaks may exceed it:
     * URLs; side-effect imports, single-binding imports and re-exports
     * (default, namespace, star, or one named binding, optionally type-only or
     * renamed); the closing `} from` line of a wrapped binding list; and a test
     * call whose title is one literal of at most 80 columns. Oxfmt keeps such a
     * title on the call line with its callback, so concatenating it would only
     * fragment the title.
     */
    "@stylistic/max-len": [
      "error",
      {
        code: 80,
        ignorePattern:
          String.raw`^import (?:type )?(?:\w+|\* as \w+|` +
          String.raw`\{ (?:type )?\w+(?: as \w+)? \}) from "[^"]+";$|` +
          String.raw`^export (?:type )?(?:\*(?: as \w+)?|` +
          String.raw`\{ (?:type )?\w+(?: as \w+)? \}) from "[^"]+";$|` +
          String.raw`^import "[^"]+";$|^\} from "[^"]+";$|` +
          String.raw`^\s*(?:await )?(?:describe|it|test)(?:\.(?:only|skip))?` +
          String.raw`\((?:"[^"]{0,78}"|'[^']{0,78}'), ` +
          String.raw`(?:async )?(?:\([^()]*\)|\w+) =>(?: \{)?$`,
        ignoreUrls: true,
      },
    ],
    // Multi-line comments open and close on their own lines.
    "@stylistic/multiline-comment-style": ["error", "starred-block"],
    "carry/compact-arrow-returns": "off",
    // Layout-dependent transforms are opt-in, outside the automatic policy.
    "carry/compact-control-statements": "off",
    "carry/const-arrow-functions": "error",
    // Effect workflows and schemas deliberately preserve inferred public types.
    "carry/explicit-exported-const-types": "off",
    "carry/no-definite-assignment-assertions": "error",
    // Component-local climbs remain valid; climbs to the repository root fail.
    "carry/no-hardcoded-root-traversal": "error",
    "carry/no-import-extensions": "error",
    // String splitting is also layout-dependent and opt-in.
    "carry/split-long-strings": "off",
    // Native concise returns are syntax-based; Oxfmt owns layout.
    "eslint/arrow-body-style": ["error", "as-needed"],
    "eslint/curly": "off",
    /*
     * Switches over tagged unions are exhaustive by type; a `default` branch
     * would hide a new case from `switch-exhaustiveness-check`.
     */
    "eslint/default-case": "off",
    "eslint/func-style": ["error", "expression"],
    // Effect services and errors are classes; modules group them by owner.
    "eslint/max-classes-per-file": "off",
    "eslint/no-magic-numbers": [
      "error",
      { ignore: ordinaryNumbers, ignoreTypeIndexes: true },
    ],
    // Oxfmt owns import order.
    "eslint/sort-imports": "off",
    /*
     * Configure code suffixes explicitly so asset imports retain their
     * extensions.
     */
    "import/extensions": [
      "error",
      {
        cjs: "never",
        cts: "never",
        js: "never",
        jsx: "never",
        mjs: "never",
        mts: "never",
        ts: "never",
        tsx: "never",
      },
    ],
    /*
     * Project modules expose named exports; loaders may require local
     * exceptions.
     */
    "import/no-default-export": "error",
    "import/no-named-export": "off",
    // Consumers qualify names when the namespace communicates ownership.
    "import/no-namespace": "off",
    // Package subpaths keep imports independent of directory depth.
    "import/no-relative-parent-imports": "error",
    "import/prefer-default-export": "off",
    // `@interfere/landmines` recommended rules plus non-conflicting policy.
    "landmines/no-clipboard-read-text": "error",
    "landmines/no-cold-import-in-test": "error",
    "landmines/no-cold-start-in-test": "error",
    "landmines/no-conditional-expect": "error",
    "landmines/no-elapsed-time-bound": "error",
    "landmines/no-fixed-sleep": "error",
    "landmines/no-flake-masking": "error",
    "landmines/no-github-scripts": "error",
    "landmines/no-imported-mutation": "error",
    "landmines/no-inline-hex-encoding": "error",
    "landmines/no-parameter-branch": "error",
    "landmines/no-prefix-cluster": "error",
    "landmines/no-project-max-workers": "error",
    "landmines/no-scripts-directory": "error",
    "landmines/no-self-container-query": "error",
    "landmines/no-shared-signal": "error",
    "landmines/no-silent-catch": "error",
    "landmines/no-stale-render-assertion": "error",
    "landmines/no-styling-class-assertion": "error",
    "landmines/no-test-doubles": "error",
    "landmines/no-unsignaled-poll": "error",
    "landmines/package-exports": "error",
    "landmines/strict-msw": "error",
    "typescript/no-floating-promises": [
      "error",
      { ignoreIIFE: false, ignoreVoid: false },
    ],
    "typescript/strict-boolean-expressions": [
      "error",
      {
        allowAny: false,
        allowNullableBoolean: false,
        allowNullableNumber: false,
        allowNullableObject: false,
        allowNullableString: false,
        allowNumber: false,
        allowString: false,
      },
    ],
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: false },
    ],
    // Oxfmt owns numeric literal case; it prints lowercase hexadecimal digits.
    "unicorn/number-literal-case": "off",
  },
});
