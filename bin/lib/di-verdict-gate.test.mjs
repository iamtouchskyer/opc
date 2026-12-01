import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectDiVerdictReasons } from "./di-verdict-gate.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "opc-di-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runDir = join(dir, "nodes", "test-execute", "run_1");
  const outDir = join(runDir, "ext-design-intelligence");
  mkdirSync(outDir, { recursive: true });
  const manifest = join(runDir, "visual-review.json");
  const images = ["approved.png", "current.png"];
  const spec = { stage: "implementation", conceptImage: images[0], renderedImage: images[1] };
  writeFileSync(manifest, JSON.stringify(spec));
  for (const name of images) writeFileSync(join(runDir, name), name);
  const state = { history: [{ nodeId: "test-execute", runId: "run_1" }] };
  const template = { nodeTypes: { "test-execute": "execute", gate: "gate" } };
  return {
    manifest, runDir, spec,
    reasons() { return collectDiVerdictReasons(dir, state, template, "gate"); },
    writeVerdict(verdict) { writeFileSync(join(outDir, "verdict.json"), JSON.stringify(verdict)); },
    writePass() {
      const captures = images.map(name => {
        const path = join(runDir, name);
        return { path, sha256: hash(path) };
      });
      this.writeVerdict({ pass: true, recommendation: "PASS",
        visualReview: { manifestSha256: hash(manifest), captures } });
    },
  };
}

function hash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("the gate requires a verdict for an explicit visual review", t => {
  const run = fixture(t);
  assert.match(run.reasons()[0], /visual review verdict missing/);
  run.writeVerdict({ pass: true, recommendation: "PASS" });
  assert.match(run.reasons()[0], /visual review inputs unverified/);
  run.writeVerdict({ pass: false, recommendation: "FAIL" });
  assert.match(run.reasons()[0], /DI verdict failed/);
});

test("the gate rejects a PASS when its manifest changes", t => {
  const run = fixture(t);
  run.writePass();
  assert.deepEqual(run.reasons(), []);
  writeFileSync(run.manifest, JSON.stringify({ ...run.spec, contrastPairs: [{ foreground: "#eee" }] }));
  assert.match(run.reasons()[0], /visual review inputs unverified or changed/);
});

test("the gate rejects a PASS when a capture changes at the same path", t => {
  const run = fixture(t);
  run.writePass();
  assert.deepEqual(run.reasons(), []);
  writeFileSync(join(run.runDir, run.spec.renderedImage), "new screenshot");
  assert.match(run.reasons()[0], /visual review inputs unverified or changed/);
});
