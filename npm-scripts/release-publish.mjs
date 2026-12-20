#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CLI_REPOSITORY,
  cliAsset,
  downloadAsset,
  RELEASE_CACHE,
  releasePins,
  SUPERVISOR_REPOSITORY,
  supervisorAsset,
  supervisorRefusal,
  supervisorRelease,
} from "./release-download.mjs";

const CURRENT = "current.json";
const IMAGE_RELEASE = "images.json";
const MONOREPO_LAST_RELEASE = "520a197fead3e84d534578cfcdb9c14c0f95a185";
const ENABLED = process.env.BUILD_ARM64 === "true" ? ["Amd64", "Arm64"] : ["Amd64"];

const die = (message) => {
  console.error(`release:publish: ${message}`);
  process.exit(1);
};

const [command, ...args] = process.argv.slice(2);
if (!["check", "manifest"].includes(command) || args.length !== 0)
  die(`usage: ${basename(process.argv[1])} check|manifest`);

const required = (name) => {
  const value = process.env[name];
  if (!value) die(`${name} is not set; the release workflow passes it from the repository secret of the same name`);
  return value;
};

const stage = process.env.TUMPEL_STAGE || "dev";
const bucket = `tumpel-releases-${stage}`;
const accountId = required("CLOUDFLARE_ACCOUNT_ID");
const token = required("CLOUDFLARE_API_TOKEN");
const controlPlane = resolve(required("CONTROL_PLANE_DIR"));
const controlPlanePin = JSON.parse(readFileSync("release-pins.json", "utf8")).controlPlane;
const checkedOut = spawnSync("git", ["rev-parse", "HEAD"], {
  cwd: controlPlane,
  encoding: "utf8",
}).stdout?.trim();
if (checkedOut !== controlPlanePin)
  die(`${controlPlane} holds ${checkedOut}, not the pinned control plane ${controlPlanePin}`);
