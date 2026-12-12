import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { relocate } from "./harness-layer.mjs";

const tree = mkdtempSync(join(tmpdir(), "tumpel-relocate-"));
after(() => rmSync(tree, { recursive: true, force: true }));

test("relocate makes links into the tree relative and points the venv home at the layer root", () => {
  mkdirSync(join(tree, "bin"));
  mkdirSync(join(tree, "python", "cpython-3.14.10", "bin"), { recursive: true });
  symlinkSync(join(tree, "python", "cpython-3.14.10"), join(tree, "python", "cpython-3.14"));
  symlinkSync(join(tree, "python", "cpython-3.14", "bin", "python3.14"), join(tree, "bin", "python"));
  symlinkSync("/usr/bin/env", join(tree, "bin", "env"));
  symlinkSync("python", join(tree, "bin", "python3"));
  writeFileSync(join(tree, "pyvenv.cfg"), `home = ${tree}/python/cpython-3.14/bin\nrelocatable = true\n`);

  relocate(tree, "/opt/harness/MistralAgent/3.2.0");

  assert.equal(readlinkSync(join(tree, "python", "cpython-3.14")), "cpython-3.14.10");
  assert.equal(readlinkSync(join(tree, "bin", "python")), "../python/cpython-3.14/bin/python3.14");
  assert.equal(readlinkSync(join(tree, "bin", "env")), "/usr/bin/env");
  assert.equal(readlinkSync(join(tree, "bin", "python3")), "python");
  assert.equal(
    readFileSync(join(tree, "pyvenv.cfg"), "utf8"),
    "home = /opt/harness/MistralAgent/3.2.0/python/cpython-3.14/bin\nrelocatable = true\n",
  );
});
