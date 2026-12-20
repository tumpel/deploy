#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutPinned, CONTROL_PLANE_REPOSITORY, pinnedCommit } from "./pinned-source.mjs";

const die = (message) => {
  console.error(`deploy: ${message}`);
  process.exit(1);
};

const databaseId = process.argv[2] || die("usage: deploy.mjs <D1 database id>");
const controlPlanePin = pinnedCommit("controlPlane", die);
const dashboardPin = pinnedCommit("dashboard", die);
const root = mkdtempSync(join(tmpdir(), "deploy-"));
const controlPlane = checkoutPinned(CONTROL_PLANE_REPOSITORY, controlPlanePin, join(root, "control-plane"), die);
const dashboardCheckout = checkoutPinned(
  "https://github.com/tumpel/dashboard.git",
  dashboardPin,
  join(root, "dashboard"),
  die,
);

const run = (args) => execFileSync("npm", args, { cwd: controlPlane, stdio: "inherit", timeout: 600_000 });
run(["ci", "--no-audit", "--no-fund"]);
run(["run", "deploy", "--", databaseId, dashboardCheckout]);
