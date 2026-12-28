import assert from "node:assert/strict";
import { subtree } from "../ui/hierarchy.js";

const objects = { a: {}, b: { parent: "a" }, c: { parent: "a" }, d: { parent: "b" }, e: {} };
assert.deepEqual([...subtree(objects, [])], []);
assert.deepEqual([...subtree(objects, ["a", "b", "e"])], ["a", "b", "d", "c", "e"]);
assert.deepEqual([...subtree(objects, ["b"])], ["b", "d"]);
const chain = Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [String(i), { parent: String(i - 1) }]));
assert.equal(subtree(chain, ["0"]).size, 20000);
