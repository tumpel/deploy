# Release

`release-pins.json` records the components of a dev release. The supervisor and CLI pins name GitHub releases. The control-plane, infra and dashboard pins name commits.

## Assemble a release candidate

The control plane sends a `component-released` dispatch after successful component workflows. `assemble-rc.yml` runs `npm run release:rc` and picks the newest supervisor and CLI releases and the newest successful `checks` commits on `main` of control-plane, infra and dashboard. Assembly refuses a control-plane channel floor above the proposed supervisor's channel version.

When the pins change, assembly commits them locally. It pushes the next RC tag and dispatches `release.yml` for that tag. After the dispatched run succeeds, assembly pushes the pin commit to `main`, triggering Workers Builds. If the pins already match and the commit already has a release tag, assembly stops. To preview assembly, select **Actions → assemble-rc → Run workflow** and enable **dry-run**. This prints the pin diff, proposed tag and planned release steps.

## Publish the manifest

`release.yml` runs on `v*` tags and can be dispatched manually. It defaults to dev. The publisher runs `npm run release:publish -- manifest` and reads these records from `tumpel-releases-<stage>`:

- `images.json` describes the published guest image release. Control-plane publishes it from an `images-vX.Y.Z` tag.
- `layer-lists/<controlPlane>.json` contains the harness layers for the exact `controlPlane` commit in `release-pins.json`. Control-plane publishes it from its [layers workflow](https://github.com/tumpel/control-plane/blob/main/.github/workflows/layers.yml). The release workflow expects amd64 records.

Publication requires both records. It uses the pinned control-plane schemas and protocol windows to validate them and the supervisor release. It verifies the pinned supervisor and CLI GitHub assets against their published SHA-256 files and confirms the supervisor digest in its `release.json`. RC binaries are accepted only in dev.

The publisher uploads `current.json` with Wrangler. Set the repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` to an account ID and an API token with permission to read and write objects in the release bucket. [Cloudflare R2 object commands](https://developers.cloudflare.com/workers/wrangler/commands/r2/#r2-object)

Publication is serialized per stage. A tag run refuses to replace a manifest from a newer descendant commit. A manual run on an ancestor skips the write. A tag run uses its tag as the manifest version and advances the `release` branch after publication. A manual run on a branch uses `0.0.0-<12-character commit>`.

The control plane serves the manifest at `GET /v1/releases/current`. An R2 notification prompts online hosts to check it. A host updates when the manifest offers a newer supervisor with a different digest for its architecture. The post-deploy proof runs from [tumpel/control-plane](https://github.com/tumpel/control-plane/blob/main/doc/test-host.md).
