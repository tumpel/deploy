import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { controlPlaneSource } from "./control-plane-source.mjs";
import { deployedProtocolBreaks } from "./dashboard-protocol.mjs";

test("the checked-out pair uses the pinned comparator and rejects response and package breaks", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "dashboard-protocol-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const controlPlane = join(directory, "control-plane");
  const dashboard = join(directory, "dashboard");
  const write = (root, path, value) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(value));
  };
  mkdirSync(join(controlPlane, "npm-scripts"), { recursive: true });
  symlinkSync(
    join(controlPlaneSource, "npm-scripts", "dashboard-protocol.mjs"),
    join(controlPlane, "npm-scripts", "dashboard-protocol.mjs"),
  );
  const version = "2.0.0-rc.15";
  const packageUrl = (name, release) =>
    `https://github.com/tumpel/protocol/releases/download/v${release}/tumpel-${name}-${release}.tgz`;
  const openapiUrl = packageUrl("openapi", version);
  const schemasUrl = packageUrl("schemas", version);
  const pinnedSpec = {
    paths: {
      "/v1/prebuilds": {
        post: {
          responses: {
            201: {
              content: {
                "application/json": {
                  schema: { type: "object", required: ["provider"], properties: { provider: { type: "string" } } },
                },
              },
            },
          },
        },
      },
    },
  };
  write(dashboard, "packages/dashboard/package.json", {
    devDependencies: { "@tumpel/openapi": openapiUrl, "@tumpel/schemas": schemasUrl },
  });
  write(dashboard, "package-lock.json", {
    packages: {
      "node_modules/@tumpel/openapi": { version, resolved: openapiUrl, integrity: "sha512-openapi" },
      "node_modules/@tumpel/schemas": { version, resolved: schemasUrl, integrity: "sha512-schemas" },
    },
  });
  write(dashboard, "node_modules/@tumpel/openapi/package.json", { version });
  write(dashboard, "node_modules/@tumpel/schemas/package.json", { version });
  write(dashboard, "node_modules/@tumpel/openapi/openapi.json", pinnedSpec);
  write(controlPlane, "node_modules/@tumpel/openapi/package.json", { version: "2.0.0-rc.16" });
  write(controlPlane, "node_modules/@tumpel/openapi/openapi.json", pinnedSpec);

  assert.deepEqual(await deployedProtocolBreaks(controlPlane, dashboard), {
    dashboard: version,
    served: "2.0.0-rc.16",
    breaks: [],
  });

  const servedSpec = structuredClone(pinnedSpec);
  servedSpec.paths["/v1/prebuilds"].post.responses[201].content["application/json"].schema = {
    type: "object",
    properties: {},
  };
  write(controlPlane, "node_modules/@tumpel/openapi/openapi.json", servedSpec);
  assert.deepEqual(await deployedProtocolBreaks(controlPlane, dashboard), {
    dashboard: version,
    served: "2.0.0-rc.16",
    breaks: ["POST /v1/prebuilds 201: provider removed"],
  });

  const oldVersion = "2.0.0-rc.14";
  const oldSchemasUrl = packageUrl("schemas", oldVersion);
  write(dashboard, "packages/dashboard/package.json", {
    devDependencies: { "@tumpel/openapi": openapiUrl, "@tumpel/schemas": oldSchemasUrl },
  });
  write(dashboard, "package-lock.json", {
    packages: {
      "node_modules/@tumpel/openapi": { version, resolved: openapiUrl, integrity: "sha512-openapi" },
      "node_modules/@tumpel/schemas": {
        version: oldVersion,
        resolved: oldSchemasUrl,
        integrity: "sha512-old-schemas",
      },
    },
  });
  write(dashboard, "node_modules/@tumpel/schemas/package.json", { version: oldVersion });
  await assert.rejects(deployedProtocolBreaks(controlPlane, dashboard), /pin both to one protocol release/);

  write(dashboard, "packages/dashboard/package.json", {
    devDependencies: { "@tumpel/openapi": openapiUrl, "@tumpel/schemas": schemasUrl },
  });
  write(dashboard, "package-lock.json", {
    packages: {
      "packages/dashboard/node_modules/@tumpel/openapi": { version, resolved: openapiUrl, integrity: "sha512-openapi" },
      "node_modules/@tumpel/schemas": { version, resolved: schemasUrl, integrity: "sha512-schemas" },
    },
  });
  write(dashboard, "node_modules/@tumpel/schemas/package.json", { version });
  rmSync(join(dashboard, "node_modules/@tumpel/openapi"), { recursive: true });
  write(dashboard, "packages/dashboard/node_modules/@tumpel/openapi/package.json", { version });
  write(dashboard, "packages/dashboard/node_modules/@tumpel/openapi/openapi.json", pinnedSpec);
  write(controlPlane, "node_modules/@tumpel/openapi/openapi.json", pinnedSpec);
  assert.deepEqual(await deployedProtocolBreaks(controlPlane, dashboard), {
    dashboard: version,
    served: "2.0.0-rc.16",
    breaks: [],
  });
});