const objectUrl = (key) =>
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${key}`;
const {
  ChannelProtocol,
  GuestProtocol,
  ImageReleaseSchema,
  ReleaseHarnessLayerSchema,
  ReleaseManifestSchema,
  SupervisorReleaseSchema,
} = await import(
  pathToFileURL(
    createRequire(join(controlPlane, "packages", "control-plane", "package.json")).resolve("@tumpel/schemas"),
  ).href
);

const readJson = async (key) => {
  const response = await fetch(objectUrl(key), {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) die(`GET ${bucket}/${key} answered ${response.status}: ${await response.text()}`);
  return response.json();
};

const headCommit = () => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const result = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  if (result.status !== 0) die("git rev-parse HEAD failed; run in the repository or set GITHUB_SHA");
  return result.stdout.trim();
};

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

const supersededBy = (commit, published) => {
  if (published === commit || published === MONOREPO_LAST_RELEASE) return false;
  if (git("cat-file", "-e", `${published}^{commit}`).status !== 0)
    return die(
      `${bucket}/${CURRENT} holds commit ${published}, which this checkout does not know; publish only from a commit of this repository, or fetch the branch that holds ${published}`,
    );
  const ancestor = git("merge-base", "--is-ancestor", commit, published);
  if (ancestor.status === 0) return true;
  if (ancestor.status === 1) return false;
  return die(
    `git merge-base --is-ancestor ${commit} ${published} failed: ${ancestor.stderr.trim()}; check out the full history (fetch-depth 0)`,
  );
};

const pinnedBinaries = async (imageGuestProtocolVersion, antigravity) => {
  const pins = releasePins();
  const release = await supervisorRelease(pins.supervisor, SupervisorReleaseSchema);
  const refusal = supervisorRefusal(release, ChannelProtocol, GuestProtocol, imageGuestProtocolVersion, antigravity);
  if (refusal !== undefined) die(refusal);
  const pinned = async (architecture) => {
    const listed = release.binaries.find((binary) => binary.architecture === architecture);
    if (!listed) die(`supervisor ${pins.supervisor} carries no ${architecture} binary; pin a release that does`);
    const [supervisor, cli] = await Promise.all([
      downloadAsset(SUPERVISOR_REPOSITORY, pins.supervisor, supervisorAsset(architecture), RELEASE_CACHE),
      downloadAsset(CLI_REPOSITORY, pins.cli, cliAsset(architecture), RELEASE_CACHE),
    ]);
    if (supervisor.digest !== listed.sha256)
      die(
        `release.json of supervisor ${pins.supervisor} names sha256 ${listed.sha256}, the asset is ${supervisor.digest}; pin a release whose assets match`,
      );
    console.log(
      `supervisor ${pins.supervisor} ${architecture} ${supervisor.digest}, CLI ${pins.cli} ${architecture} ${cli.digest}`,
    );
    return {
      supervisor: {
        architecture,
        sha256: supervisor.digest,
        sizeBytes: supervisor.sizeBytes,
        supervisorVersion: pins.supervisor,
        downloadUrl: supervisor.url,
        guestProtocolVersion: release.guestProtocolVersion,
      },
      cli: {
        architecture,
        sha256: cli.digest,
        sizeBytes: cli.sizeBytes,
        cliVersion: pins.cli,
        downloadUrl: cli.url,
      },
    };
  };
  const binaries = await Promise.all(ENABLED.map(pinned));
  return {
    pins,
    channelProtocolVersion: release.channelProtocolVersion,
    supervisors: binaries.map((binary) => binary.supervisor),
    clis: binaries.map((binary) => binary.cli),
  };
};

const commit = headCommit();
const current = await readJson(CURRENT);
if (current !== undefined) {
  const published = ReleaseManifestSchema.pick({ commit: true }).parse(current).commit;
  if (supersededBy(commit, published)) {
    if (process.env.GITHUB_REF_TYPE === "tag")
      die(`${bucket}/${CURRENT} holds ${published}, which descends from ${commit}; tag a newer commit`);
    console.log(`kept ${bucket}/${CURRENT}: it holds ${published}, which descends from ${commit}`);
    if (command === "check") appendFileSync(required("GITHUB_OUTPUT"), "superseded=true\n");
    process.exit(0);
  }
}
if (command === "check") {
  console.log(`${commit} is not superseded by ${bucket}/${CURRENT}`);
  process.exit(0);
}

const layerKey = `layer-lists/${controlPlanePin}.json`;
const layerList = await readJson(layerKey);
if (layerList === undefined)
  die(
    `Missing pinned control-plane layer list at ${bucket}/${layerKey}. ` +
      `Ask ops to run the layer producer for commit ${controlPlanePin}, publish the list and its referenced layers to ${bucket}, and then rerun the release workflow.`,
  );
const { commit: layerCommit, harnessLayers: publishedLayers } = ReleaseManifestSchema.pick({ commit: true })
  .extend({ harnessLayers: ReleaseHarnessLayerSchema.array() })
  .parse(layerList);
if (layerCommit !== controlPlanePin) die(`${bucket}/${layerKey} names control-plane commit ${layerCommit}`);
const harnessLayers = publishedLayers.filter((layer) => ENABLED.includes(layer.architecture));
for (const architecture of ENABLED) {
  if (!harnessLayers.some((layer) => layer.architecture === architecture))
    die(`${bucket}/${layerKey} holds no ${architecture} layers`);
}

const imageRelease = await readJson(IMAGE_RELEASE);
if (imageRelease === undefined)
  die(`${bucket}/${IMAGE_RELEASE} does not exist; publish a guest image release from tumpel/control-plane first`);
const { imageReleaseVersion, guestProtocolVersion, images, bases } = ImageReleaseSchema.pick({
  imageReleaseVersion: true,
  guestProtocolVersion: true,
  images: true,
  bases: true,
}).parse(imageRelease);
if (guestProtocolVersion < GuestProtocol.Oldest || guestProtocolVersion > GuestProtocol.Version)
  die(
    `${bucket}/${IMAGE_RELEASE} holds ${imageReleaseVersion}, whose guests speak guest protocol ${guestProtocolVersion}, and the pinned control plane accepts ${GuestProtocol.Oldest} to ${GuestProtocol.Version}; publish matching images from tumpel/control-plane`,
  );
for (const bound of ["Oldest", "Version"])
  if (!Number.isInteger(ChannelProtocol?.[bound]))
    die(`the pinned control plane's @tumpel/schemas exports no integer ChannelProtocol.${bound}`);
const { pins, channelProtocolVersion, supervisors, clis } = await pinnedBinaries(
  guestProtocolVersion,
  harnessLayers.some((layer) => layer.harness === "Antigravity"),
);
const releaseVersion =
  process.env.GITHUB_REF_TYPE === "tag" ? required("GITHUB_REF_NAME") : `0.0.0-${commit.slice(0, 12)}`;
const manifest = ReleaseManifestSchema.parse({
  releaseVersion,
  commit,
  channelProtocolVersion,
  supervisors,
  clis,
  images,
  harnessLayers,
  bases,
});
const put = await fetch(objectUrl(CURRENT), {
  method: "PUT",
  headers: {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "cache-control": "no-cache",
  },
  body: `${JSON.stringify(manifest, null, 2)}\n`,
  signal: AbortSignal.timeout(30_000),
});
if (!put.ok) die(`PUT ${bucket}/${CURRENT} answered ${put.status}: ${await put.text()}`);
console.log(
  `published ${bucket}/${CURRENT} for ${releaseVersion} with supervisor ${pins.supervisor}, CLI ${pins.cli} and the images of ${imageReleaseVersion}`,
);
