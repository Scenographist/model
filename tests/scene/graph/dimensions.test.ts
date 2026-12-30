// The Python reader of places (ml/src/scenographist_ml/dimensions/schema/graph.py) is tested on a piece of a graph that this
// projector really wrote. This keeps that piece true. Run with SCENO_WRITE=1 to write it again.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { needsProduct } from "../support.ts";
import { project, records, ref } from "./support.ts";

const FILE = new URL("../../../contracts/experience/dimensions/schema/graph-piece.v1.json", import.meta.url);
const KEPT = [ref("geometry", "plinth-b"), ref("geometry", "lamp-1"), ref("point-of-interest", "poi-1"), ref("cue", "cue-1")];

test("the piece of a graph that Python reads is what the graph says", needsProduct, async () => {
  const g = await project(records({ grants: [{ record: "scene", id: "scene-1", status: "granted", reference: "synthetic" }] }));
  const { contract, projectId, sceneId, revision, takeId, digest } = g;
  const piece = { contract, projectId, sceneId, revision, takeId, digest, entities: g.entities.filter((e) => KEPT.includes(e.ref)) };
  assert.equal(piece.entities.length, KEPT.length);
  const text = `${JSON.stringify(piece, null, 1)}\n`;
  if (process.env["SCENO_WRITE"]) writeFileSync(FILE, text);
  assert.equal(readFileSync(FILE, "utf8"), text);
});
