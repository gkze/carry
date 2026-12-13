import { writeFile } from "node:fs/promises";

import { schemas } from "./schemas";

await Promise.all(
  Object.entries(schemas).map(([name, schema]) =>
    writeFile(
      `dist/${name}.schema.json`,
      `${JSON.stringify(schema, undefined, 2)}\n`,
    ),
  ),
);
