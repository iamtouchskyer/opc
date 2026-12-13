import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  authoritativeEntries, canonicalHandshakePath, canonicalProjectionErrors, exactArtifactsFromCanonical,
  handshakeProjectionErrors, parseHandshakeFile, resolveExactRunHandshake,
} from "./flow-evidence.mjs";
import { compareRunIds } from "./run-id.mjs";
import { atomicWriteSync } from "./util.mjs";

export function writeHandshakePair(canonicalPath, canonical, exact = {
  ...canonical, artifacts: exactArtifactsFromCanonical(canonical.artifacts, canonical.runId),
}) {
  const exactPath = join(dirname(canonicalPath), canonical.runId, "handshake.json");
  const errors = handshakeProjectionErrors(canonical, exact, canonical.runId, { canonicalPath, exactPath });
  if (errors.length > 0) throw new Error(errors.join("; "));
  const previous = existsSync(exactPath) ? readFileSync(exactPath) : null;
  mkdirSync(dirname(exactPath), { recursive: true });
  atomicWriteSync(exactPath, JSON.stringify(exact, null, 2) + "\n");
  try {
    atomicWriteSync(canonicalPath, JSON.stringify(canonical, null, 2) + "\n");
  } catch (error) {
    try {
      if (previous) atomicWriteSync(exactPath, previous);
      else unlinkSync(exactPath);
    } catch (rollbackError) {
      throw new Error(`${error.message}; failed to restore ${exactPath}: ${rollbackError.message}`);
    }
    throw error;
  }
}

export function resolveTerminalHandshake(dir, state, runId, isGate, validateCanonical) {
  const nodeId = state.currentNode;
  const exact = resolveExactRunHandshake(dir, nodeId, runId);
  if (!isGate || !exact.missing) return exact;

  const canonicalPath = canonicalHandshakePath(dir, nodeId);
  if (existsSync(canonicalPath)) {
    const parsed = parseHandshakeFile(canonicalPath);
    if (parsed.error) return { ...exact, error: parsed.error };
    const priorRunId = parsed.data.runId;
    const entries = authoritativeEntries(state, { includeCurrent: false })
      .filter((entry) => entry.nodeId === nodeId && entry.runId === priorRunId);
    if (!entries.length || compareRunIds(priorRunId, runId) >= 0) return exact;
    const errors = canonicalProjectionErrors(dir, state, validateCanonical, { entries });
    if (errors.length > 0) return { ...exact, error: errors.join("; ") };
  }

  const data = {
    nodeId, nodeType: "gate", runId, status: "completed", verdict: "PASS",
    summary: "Terminal gate finalized (auto-created)", timestamp: new Date().toISOString(), artifacts: [], findings: null,
  };
  return { path: exact.path, data, generated: true };
}
