# Release

`release-pins.json` records the components of a dev release. The supervisor and CLI pins name GitHub releases. The control-plane and dashboard pins name commits.

## Assemble a release candidate

The control plane sends a `component-released` dispatch after successful component workflows. `assemble-rc.yml` runs `npm run release:rc` and picks the newest supervisor and CLI releases and the newest successful `checks` commits on `main` of control-plane and dashboard. Assembly refuses a control-plane channel floor above the proposed supervisor's channel version.

When the pins change, assembly commits them locally. It pushes the next RC tag and dispatches `release.yml` for that tag. After the dispatched run succeeds, assembly pushes the pin commit to `main`. If the pins already match and the commit already has a release tag, assembly stops. To preview assembly, select **Actions → assemble-rc → Run workflow** and enable **dry-run**. This prints the pin diff, proposed tag and planned release steps.

## Deploy and publish

`release.yml` runs on `v*` tags and can be dispatched manually. It checks out the pinned control plane and dashboard and runs these steps on GitHub Actions:

1. Wrangler deploys `packages/infra-worker` as `tumpel-infra-dev`.
2. The control plane's `npm run deploy` applies the D1 migrations and deploys `tumpel-dashboard-dev` and `tumpel-control-plane-dev`. It reads the infra outputs from `tumpel-builder-secrets/infra-outputs-dev.json`.
3. `npm run release:publish -- manifest` writes `current.json` to `tumpel-releases-dev`.

The repository secret `CLOUDFLARE_API_TOKEN` holds the account-owned token `tumpel-deploy-release`, which `cloudflare-builds-bootstrap` mints. `CLOUDFLARE_ACCOUNT_ID` names the tumpel account.

The publisher reads `images.json` and `layer-lists/<controlPlane>.json` from `tumpel-releases-dev`. Control-plane publishes both. Publication validates them and the supervisor release against the pinned control-plane schemas and protocol windows. It verifies the pinned supervisor and CLI GitHub assets against their published SHA-256 files and confirms the supervisor digest in its `release.json`.

A tag run refuses to replace a manifest from a newer descendant commit. A manual run on an ancestor skips the write. A tag run uses its tag as the manifest version and advances the `release` branch after publication. A manual run on a branch uses `0.0.0-<12-character commit>`.

The control plane serves the manifest at `GET /v1/releases/current`. An R2 notification prompts online hosts to check it. A host updates when the manifest offers a newer supervisor with a different digest for its architecture. For dev, the API serves `https://api.dev.tumpel.dev` and the dashboard serves `https://dev.tumpel.dev`.
