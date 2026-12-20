import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const PINS_PATH = join(ROOT, "release-pins.json");
export const RELEASE_CACHE = process.env.TUMPEL_RELEASE_CACHE ?? join(ROOT, ".tmp", "releases");
const VERSION = /^\d+\.\d+\.\d+$/;
const CANDIDATE = /^\d+\.\d+\.\d+-rc\.\d+$/;

export const SUPERVISOR_REPOSITORY = "tumpel/supervisor";
export const CLI_REPOSITORY = "tumpel/cli";

const MACHINES = { Amd64: "x86_64", Arm64: "aarch64" };

export const supervisorAsset = (architecture) => `tumpel-supervisor-${MACHINES[architecture]}-linux`;

export const cliAsset = (architecture) => `tumpel-${MACHINES[architecture]}-linux`;

export const releaseAssetUrl = (repository, version, asset) =>
  `https://github.com/${repository}/releases/download/v${version}/${asset}`;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const cached = (path, digest) => existsSync(path) && sha256(readFileSync(path)) === digest;

export const fetchVerified = async (url, digest, path, fix, headers = {}) => {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`GET ${url} answered ${response.status}: ${await response.text()}`);
  const body = Buffer.from(await response.arrayBuffer());
  const actual = sha256(body);
  if (actual !== digest) throw new Error(`GET ${url} returned sha256 ${actual}, expected ${digest}; ${fix}`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body, { mode: 0o755 });
  return path;
};

const checkedPin = (name, repository, version, stage) => {
  if (VERSION.test(String(version))) return;
  if (!CANDIDATE.test(String(version)))
    throw new Error(`${PINS_PATH} names ${name} ${version}, not X.Y.Z or X.Y.Z-rc.N; pin a release of ${repository}`);
  if (stage !== "dev")
    throw new Error(
      `${PINS_PATH} names the ${name} release candidate ${version}, and only stage dev runs release candidates; pin a stable X.Y.Z for ${stage}`,
    );
};

export const checkedPins = (pins, stage) => {
  checkedPin("supervisor", SUPERVISOR_REPOSITORY, pins.supervisor, stage);
  checkedPin("cli", CLI_REPOSITORY, pins.cli, stage);
  return { supervisor: pins.supervisor, cli: pins.cli };
};

export const releasePins = () =>
  checkedPins(JSON.parse(readFileSync(PINS_PATH, "utf8")), process.env.TUMPEL_STAGE || "dev");

const fetched = async (url, fix) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} answered ${response.status}; ${fix}`);
  return response;
};

export const downloadAsset = async (repository, version, asset, cacheDir) => {
  const url = releaseAssetUrl(repository, version, asset);
  const fix = `pin a release of ${repository} in ${PINS_PATH} that attaches ${asset} and ${asset}.sha256`;
  const digest = (await (await fetched(`${url}.sha256`, fix)).text()).split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`${url}.sha256 holds no sha256; ${fix}`);
  const path = join(cacheDir, repository, `v${version}`, asset);
  if (!cached(path, digest)) await fetchVerified(url, digest, path, fix);
  return { url, path, digest, sizeBytes: statSync(path).size };
};

export const supervisorRelease = async (version, schema) => {
  const url = releaseAssetUrl(SUPERVISOR_REPOSITORY, version, "release.json");
  const fix = `pin a release of ${SUPERVISOR_REPOSITORY} in ${PINS_PATH} that attaches release.json`;
  const release = schema.parse(await (await fetched(url, fix)).json());
  if (release.supervisorVersion !== version)
    throw new Error(`${url} names supervisor ${release.supervisorVersion}, not ${version}; ${fix}`);
  return release;
};

const overlaps = (oldest, version, window) => oldest <= window.Version && version >= window.Oldest;

const ANTIGRAVITY_CHANNEL = 50;
const ANTIGRAVITY_GUEST = 17;

export const supervisorRefusal = (release, channel, guest, imageGuestProtocolVersion, antigravity = false) => {
  const pinned = `supervisor ${release.supervisorVersion}`;
  const fix = `pin a supervisor release in ${PINS_PATH} whose window meets it`;
  if (!overlaps(release.channelProtocolOldest, release.channelProtocolVersion, channel))
    return `${pinned} speaks channel protocol ${release.channelProtocolOldest} to ${release.channelProtocolVersion}, and the pinned control plane accepts ${channel.Oldest} to ${channel.Version}; ${fix}`;
  if (!overlaps(release.guestProtocolOldest, release.guestProtocolVersion, guest))
    return `${pinned} speaks guest protocol ${release.guestProtocolOldest} to ${release.guestProtocolVersion}, and this commit speaks ${guest.Oldest} to ${guest.Version}; ${fix}`;
  if (
    imageGuestProtocolVersion < release.guestProtocolOldest ||
    imageGuestProtocolVersion > release.guestProtocolVersion
  )
    return `${pinned} speaks guest protocol ${release.guestProtocolOldest} to ${release.guestProtocolVersion}, and the guests of the image release speak ${imageGuestProtocolVersion}; ${fix}, or publish matching images from tumpel/control-plane`;
  if (
    antigravity &&
    (release.channelProtocolVersion < ANTIGRAVITY_CHANNEL ||
      release.guestProtocolOldest > ANTIGRAVITY_GUEST ||
      release.guestProtocolVersion < ANTIGRAVITY_GUEST)
  )
    return `the pinned control plane lists Antigravity, which needs channel protocol ${ANTIGRAVITY_CHANNEL} and guest protocol ${ANTIGRAVITY_GUEST}, and ${pinned} speaks channel ${release.channelProtocolVersion} and guest ${release.guestProtocolOldest} to ${release.guestProtocolVersion}; ${fix}`;
  return undefined;
};
