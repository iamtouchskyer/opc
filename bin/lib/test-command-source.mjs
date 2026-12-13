import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { atomicPublishJson } from "./runaway-guard.mjs";
import { compareRunIds } from "./run-id.mjs";
import { planPathFromHandshake } from "./test-plan-gate.mjs";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function latestRunDir(nodeDir) {
  if (!existsSync(nodeDir)) return null;
  const runs = readdirSync(nodeDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^run_\d+$/.test(entry.name))
    .sort((a, b) => compareRunIds(b.name, a.name));
  return runs[0] ? join(nodeDir, runs[0].name) : null;
}

function runDirFor(nodeDir, runId) {
  if (typeof runId !== "string" || !/^run_\d+$/.test(runId)) return null;
  const dir = join(nodeDir, runId);
  return existsSync(dir) ? dir : null;
}

function commandSpecFrom(data) {
  if (!data || typeof data.testCommand !== "string" || data.testCommand.trim() === "") return null;
  return {
    testCommand: data.testCommand.trim(),
    prerequisites: Array.isArray(data.prerequisites) ? data.prerequisites : [],
    allowVacuousChecks: Array.isArray(data.allowVacuousChecks) ? data.allowVacuousChecks : [],
    cwd: typeof data.cwd === "string" && data.cwd ? data.cwd : null,
    timeoutMs: Number.isInteger(data.timeoutMs) ? data.timeoutMs : 120000,
  };
}

export function testCommandHash(command) {
  return createHash("sha256").update(command).digest("hex");
}

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readRunBoundJson(path, runId) {
  const data = readJson(path);
  if (!data) return null;
  if (runId && data.runId !== runId) return null;
  return data;
}

function sourcePlanText(sessionDir, nodeId, runId) {
  const nodeDir = join(sessionDir, "nodes", nodeId);
  const runDir = runId ? runDirFor(nodeDir, runId) : latestRunDir(nodeDir);
  const handshake = readRunBoundJson(join(nodeDir, "handshake.json"), runId);
  const candidates = runId
    ? [
      runDir ? join(runDir, "test-plan.md") : null,
      planPathFromHandshake(nodeDir, handshake),
    ].filter(Boolean)
    : [
      runDir ? join(runDir, "test-plan.md") : null,
      planPathFromHandshake(nodeDir, handshake),
      join(nodeDir, "test-plan.md"),
    ].filter(Boolean);
  for (const path of candidates) {
    const text = readText(path);
    if (text != null) return text;
  }
  return null;
}

function readLiveCommandSpec(sessionDir, nodeId, runId) {
  const nodeDir = join(sessionDir, "nodes", nodeId);
  const runDir = runId ? runDirFor(nodeDir, runId) : latestRunDir(nodeDir);
  const candidates = runId
    ? [
      runDir ? join(runDir, "test-execution.json") : null,
      runDir ? join(runDir, "handshake.json") : null,
      join(nodeDir, "test-execution.json"),
      join(nodeDir, "handshake.json"),
    ].filter(Boolean)
    : [
      join(nodeDir, "test-execution.json"),
      runDir ? join(runDir, "test-execution.json") : null,
      runDir ? join(runDir, "handshake.json") : null,
      join(nodeDir, "handshake.json"),
    ].filter(Boolean);
  for (const path of candidates) {
    const spec = commandSpecFrom(readRunBoundJson(path, runId));
    if (spec) return spec;
  }
  return null;
}

function readSnapshot(path, nodeId, runId) {
  const text = readText(path);
  if (text == null) return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data?.version !== 1 || data.nodeId !== nodeId || data.runId !== runId || typeof data.plan !== "string") return null;
  return { data, hash: sha256(text) };
}

function snapshotPath(sessionDir, nodeId, runId) {
  return join(sessionDir, "nodes", nodeId, runId, "test-command-source.json");
}

export function loadTestCommandSpec(sessionDir, nodeId, runId = null) {
  if (runId && !/^run_\d+$/.test(runId)) return null;
  const path = runId && snapshotPath(sessionDir, nodeId, runId);
  if (path && existsSync(path)) {
    const snapshot = readSnapshot(path, nodeId, runId);
    const spec = commandSpecFrom(snapshot?.data.spec);
    return spec && { ...spec, sourcePlanHash: sha256(snapshot.data.plan), sourceSnapshotHash: snapshot.hash };
  }
  const spec = readLiveCommandSpec(sessionDir, nodeId, runId);
  if (!spec) return null;
  const plan = sourcePlanText(sessionDir, nodeId, runId);
  return { ...spec, sourcePlanHash: plan === null ? null : sha256(plan) };
}

export function freezeTestCommandSource(sessionDir, nodeId, runId, { reuse = false } = {}) {
  const path = snapshotPath(sessionDir, nodeId, runId);
  if (reuse && readSnapshot(path, nodeId, runId)) return;
  const spec = readLiveCommandSpec(sessionDir, nodeId, runId);
  const plan = sourcePlanText(sessionDir, nodeId, runId);
  if (!spec || plan === null) throw new Error(`${nodeId}/${runId}: testCommand or source test-plan missing`);
  const data = { version: 1, nodeId, runId, plan, spec };
  if (atomicPublishJson(path, data)) return;
  const previous = readSnapshot(path, nodeId, runId);
  if (JSON.stringify(previous?.data) !== JSON.stringify(data)) {
    throw new Error(`${nodeId}/${runId}: source test plan or command differs from its saved run snapshot`);
  }
}

export function testEvidenceContext(dir, handshake) {
  const { sourceNode, sourceRunId } = handshake?.testEvidenceProvenance || {};
  if (!sourceNode || !/^run_\d+$/.test(sourceRunId || "")) return {};
  const spec = loadTestCommandSpec(dir, sourceNode, sourceRunId);
  if (!spec) return {};
  return {
    expectedCommandHash: testCommandHash(spec.testCommand),
    expectedSourcePlanHash: spec.sourcePlanHash,
    expectedSourceSnapshotHash: spec.sourceSnapshotHash,
    allowVacuousChecks: spec.allowVacuousChecks,
  };
}

export function collectTestCommandBindingReasons(sessionDir, nodeId, runId) {
  if (!runId) return [];
  const nodeDir = join(sessionDir, "nodes", nodeId);
  const reasons = [];
  const spec = loadTestCommandSpec(sessionDir, nodeId, runId);
  if (!spec) {
    reasons.push(`${nodeId}/${runId}: testCommand spec not found`);
  } else if (typeof spec.sourcePlanHash !== "string" || spec.sourcePlanHash.length === 0) {
    reasons.push(`${nodeId}/${runId}: source test-plan hash missing`);
  }
  for (const name of ["test-execution.json", "handshake.json"]) {
    const path = join(nodeDir, name);
    if (!existsSync(path)) continue;
    const data = readJson(path);
    if (!data || !commandSpecFrom(data)) continue;
    if (data.nodeId && data.nodeId !== nodeId) {
      reasons.push(`${nodeId}/${name} nodeId '${data.nodeId}' does not match '${nodeId}'`);
    }
    if (data.runId !== runId) {
      reasons.push(`${nodeId}/${name} runId '${data.runId}' does not match selected source run '${runId}'`);
    }
  }
  return reasons;
}
