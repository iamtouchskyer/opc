import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { completeTestPlan } from "./flow-core.test-helpers.mjs";
import { canonicalProjectionErrors } from "./flow-evidence.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readState = (dir) => readJson(join(dir, "flow-state.json"));

export function spawnHarness(cli, dir, command, ...args) {
  const extensionsDir = join(dir, "extensions");
  return spawnSync(process.execPath, [cli, command, "--dir", dir, ...args], {
    cwd: dirname(dirname(cli)),
    encoding: "utf8",
    env: { ...process.env, OPC_EXTENSIONS_DIR: extensionsDir, OPC_DISABLE_EXTENSIONS: existsSync(extensionsDir) ? "0" : "1" },
  });
}

export function harness(cli, dir, command, ...args) {
  const result = spawnHarness(cli, dir, command, ...args);
  assert.equal(result.status, 0, `${command}: ${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
}

export function assertSealedProjection(cli, dir, node, runId) {
  const sealed = harness(cli, dir, "seal", "--node", node);
  assert.equal(sealed.sealed, true, JSON.stringify(sealed));
  assert.deepEqual(canonicalProjectionErrors(dir, readState(dir)), []);
  const nodeDir = join(dir, "nodes", node);
  const canonical = readJson(join(nodeDir, "handshake.json"));
  const exact = readJson(join(nodeDir, runId, "handshake.json"));
  assert.equal(canonical.runId, runId);
  assert.equal(exact.runId, runId);
  return { canonical, exact };
}

export function transition(cli, dir, from, to, verdict) {
  const result = harness(cli, dir, "transition", "--from", from, "--to", to, "--verdict", verdict);
  assert.equal(result.allowed, true, JSON.stringify(result));
  assert.equal(result.next, to);
  return result;
}

export function writeReview(dir, node, runId, verdict) {
  const runDir = join(dir, "nodes", node, runId);
  const reviews = {
    "skeptic-owner": ["Acceptance criteria", "Verified the requested behavior across the selected run.", "Implementation", "Checked the artifact paths against the run directory."],
    tester: ["Smoke checks", "Ran the primary workflow from a fresh session.", "Integration", "Verified the stage output is available to the subsequent transition."],
  };
  for (const [role, [section, details, followup, result]] of Object.entries(reviews)) {
    writeFileSync(join(runDir, `eval-${role}.md`), [
      `# ${role}`, `## ${section}`, details, `## ${followup}`, result,
      "🔵 package.json:2 — Record the package name in the test log",
      "Reasoning: The package name identifies the fixture when reviewing CI output.",
      "→ Include the package name in the log header.",
      `VERDICT: ${verdict} FINDINGS[1]`, "",
    ].join("\n"));
  }
}

function writeScopedArtifact(dir, node, runId, scope, name, body) {
  const nodeDir = join(dir, "nodes", node);
  if (scope !== "run") writeFileSync(join(nodeDir, name), body);
  if (scope !== "node") writeFileSync(join(nodeDir, runId, name), body);
}

function assertArtifactPaths(handshakes, scope, runId, name) {
  const canonicalPaths = [];
  const exactPaths = [];
  if (scope !== "run") {
    canonicalPaths.push(name);
    exactPaths.push(`../${name}`);
  }
  if (scope !== "node") {
    canonicalPaths.push(`${runId}/${name}`);
    exactPaths.push(name);
  }
  const paths = (handshake) => handshake.artifacts.map(({ path }) => path).filter((path) => path.endsWith(name)).sort();
  assert.deepEqual(paths(handshakes.canonical), canonicalPaths.sort());
  assert.deepEqual(paths(handshakes.exact), exactPaths.sort());
}

function buildAndReview(cli, dir, scope, runId) {
  const buildArtifacts = {
    "build-brief.md": `Build ${runId}\n`,
    "test-plan.md": completeTestPlan,
    "test-execution.json": JSON.stringify({ runId, testCommand: "printf ok" }),
  };
  for (const [name, body] of Object.entries(buildArtifacts)) writeScopedArtifact(dir, "build", runId, scope, name, body);
  const build = assertSealedProjection(cli, dir, "build", runId);
  for (const name of Object.keys(buildArtifacts)) assertArtifactPaths(build, scope, runId, name);
  assert.equal(transition(cli, dir, "build", "code-review", "PASS").runId, runId);

  const verdict = runId === "run_3" ? "PASS" : "ITERATE";
  writeReview(dir, "code-review", runId, verdict);
  assertSealedProjection(cli, dir, "code-review", runId);
  const next = verdict === "PASS" ? "test-design" : "build";
  const result = transition(cli, dir, "code-review", next, verdict);
  const entries = [{ nodeId: "code-review", runId }];
  assert.deepEqual(canonicalProjectionErrors(dir, readState(dir), null, { entries }), []);
  if (scope === "both") {
    const exact = readJson(join(dir, "nodes", "code-review", runId, "handshake.json"));
    assert.ok(exact.artifacts.some(({ path }) => path === "review-report.json"));
  }
  return result.runId;
}

