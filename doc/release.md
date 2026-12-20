# Release

`release-pins.json` records the components of a dev release. The supervisor and CLI pins name GitHub releases. The control-plane, dashboard and infra pins name commits.

## Assemble a release candidate

The control plane sends a `component-released` dispatch after successful component workflows. `assemble-rc.yml` runs `npm run release:rc` and picks the newest supervisor and CLI releases and the newest successful `checks` commits on `main` of control-plane, dashboard and infra. Assembly refuses a control-plane channel floor above the proposed supervisor's channel version.

When the pins change, assembly commits them and pushes the commit to `main`. It then tags that commit with the next RC tag and calls `release.yml` for it. The pushes use `GITHUB_TOKEN`, which starts no workflow, so this call is the only release run for them. If `main` moved during assembly, the push fails and the next dispatch assembles again. If the pins already match and the commit already has a release tag, assembly stops. To preview assembly, select **Actions → assemble-rc → Run workflow** and enable **dry-run**. This prints the pin diff, proposed tag and planned release steps.

## Deploy and publish

`release.yml` runs on every push to `main` that changes `release-pins.json`, and when assembly calls it. It checks out the pinned control plane, dashboard and infra and runs these steps on GitHub Actions:

1. `npm run release:publish -- check` stops a release that the live `current.json` supersedes, before anything in Cloudflare changes.
2. Wrangler uploads the control plane as an undeployed version. Cloudflare refuses a Worker whose startup exceeds the CPU limit (error 10021), so the run stops before it changes dev. The control plane at the current pin fails this check until tumpel/control-plane#604 lands and the pin advances.
3. `npm-scripts/deploy-infra.mjs` applies the pinned tumpel/infra with OpenTofu, checks its D1 database ID, sets the control-plane secrets and writes `tumpel-builder-secrets/infra-outputs-dev.json`.
4. Wrangler deploys `packages/infra-worker` as `tumpel-infra-dev`.
5. The control plane's `npm run deploy` applies the D1 migrations and deploys `tumpel-dashboard-dev` and `tumpel-control-plane-dev` with those infra outputs.
6. `npm run release:publish -- manifest` writes `current.json` to `tumpel-releases-dev`.

The OpenTofu apply also needs the repository secrets `TFSTATE_ACCESS_KEY_ID`, `TFSTATE_SECRET_ACCESS_KEY`, `TUMPEL_APPROVER_EMAILS` and `TUMPEL_BOOTSTRAP_API_TOKEN`.

The repository secret `CLOUDFLARE_API_TOKEN` holds the account-owned token `tumpel-deploy-release`, which `cloudflare-builds-bootstrap` mints. `CLOUDFLARE_ACCOUNT_ID` names the tumpel account.

The publisher reads `images.json` and `layer-lists/<controlPlane>.json` from `tumpel-releases-dev`. Control-plane publishes both. Publication validates them and the supervisor release against the pinned control-plane schemas and protocol windows. It verifies the pinned supervisor and CLI GitHub assets against their published SHA-256 files and confirms the supervisor digest in its `release.json`.

Each step runs only after the steps before it succeed, so a failed deploy never publishes `current.json`. A run on a commit with an RC tag refuses to replace a manifest from a newer descendant commit. It uses its tag as the manifest version and advances the `release` branch after publication. A run on an untagged commit skips the write when the live manifest descends from it, and uses `0.0.0-<12-character commit>` as the version.

The control plane serves the manifest at `GET /v1/releases/current`. An R2 notification prompts online hosts to check it. A host updates when the manifest offers a newer supervisor with a different digest for its architecture. For dev, the API serves `https://api.dev.tumpel.dev` and the dashboard serves `https://dev.tumpel.dev`.
