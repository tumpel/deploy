# Deploy

Cloudflare Workers Builds watches `main` of tumpel/deploy. The pin commit starts the Worker deployments independently of the [release publication](release.md).

| Project | Command | Responsibility |
| --- | --- | --- |
| `tumpel-infra` | `npm run deploy:infra` | Applies the pinned infra configuration and supplies the outputs and secrets used by the Worker deploy. The project's deploy step publishes `tumpel-infra-dev`. |
| `tumpel` | `npm run deploy:code` | Checks out the pinned control plane and dashboard. Control-plane's deploy command applies D1 migrations and deploys the dashboard and API Workers. Pins predating that command use the existing deploy path. |

The infra build writes `infra-outputs-<stage>.json` to the private `tumpel-builder-secrets` bucket. The code deploy reads it and checks the D1 database ID before deploying. On a new stage, run the infra build, let the code build create the Workers, then rerun the infra build to attach custom domains and set Worker secrets.

`cloudflare-builds-bootstrap` manages the Workers Builds triggers and their build variables. Infrastructure and stage setup are maintained in [tumpel/infra](https://github.com/tumpel/infra).

For dev, the API serves `https://api.dev.tumpel.dev` and the dashboard serves `https://dev.tumpel.dev`. Verify Worker deployments in Cloudflare Workers Builds and use the [control-plane test host guide](https://github.com/tumpel/control-plane/blob/main/doc/test-host.md) for the end-to-end proof.