function writeReviewExtension(dir) {
  const extensionDir = join(dir, "extensions", "review-report");
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(join(extensionDir, "hook.mjs"), `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    export const meta = { name: "review-report", provides: ["code-quality-check@1"] };
    export function verdictAppend({ runDir }) {
      writeFileSync(join(runDir, "review-report.json"), JSON.stringify({ pass: true }));
      return [];
    }
  `);
}

function completeBrief(cli, dir) {
  const runDir = join(dir, "nodes", "brief", "run_1");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "build-brief.md"), `## File Plan
- index.html — main entry, ~200 lines
- styles.css — all styles, ~150 lines

## Technology Decisions
- Chart.js v4.4.0
- Tailwind CSS v3.4.1

## Design Tokens (resolved)
- Primary: #0EA5E9
- Background: #FFFFFF
- Text: #1E293B

## Component Inventory
- Dashboard: 4 cards showing total revenue and monthly visits
- Chart: line chart with 12 monthly data points

## Constraints
- Contrast: 4.5:1 body, 3:1 large text
- Responsive: 992px, 768px, 375px breakpoints
- Animation: 200ms ease-out transitions
`);
  writeFileSync(join(runDir, "brief-lint-result.json"), JSON.stringify({ pass: true }));
  assertSealedProjection(cli, dir, "brief", "run_1");
  assert.equal(transition(cli, dir, "brief", "build", "PASS").runId, "run_1");
}

export function completeLoopbackFlow(cli, dir, scope) {
  const entry = scope === "both" ? "brief" : "build";
  if (entry === "brief") writeReviewExtension(dir);
  const initialized = harness(cli, dir, "init", "--flow", "build-verify", "--entry", entry);
  assert.equal(initialized.created, true, JSON.stringify(initialized));
  assert.deepEqual(readState(dir).history, []);
  if (entry === "brief") completeBrief(cli, dir);
  else mkdirSync(join(dir, "nodes", "build", "run_1"), { recursive: true });
  assert.equal(buildAndReview(cli, dir, scope, "run_1"), "run_2");
  assert.equal(buildAndReview(cli, dir, scope, "run_2"), "run_3");
  assert.equal(buildAndReview(cli, dir, scope, "run_3"), "run_1");

  writeReview(dir, "test-design", "run_1", "PASS");
  writeScopedArtifact(dir, "test-design", "run_1", scope, "test-plan.md", completeTestPlan);
  writeScopedArtifact(dir, "test-design", "run_1", scope, "test-execution.json", JSON.stringify({
    nodeId: "test-design", runId: "run_1", testCommand: "printf ok",
  }));
  const design = assertSealedProjection(cli, dir, "test-design", "run_1");
  assertArtifactPaths(design, scope, "run_1", "test-plan.md");
  assertArtifactPaths(design, scope, "run_1", "test-execution.json");
  const execution = transition(cli, dir, "test-design", "test-execute", "PASS").testCommandExecution;
  assert.equal(execution?.verdict, "PASS", JSON.stringify(execution));
  assertSealedProjection(cli, dir, "test-execute", "run_1");
  transition(cli, dir, "test-execute", "gate", "PASS");
  const finalizeArgs = scope === "node" ? [] : ["--strict"];
  if (finalizeArgs.length) assertSealedProjection(cli, dir, "gate", "run_1");
  assert.equal(harness(cli, dir, "route", "--node", "gate", "--verdict", "PASS").next, null);

  const chain = harness(cli, dir, "validate-chain");
  assert.equal(chain.valid, true, JSON.stringify(chain));
  const path = ["build", "code-review", "build", "code-review", "build", "code-review", "test-design", "test-execute", "gate"];
  if (entry === "brief") path.unshift(entry);
  assert.deepEqual(chain.executedPath, path);
  const finalized = harness(cli, dir, "finalize", ...finalizeArgs);
  assert.equal(finalized.finalized, true, JSON.stringify(finalized));
  assert.equal(readState(dir).status, "completed");
  assert.deepEqual(canonicalProjectionErrors(dir, readState(dir)), []);
  const completedChain = harness(cli, dir, "validate-chain");
  assert.equal(completedChain.valid, true, JSON.stringify(completedChain));
}
