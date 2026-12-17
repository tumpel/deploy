# tumpel/deploy

tumpel/deploy assembles tumpel releases and deploys them to the `dev` stage. `release-pins.json` names the version of each component that `dev` runs. `dev` is the only stage: it serves the API on https://api.dev.tumpel.dev and the dashboard on https://dev.tumpel.dev.

## From merge to dev

1. A pull request merges to `main` of a component repository. The `checks` workflow of control-plane, infra or dashboard, or the `release` workflow of supervisor or cli, succeeds.
2. The control plane receives the `workflow_run` webhook of the tumpel-dev GitHub App. It sends a `repository_dispatch` of type `component-released` to tumpel/deploy.
3. `assemble-rc.yml` moves each pin in `release-pins.json` to the newest supervisor and cli release and the newest `main` commit of control-plane, infra and dashboard whose checks passed. It commits the pins to `main`, pushes the next release candidate tag, such as `v0.2.50-rc.270`, and starts `release.yml` on that tag. When no pin changed and `main` already carries a tag, it stops.
4. `release.yml` builds the missing harness layers and writes `current.json` to the R2 bucket `tumpel-releases-dev`. Hosts read `current.json` and update their supervisor. The workflow then moves the branch `release` to the tag.
5. The pin commit on `main` starts the Cloudflare Workers Builds projects. `tumpel-infra` applies the pinned tumpel/infra commit and deploys the Worker `tumpel-infra-dev`. `tumpel` deploys the Workers `tumpel-dashboard-dev` and `tumpel-control-plane-dev` from the pinned commits.

Steps 4 and 5 run side by side. The workflows authenticate with the repository's `GITHUB_TOKEN` and three repository secrets that write the R2 bucket. No workflow runs on a schedule. To assemble by hand, run assemble-rc from the Actions tab. Its `dry-run` input prints the pin diff and the next tag without writing them.

## What is deployed

- `release-pins.json` on `main` names the supervisor and cli releases and the control-plane, infra and dashboard commits.
- `GET https://api.dev.tumpel.dev/v1/releases/current` returns `current.json`: the release tag, its commit, and the supervisor and cli binaries hosts install.
- The branch `release` points at the last published tag.
- The Cloudflare dashboard lists the Workers Builds deployments of each Worker.

[doc/release.md](doc/release.md) covers the release pipeline in detail, and [doc/deploy.md](doc/deploy.md) the stage layout and its bootstrap.

## Repositories

| Repository                                                            | Purpose                                                                                |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [tumpel/control-plane](https://github.com/tumpel/control-plane)       | The Cloudflare Worker API that runs agent sessions.                                    |
| [tumpel/supervisor](https://github.com/tumpel/supervisor)             | The host supervisor, its guest agent and the host channel crates.                      |
| [tumpel/protocol](https://github.com/tumpel/protocol)                 | TypeSpec for the API and host channel, with the generated Rust crate and npm packages. |
| [tumpel/dashboard](https://github.com/tumpel/dashboard)               | The web dashboard and the shared page shell.                                           |
| [tumpel/cli](https://github.com/tumpel/cli)                           | The `tumpel` command line client.                                                      |
| [tumpel/infra](https://github.com/tumpel/infra)                       | OpenTofu infrastructure on Cloudflare.                                                 |
| [tumpel/workflows](https://github.com/tumpel/workflows)               | Reusable GitHub Actions workflows for prebuilds.                                       |
| [tumpel/prebuild-fixture](https://github.com/tumpel/prebuild-fixture) | The fixture repository for step 16 of the end-to-end proof.                            |
| [tumpel/.github](https://github.com/tumpel/.github)                   | The organization profile and the design and product docs.                              |
