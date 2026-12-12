import assert from "node:assert/strict";
import test from "node:test";
import { layerRecipe, PI_TURN_HOOK } from "./harness-recipes.mjs";

test("the Pi layer loads its turn hook from the versioned harness root", () => {
  const recipe = layerRecipe("PiDev", "amd64");
  assert.deepEqual(recipe.harness.command.slice(-2), ["--extension", `${recipe.root}/${PI_TURN_HOOK}`]);
});
