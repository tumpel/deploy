import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY = "https://github.com/tumpel/control-plane.git";
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PINS = join(ROOT, "release-pins.json");

const pin = JSON.parse(readFileSync(PINS, "utf8")).controlPlane;
if (!/^[0-9a-f]{40}$/.test(String(pin))) throw new Error(`${PINS} names controlPlane ${pin}, not a commit sha`);

const SOURCE = join(ROOT, ".tmp", "control-plane", pin);
let source = SOURCE;

const run = (command, args, cwd) => {
  const result = spawnSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"], timeout: 600_000 });
  if (result.error) throw new Error(`${command} ${args[0]}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
};

const checkout = () => {
  if (existsSync(join(SOURCE, "node_modules"))) return;
  mkdirSync(dirname(SOURCE), { recursive: true });
  const staging = mkdtempSync(`${SOURCE}.partial-`);
  run("git", ["init", "--quiet"], staging);
  run("git", ["fetch", "--quiet", "--depth", "1", REPOSITORY, pin], staging);
  run("git", ["checkout", "--quiet", "FETCH_HEAD"], staging);
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], staging);
  try {
    renameSync(staging, SOURCE);
  } catch (error) {
    if (existsSync(join(SOURCE, "node_modules"))) {
      rmSync(staging, { recursive: true, force: true });
      return;
    }
    if (error.code === "ENOTEMPTY" || error.code === "EEXIST" || error.code === "ENOTDIR") {
      source = staging;
      return;
    }
    throw error;
  }
};

checkout();

export const controlPlaneModule = (path) => import(pathToFileURL(join(source, path)).href);

export const controlPlanePackage = (name) =>
  import(pathToFileURL(createRequire(join(source, "packages", "control-plane", "package.json")).resolve(name)).href);
