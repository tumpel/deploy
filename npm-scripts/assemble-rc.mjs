import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PINS_PATH = join(ROOT, "release-pins.json");
const RELEASE = /^\d+\.\d+\.\d+(-rc\.\d+)?$/;
const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;
const SHA = /^[0-9a-f]{40}$/;

const die = (message) => {
  console.error(`${basename(process.argv[1])}: ${message}`);
  process.exit(1);
};

const run = (command, args, timeout = 120_000, allowMainAdvance = false) => {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout,
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (result.error) die(`${command} ${args[0]}: ${result.error.message}`);
  if (
    allowMainAdvance &&
    result.status === 1 &&
    /^!\t[^\t]+\t\[(?:remote )?rejected\] \((?:stale info|failed to update ref)\)$/m.test(
      result.stdout,
    )
  )
    return null;
  if (result.status !== 0) die(`${command} ${args.join(" ")} exited with ${result.status}: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

const api = (path) => JSON.parse(run("gh", ["api", path]));

const identifiers = (version) => {
  const [core, pre] = version.split("-", 2);
  return { core: core.split(".").map(Number), pre: pre === undefined ? [] : pre.split(".") };
};

const compareIdentifier = (a, b) => {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);
  if (numeric.test(a)) return -1;
  if (numeric.test(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

const compareVersions = (a, b) => {
  const left = identifiers(a);
  const right = identifiers(b);
  for (let i = 0; i < 3; i++) if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const order = compareIdentifier(left.pre[i], right.pre[i]);
    if (order !== 0) return order;
  }
  return left.pre.length - right.pre.length;
};

export const latestRelease = (repository, pinned, runCommand = run) => {
  const releases = JSON.parse(
    runCommand("gh", ["api", `repos/${repository}/releases?per_page=100`, "--jq", "[.[] | {draft, tag_name}]"]),
  );
  const versions = releases
    .filter((release) => !release.draft)
    .map((release) => release.tag_name.replace(/^v/, ""))
    .filter((version) => RELEASE.test(version))
    .sort(compareVersions);
  const latest = versions.at(-1);
  if (latest === undefined) die(`${repository} has no published X.Y.Z or X.Y.Z-rc.N release`);
  if (compareVersions(latest, pinned) < 0)
    die(`the latest release of ${repository} is ${latest}, older than the pinned ${pinned}`);
  return latest;
};

export const latestCheckedCommit = (repository, pinned) => {
  if (!SHA.test(pinned)) die("The pinned commit is invalid; pin a full commit SHA.");
  const { workflow_runs: runs } = api(
    `repos/${repository}/actions/runs?branch=main&event=push&status=success&per_page=50`,
  );
  const sha = runs.find((run) => run.name === "checks")?.head_sha;
  if (sha === undefined) die(`${repository} has no main commit whose checks passed`);
  const { status } = api(`repos/${repository}/compare/${pinned}...${sha}`);
  if (status !== "ahead" && status !== "identical")
    die(`The newest passing commit for ${repository} regresses its pin; merge the component history first.`);
  return sha;
};

const pinnedFile = (repository, ref, path) => {
  const dir = mkdtempSync(join(tmpdir(), "pinned-"));
  run("git", ["-C", dir, "init", "--quiet"]);
  run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "--depth", "1", `https://github.com/${repository}.git`, ref]);
  return run("git", ["-C", dir, "show", `FETCH_HEAD:${path}`]);
};

const assertSupervisorFirst = ({ supervisor, controlPlane }) => {
  const source = pinnedFile("tumpel/control-plane", controlPlane, "packages/control-plane/src/channel/protocol.ts");
  const constant = (name) => source.match(new RegExp(`^export const ${name} = (\\w+);$`, "m"))?.[1];
  let oldest = constant("CHANNEL_PROTOCOL_OLDEST");
  if (oldest === undefined) return;
  while (!/^\d+$/.test(oldest)) oldest = constant(oldest) ?? die(`control plane ${controlPlane} names no ${oldest}`);
  const channel =
    pinnedFile("tumpel/supervisor", `refs/tags/v${supervisor}`, "crates/tumpel-channel/src/lib.rs").match(
      /^pub const CHANNEL_VERSION: u16 = (\d+);$/m,
    )?.[1] ?? die(`supervisor ${supervisor} names no CHANNEL_VERSION`);
  if (Number(channel) < Number(oldest))
    die(
      `control plane ${controlPlane} needs channel protocol ${oldest}, but supervisor ${supervisor} speaks ${channel}; release a supervisor that speaks ${oldest} first.`,
    );
};

const nextTag = () => {
  const tags = run("git", ["tag", "--list", "v*"])
    .split("\n")
    .filter((tag) => RELEASE_TAG.test(tag))
    .sort((a, b) => compareVersions(a.slice(1), b.slice(1)));
  const last = tags.at(-1);
  if (last === undefined) die("the repository holds no vX.Y.Z or vX.Y.Z-rc.N tag to continue from");
  const [, major, minor, patch, rc] = RELEASE_TAG.exec(last);
  if (rc !== undefined) return { last, next: `v${major}.${minor}.${patch}-rc.${Number(rc) + 1}` };
  return { last, next: `v${major}.${minor}.${Number(patch) + 1}-rc.1` };
};

const main = () => {
  const dryRun = process.argv.includes("--dry-run");
  const pins = JSON.parse(readFileSync(PINS_PATH, "utf8"));
  const stage = process.env.TUMPEL_STAGE ?? "dev";
  const SOURCES = {
    supervisor: (pinned) => latestRelease("tumpel/supervisor", pinned),
    cli: (pinned) => latestRelease("tumpel/cli", pinned),
    controlPlane: (pinned) => latestCheckedCommit("tumpel/control-plane", pinned),
    dashboard: (pinned) => latestCheckedCommit("tumpel/dashboard", pinned),
    infra: (pinned) => latestCheckedCommit("tumpel/infra", pinned),
  };
  const unknown = Object.keys(pins).filter((name) => !(name in SOURCES));
  if (unknown.length > 0)
    die(`release-pins.json names ${unknown.join(", ")}, which this script has no release source for`);

  const assembled = Object.fromEntries(Object.entries(pins).map(([name, pinned]) => [name, SOURCES[name](pinned)]));
  const changed = Object.keys(pins).filter((name) => assembled[name] !== pins[name]);
  for (const name of Object.keys(pins))
    console.log(
      changed.includes(name) ? `- ${name}: ${pins[name]}\n+ ${name}: ${assembled[name]}` : `  ${name}: ${pins[name]}`,
    );

  assertSupervisorFirst(assembled);

  const { last, next } = nextTag();
  const headTagged = run("git", ["tag", "--points-at", "HEAD"])
    .split("\n")
    .some((tag) => RELEASE_TAG.test(tag));
  const tag = changed.length === 0 && headTagged ? "" : next;
  console.log(
    tag === "" ? `no new RC: the pins are current and HEAD carries a release tag` : `RC ${tag} follows ${last}`,
  );

  if (tag === "") return;
  if (dryRun) {
    console.log(`would push ${tag} and dispatch release.yml for ${stage}`);
    if (changed.length > 0) console.log("would push the pin commit to main after release.yml succeeds");
    return;
  }
  run("git", ["checkout", "--detach"]);
  if (changed.length > 0) {
    writeFileSync(PINS_PATH, `${JSON.stringify(assembled, null, 2)}\n`);
    run("git", ["config", "user.name", "github-actions[bot]"]);
    run("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
    run("git", ["add", "release-pins.json"]);
    run("git", ["commit", "-m", `chore(release): pin the latest releases for ${tag}`]);
  }
  run("git", ["tag", tag]);
  run("git", ["push", "origin", `refs/tags/${tag}`]);
  const { workflow_run_id: runId, html_url: runUrl } = JSON.parse(
    run("gh", [
      "api",
      "repos/{owner}/{repo}/actions/workflows/release.yml/dispatches",
      "-H",
      "X-GitHub-Api-Version: 2022-11-28",
      "-f",
      `ref=${tag}`,
      "-f",
      `inputs[stage]=${stage}`,
      "-F",
      "return_run_details=true",
    ]),
  );
  console.log(`waiting for ${runUrl} to publish current.json`);
  run("gh", ["run", "watch", String(runId), "--exit-status", "--interval", "15"], 65 * 60_000);

  if (changed.length > 0) {
    const published = `refs/tags/${tag}`;
    let previousMain;
    while (true) {
      run("git", ["fetch", "--no-tags", "origin", "refs/heads/main"]);
      const currentMain = run("git", ["rev-parse", "FETCH_HEAD"]);
      if (currentMain === previousMain) die("the pin push was rejected without an advance of main");
      run("git", ["checkout", "--detach", currentMain]);
      // Future releases must descend from the exact commit release.yml promoted.
      run("git", ["merge", "--ff", "--no-edit", published]);
      if (run("git", ["diff", "--name-only", published, "HEAD", "--", "release-pins.json"]) !== "")
        die(`the merged pins do not match ${tag}`);
      run("git", ["merge-base", "--is-ancestor", currentMain, "HEAD"]);
      const lease = `--force-with-lease=refs/heads/main:${currentMain}`;
      if (run("git", ["push", "--porcelain", lease, "origin", "HEAD:refs/heads/main"], 120_000, true) !== null) break;
      previousMain = currentMain;
    }
  }
};
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
