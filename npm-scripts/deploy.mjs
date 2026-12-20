#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

const hasDeployScript = JSON.parse(readFileSync(join(controlPlane, "package.json"), "utf8")).scripts?.deploy !== undefined;
if (!hasDeployScript) {
  execFileSync("node", [join(dirname(fileURLToPath(import.meta.url)), "deploy-legacy.mjs"), databaseId], { stdio: "inherit" });
  process.exit(0);
}
const run = (args) => execFileSync("npm", args, { cwd: controlPlane, stdio: "inherit", timeout: 600_000 });
run(["ci", "--no-audit", "--no-fund"]);
run(["run", "deploy", "--", databaseId, dashboardCheckout]);
