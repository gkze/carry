#!/usr/bin/env bun
import packageJson from "@carry/cli/package.json" with { type: "json" };

import { runCli } from "./run";

runCli(packageJson.version);
