import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const read = (root, path) => JSON.parse(readFileSync(join(root, path), "utf8"));

export const deployedProtocolBreaks = async (controlPlaneRoot, dashboardRoot) => {
  const { protocolBreaks } = await import(
    pathToFileURL(join(controlPlaneRoot, "npm-scripts", "dashboard-protocol.mjs")).href
  );
  const manifest = read(dashboardRoot, "packages/dashboard/package.json");
  const lock = read(dashboardRoot, "package-lock.json");
  const packages = ["@tumpel/openapi", "@tumpel/schemas"].map((name) => {
    const locked = lock.packages?.[`node_modules/${name}`];
    if (
      typeof locked?.resolved !== "string" ||
      typeof locked.version !== "string" ||
      typeof locked.integrity !== "string" ||
      manifest.devDependencies?.[name] !== locked.resolved
    )
      throw new Error(`Dashboard does not lock ${name} consistently; pin the release and run npm install.`);
    const installed = read(dashboardRoot, `node_modules/${name}/package.json`);
    if (installed.version !== locked.version)
      throw new Error(`Dashboard installed ${name} ${installed.version} instead of ${locked.version}; run npm ci.`);
    return { name, version: locked.version };
  });
  if (packages[0].version !== packages[1].version)
    throw new Error(
      `Dashboard uses ${packages[0].name} ${packages[0].version} with ${packages[1].name} ${packages[1].version}; pin both to one protocol release.`,
    );
  const served = read(controlPlaneRoot, "node_modules/@tumpel/openapi/package.json");
  return {
    dashboard: packages[0].version,
    served: served.version,
    breaks: protocolBreaks(
      read(dashboardRoot, "node_modules/@tumpel/openapi/openapi.json"),
      read(controlPlaneRoot, "node_modules/@tumpel/openapi/openapi.json"),
    ),
  };
};
