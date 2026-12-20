#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutPinned, INFRA_REPOSITORY, pinnedCommit } from "./pinned-source.mjs";

const die = (message) => {
  console.error(`deploy-infra: ${message}`);
  process.exit(1);
};

const databaseId = process.argv[2] || die("usage: deploy-infra.mjs <D1 database id>");
const pin = pinnedCommit("infra", die);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cwd = checkoutPinned(INFRA_REPOSITORY, pin, join(root, ".tmp", "deploy", `infra-${pin}`), die);

const run = (args) => {
  const result = spawnSync("npm", args, { cwd, stdio: "inherit" });
  if (result.error) die(`npm ${args[0]}: ${result.error.message}`);
  if (result.status !== 0) die(`npm ${args.join(" ")} exited with ${result.signal ?? result.status}`);
};

run(["ci", "--no-audit", "--no-fund"]);
run(["run", "apply", "--", databaseId]);
