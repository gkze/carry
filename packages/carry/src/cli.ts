#!/usr/bin/env bun
import packageJson from "@gkze/carry/package.json" with { type: "json" };

import { runCli } from "@carry/cli/run";

runCli(packageJson.version);
