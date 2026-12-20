# tumpel/deploy

This repository releases tumpel to dev. `release-pins.json` records the supervisor and CLI versions and the control-plane, dashboard and infra commits.

1. `assemble-rc` resolves the component versions after a `component-released` dispatch. It pushes the pin commit to `main`, tags it as the release candidate and runs the release workflow for it.
2. The release workflow runs on each push to `main` that changes `release-pins.json`. It applies the pinned infra with OpenTofu, deploys `tumpel-infra-dev`, `tumpel-control-plane-dev` and `tumpel-dashboard-dev` with Wrangler, publishes `current.json` and advances the `release` branch to the published tag.

See [Release](doc/release.md) for the details. Control-plane owns the [guest image, harness layer and proof tooling](https://github.com/tumpel/control-plane).
