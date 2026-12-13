import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSealedProjection, harness, spawnHarness, transition, writeReview } from "./flow-projection.test-helpers.mjs";
import { completeTestPlan } from "./flow-core.test-helpers.mjs";

const root = mkdtempSync(join(homedir(), ".opc", "sessions", "opc-handshake-lifecycle-"));
const cli = fileURLToPath(new URL("../opc-harness.mjs", import.meta.url));
after(() => rmSync(root, { recursive: true, force: true }));

function init(name, flow, entry) {
  const dir = join(root, name);
  assert.equal(harness(cli, dir, "init", "--flow", flow, "--entry", entry).created, true);
  mkdirSync(join(dir, "nodes", entry, "run_1"), { recursive: true });
  return dir;
}

function handshake(dir, node, runId = "") {
  return JSON.parse(readFileSync(join(dir, "nodes", node, runId, "handshake.json"), "utf8"));
}

function assertChain(dir) {
  const chain = harness(cli, dir, "validate-chain");
  assert.equal(chain.valid, true, JSON.stringify(chain));
}

for (const options of [[], ["--strict"]]) {
  test(`gate can finalize after FAIL returns to review ${options.join(" ") || "without flags"}`, () => {
    const dir = init(`gate-${options.length}`, "review", "review");
    for (const run of ["run_1", "run_2"]) {
      writeReview(dir, "review", run, "PASS");
      const sealed = harness(cli, dir, "seal", "--node", "review");
      assert.equal(sealed.sealed, true, JSON.stringify(sealed));
      assert.equal(transition(cli, dir, "review", "gate", "PASS").runId, run);
      if (run === "run_1") transition(cli, dir, "gate", "review", "FAIL");
    }

    assert.equal(harness(cli, dir, "route", "--node", "gate", "--verdict", "PASS").next, null);
    const result = harness(cli, dir, "finalize", ...options);
    assert.equal(result.finalized, true, JSON.stringify(result));
    assert.equal(handshake(dir, "gate", "run_1").verdict, "FAIL");
    assert.equal(handshake(dir, "gate", "run_2").verdict, "PASS");
    assert.deepEqual(handshake(dir, "gate"), handshake(dir, "gate", "run_2"));
    assertChain(dir);
  });
}

test("failed gate handshake publication does not advance state", () => {
  const dir = init("gate-write-error", "review", "review");
  writeReview(dir, "review", "run_1", "PASS");
  assertSealedProjection(cli, dir, "review", "run_1");
  transition(cli, dir, "review", "gate", "PASS");
  const gateDir = join(dir, "nodes", "gate");
  const statePath = join(dir, "flow-state.json");
  const state = readFileSync(statePath, "utf8");
  mkdirSync(join(gateDir, "handshake.json"));
  const rejected = harness(cli, dir, "transition", "--from", "gate", "--to", "review", "--verdict", "FAIL");
  assert.equal(rejected.allowed, false);
  assert.match(rejected.reason, /could not write gate handshake/);
  assert.equal(readFileSync(statePath, "utf8"), state);
  assert.equal(existsSync(join(gateDir, "run_1", "handshake.json")), false);
});

test("skip writes corroborated evidence and preserves an empty verdict", () => {
  for (const node of ["build", "code-review", "test-execute"]) {
    const dir = init(`skip-${node}`, "build-verify", node);
    assert.equal(harness(cli, dir, "skip").skipped, node);
    assertChain(dir);
    assert.deepEqual(handshake(dir, node), handshake(dir, node, "run_1"));
    assert.equal(handshake(dir, node).skipped, true);
    assert.equal(handshake(dir, node).verdict, null);
  }
});

