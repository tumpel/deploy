# tumpel/deploy

This repository assembles release candidates, publishes `current.json` to R2 and drives the Cloudflare Workers Builds for dev. `release-pins.json` records the supervisor and CLI versions and the control-plane, dashboard and infra commits.

1. `assemble-rc` resolves the component versions after a `component-released` dispatch. It commits any pin changes locally, pushes the release candidate tag and starts the release workflow.
2. The release workflow reads the guest image record and the pinned control-plane commit's harness layer list from R2. It verifies the pinned binaries, publishes `current.json` and advances the `release` branch to the published tag. Hosts read the manifest to update their supervisor.
3. After the release workflow succeeds, `assemble-rc` pushes the pin commit to `main`. Cloudflare Workers Builds uses that commit to apply infra and deploy the control plane and dashboard.

See [Release](doc/release.md) for assembly and publication and [Deploy](doc/deploy.md) for the Workers Builds handoff. Control-plane owns the [guest image, harness layer and proof tooling](https://github.com/tumpel/control-plane).
