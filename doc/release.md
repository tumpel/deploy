# Release

`release-pins.json` records the components of a dev release. The supervisor and CLI pins name GitHub releases. The control-plane, infra and dashboard pins name commits.

## Assemble a release candidate

The control plane sends a `component-released` dispatch after successful component workflows. `assemble-rc.yml` runs `npm run release:rc` and picks the newest supervisor and CLI releases and the newest successful `checks` commits on `main` of control-plane, infra and dashboard. Assembly refuses a control-plane channel floor above the proposed supervisor's channel version.

When the pins change, assembly commits them to `main`. It tags the next RC and starts `release.yml`. If the pins already match and the commit already has a release tag, assembly stops. To preview assembly, select **Actions → assemble-rc → Run workflow** and enable **dry-run**. This prints the pin diff and proposed tag.

## Publish the manifest

`release.yml` runs on `v*` tags and can be dispatched manually. It defaults to dev. The publisher runs `npm run release:publish -- manifest` and reads these records from `tumpel-releases-<stage>`:

- `images.json` describes the published guest image release. Control-plane publishes it from an `images-vX.Y.Z` tag.
- `layer-lists/<controlPlane>.json` contains the harness layers for the exact `controlPlane` commit in `release-pins.json`. Control-plane publishes it from its [layers workflow](https://github.com/tumpel/control-plane/blob/main/.github/workflows/layers.yml). The release workflow expects amd64 records.

Publication requires both records. It uses the pinned control-plane schemas and protocol windows to validate them and the supervisor release. It verifies the pinned supervisor and CLI GitHub assets against their published SHA-256 files and confirms the supervisor digest in its `release.json`. RC binaries are accepted only in dev.

The publisher reads release records through the Cloudflare REST API and uploads `current.json` with Wrangler. In `tumpel/deploy`, set the GitHub Actions repository secrets `CLOUDFLARE_ACCOUNT_ID` to the release bucket's account ID and `CLOUDFLARE_API_TOKEN` to a Cloudflare API token with **Workers R2 Storage Write** on that account. The R2 S3 access key pair used by artifact producers only authenticates to the S3-compatible API. Once the repository secrets are configured, rerun the failed release workflow from its tag. [Cloudflare R2 authentication](https://developers.cloudflare.com/r2/api/tokens/)

Publication is serialized per stage. A tag run refuses to replace a manifest from a newer descendant commit. A manual run on an ancestor skips the write. A tag run uses its tag as the manifest version and advances the `release` branch after publication. A manual run on a branch uses `0.0.0-<12-character commit>`.

The control plane serves the manifest at `GET /v1/releases/current`. An R2 notification prompts online hosts to check it. A host updates when the manifest offers a newer supervisor with a different digest for its architecture. The post-deploy proof runs from [tumpel/control-plane](https://github.com/tumpel/control-plane/blob/main/doc/test-host.md).