test("an unrecorded skip flag cannot satisfy review evidence checks", () => {
  const dir = init("unrecorded-skip", "build-verify", "code-review");
  assert.equal(harness(cli, dir, "skip").skipped, "code-review");
  const path = join(dir, "flow-state.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  delete state.history[0].skipped;
  writeFileSync(path, JSON.stringify(state));
  const chain = harness(cli, dir, "validate-chain");
  assert.equal(chain.valid, false);
  assert.match(chain.errors.join("\n"), /requires ≥2 eval artifacts/);
});

test("skip reports a failed canonical write and leaves the exact handshake and state intact", () => {
  const dir = init("skip-write-error", "build-verify", "build");
  const before = assertSealedProjection(cli, dir, "build", "run_1").exact;
  const statePath = join(dir, "flow-state.json");
  const state = readFileSync(statePath, "utf8");
  const canonical = join(dir, "nodes", "build", "handshake.json");
  rmSync(canonical);
  mkdirSync(canonical);
  const result = harness(cli, dir, "skip");
  assert.match(result.error, /handshake/);
  assert.equal(readFileSync(statePath, "utf8"), state);
  assert.deepEqual(handshake(dir, "build", "run_1"), before);
});

for (const command of ["extension-verdict", "extension-artifact"]) {
  test(`${command} preserves both projections before and after seal`, () => {
    const dir = init(command, "build-verify", "code-review");
    writeReview(dir, "code-review", "run_1", "PASS");
    assert.equal(harness(cli, dir, command, "--node", "code-review").ok, true);
    assertSealedProjection(cli, dir, "code-review", "run_1");
    for (let i = 0; i < 2; i++) {
      assert.equal(harness(cli, dir, command, "--node", "code-review").ok, true);
      assertChain(dir);
    }
  });
  test(`${command} works against a sealed pair and rejects a conflicting pair`, () => {
    const dir = init(`sealed-${command}`, "build-verify", "code-review");
    writeReview(dir, "code-review", "run_1", "PASS");
    assertSealedProjection(cli, dir, "code-review", "run_1");
    assert.equal(harness(cli, dir, command, "--node", "code-review").ok, true);
    assertChain(dir);

    const canonicalPath = join(dir, "nodes", "code-review", "handshake.json");
    const canonical = { ...handshake(dir, "code-review"), verdict: "FAIL" };
    writeFileSync(canonicalPath, JSON.stringify(canonical));
    const exact = handshake(dir, "code-review", "run_1");
    const rejected = spawnHarness(cli, dir, command, "--node", "code-review");
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /not exact-run projection/);
    assert.deepEqual(handshake(dir, "code-review"), canonical);
    assert.deepEqual(handshake(dir, "code-review", "run_1"), exact);
  });
}

test("a manually emitted extension artifact is run-relative in exact evidence and only added once", () => {
  const dir = init("extension-emitted", "build-verify", "code-review");
  const extensionDir = join(dir, "extensions", "report");
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(join(extensionDir, "hook.mjs"), `
    export const meta = { name: "report", provides: ["code-quality-check@1"] };
    export function artifactEmit() { return [{ name: "note.txt", content: "review artifact" }]; }
  `);
  writeReview(dir, "code-review", "run_1", "PASS");
  assertSealedProjection(cli, dir, "code-review", "run_1");
  for (let i = 0; i < 2; i++) {
    const result = harness(cli, dir, "extension-artifact", "--node", "code-review");
    assert.equal(result.emitted.length, 1, JSON.stringify(result));
    assertChain(dir);
  }
  const exact = handshake(dir, "code-review", "run_1").artifacts.filter(({ type }) => type === "ext-artifact");
  assert.deepEqual(exact, [{ type: "ext-artifact", ext: "report", path: "ext-report/note.txt" }]);
});

test("historical execution retains its node-level test plan and command binding", () => {
  const dir = init("test-plan", "build-verify", "test-design");
  const nodeDir = join(dir, "nodes", "test-design");
  for (const runId of ["run_1", "run_2"]) {
    if (runId === "run_2") assert.equal(harness(cli, dir, "goto", "test-design").runId, runId);
    writeReview(dir, "test-design", runId, "PASS");
    writeFileSync(join(nodeDir, "test-plan.md"), `${completeTestPlan}\nPlan for ${runId}\n`);
    writeFileSync(join(nodeDir, "test-execution.json"), JSON.stringify({
      nodeId: "test-design", runId, testCommand: `printf ${runId}`,
    }));
    const sealed = harness(cli, dir, "seal", "--node", "test-design");
    assert.equal(sealed.sealed, true, JSON.stringify(sealed));
    assert.equal(transition(cli, dir, "test-design", "test-execute", "PASS").runId, runId);
    assertChain(dir);
  }
  assert.equal(handshake(dir, "test-execute", "run_1").testCommand, "printf run_1");
  assert.equal(handshake(dir, "test-execute", "run_2").testCommand, "printf run_2");

  const snapshot = join(nodeDir, "run_1", "test-command-source.json");
  const data = JSON.parse(readFileSync(snapshot, "utf8"));
  data.spec.allowVacuousChecks.push("other-check");
  writeFileSync(snapshot, JSON.stringify(data));
  const chain = harness(cli, dir, "validate-chain");
  assert.equal(chain.valid, false);
  assert.match(chain.errors.join("\n"), /snapshot missing or changed for 'test-design\/run_1'/);
});
