#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { controlPlanePackage } from "./control-plane-source.mjs";

const { ImageReleaseSchema, ReleaseHarnessLayerSchema, ReleaseManifestSchema } =
  await controlPlanePackage("@tumpel/schemas");

const API = "https://api.cloudflare.com/client/v4";
const STAGE = process.env.TUMPEL_STAGE ?? "dev";
const BUCKET = `tumpel-releases-${STAGE}`;
const ENV_FILE = process.env.TUMPEL_CF_ENV ?? join(homedir(), ".config", "tumpel", "cf-env");
const PREFIXES = ["images/", "kernels/", "layers/", "oci/"];
const GRACE_MS = 24 * 60 * 60 * 1000;
const DELETE_BATCH = 10;
const BATCH_PAUSE_MS = 500;
const PAGE_PAUSE_MS = 1000;
const PROGRESS_EVERY = 50;
const GB = 1024 ** 3;

const die = (message) => {
  console.error(`release:prune: ${message}`);
  process.exit(1);
};

const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });

const settings = () => {
  if (!existsSync(ENV_FILE)) return {};
  return Object.fromEntries(
    readFileSync(ENV_FILE, "utf8")
      .split("\n")
      .map((line) => line.replace(/^export\s+/, ""))
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")).trim(),
        line
          .slice(line.indexOf("=") + 1)
          .trim()
          .replace(/^["']|["']$/g, ""),
      ]),
  );
};

const fileSettings = settings();
const token = process.env.CLOUDFLARE_API_TOKEN || fileSettings.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID || fileSettings.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account)
  die(`set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or write them to ${ENV_FILE} as doc/deploy.md describes`);

const objectPath = (key) => `/accounts/${account}/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`;

const call = async (method, path) => {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok && response.status !== 404)
    die(`${method} ${BUCKET} answered ${response.status}; the token needs Workers R2 Storage Write on ${BUCKET}`);
  return response;
};

const readJson = async (key) => {
  const response = await call("GET", objectPath(key));
  if (response.status === 404) return undefined;
  return response.json();
};

const listPrefix = async (prefix) => {
  const objects = [];
  let cursor;
  do {
    const query = new URLSearchParams({ prefix, per_page: "1000", ...(cursor ? { cursor } : {}) });
    const response = await call("GET", `/accounts/${account}/r2/buckets/${BUCKET}/objects?${query}`);
    const body = await response.json();
    objects.push(
      ...body.result.map((object) => ({
        key: object.key,
        size: Number(object.size),
        uploaded: Date.parse(object.last_modified),
      })),
    );
    cursor = body.result_info?.is_truncated ? body.result_info.cursor : undefined;
    if (cursor) await sleep(PAGE_PAUSE_MS);
  } while (cursor);
  return objects;
};

const arch = (architecture) => architecture.toLowerCase();
const layerPrefix = (layer) => `layers/${layer.harness}/${layer.harnessVersion}/${arch(layer.architecture)}`;

const baseKeys = (base) => [
  `images/base/${arch(base.architecture)}/${base.imageDigest}`,
  `images/base/${arch(base.architecture)}/${base.manifestDigest}`,
  `kernels/${arch(base.architecture)}/${base.kernelDigest}`,
];

const current = await readJson("current.json");
if (current === undefined) die(`${BUCKET} holds no current.json; publish a release first`);
const release = ReleaseManifestSchema.parse(current);
if (release.bases.length === 0 || release.images.length > 0)
  die(
    `current release ${release.releaseVersion} lists ${release.bases.length} bases and ${release.images.length} full images; prune only once a release boots from bases alone`,
  );
const staged = await readJson("images.json");
const stagedRelease = staged === undefined ? undefined : ImageReleaseSchema.parse(staged);
if (stagedRelease && stagedRelease.images.length > 0)
  die(
    `images.json holds image release ${stagedRelease.imageReleaseVersion} with ${stagedRelease.images.length} full images; prune only once it holds bases alone`,
  );

const kept = new Set([
  ...[...release.bases, ...(stagedRelease?.bases ?? [])].flatMap(baseKeys),
  ...release.harnessLayers.flatMap((layer) => [
    `${layerPrefix(layer)}/${layer.layerDigest}`,
    `${layerPrefix(layer)}/${layer.manifestDigest}`,
  ]),
]);

const now = Date.now();
const plan = [];
for (const prefix of PREFIXES) {
  const objects = await listPrefix(prefix);
  for (const object of objects) {
    if (object.key.includes("/recipes/") && !kept.has(object.key) && now - object.uploaded > GRACE_MS) {
      const layer = ReleaseHarnessLayerSchema.parse(await readJson(object.key));
      if (kept.has(`${layerPrefix(layer)}/${layer.layerDigest}`)) kept.add(object.key);
    }
    plan.push({ ...object, prefix, keep: kept.has(object.key) || now - object.uploaded <= GRACE_MS });
  }
  await sleep(PAGE_PAUSE_MS);
}

console.log(`release ${release.releaseVersion} in ${BUCKET}`);
for (const prefix of PREFIXES) {
  const total = (keep) => {
    const objects = plan.filter((object) => object.prefix === prefix && object.keep === keep);
    const bytes = objects.reduce((sum, object) => sum + object.size, 0);
    return `${objects.length} objects ${(bytes / GB).toFixed(2)} GB`;
  };
  console.log(`${prefix.padEnd(8)} keep ${total(true)}, delete ${total(false)}`);
}

const dead = plan.filter((object) => !object.keep);
if (!values.apply) {
  console.log(`dry run: ${dead.length} objects would be deleted; pass --apply to delete them`);
  process.exit(0);
}

for (let start = 0; start < dead.length; start += DELETE_BATCH) {
  for (const object of dead.slice(start, start + DELETE_BATCH)) await call("DELETE", objectPath(object.key));
  const done = Math.min(start + DELETE_BATCH, dead.length);
  if (done % PROGRESS_EVERY === 0 || done === dead.length) console.log(`deleted ${done} of ${dead.length}`);
  if (done < dead.length) await sleep(BATCH_PAUSE_MS);
}
