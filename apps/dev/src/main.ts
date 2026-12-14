#!/usr/bin/env bun
import packageJson from "@carry/dev-cli/package.json" with { type: "json" };

import { runDevCli } from "./run";

runDevCli(packageJson.version);
