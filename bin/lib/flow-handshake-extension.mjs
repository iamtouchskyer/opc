import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
  canonicalArtifactsFromExact, handshakeIdentityErrors, handshakeProjectionErrors, isRunId, parseHandshakeFile,
} from "./flow-evidence.mjs";
import { writeHandshakePair } from "./flow-handshake-write.mjs";
import { compareRunIds } from "./run-id.mjs";
import { atomicWriteSync } from "./util.mjs";

export function readExtensionHandshake(runDir, nodeId, exact) {
  const canonicalPath = join(runDir, "..", "handshake.json");
  if (!existsSync(canonicalPath)) return null;
  const { data: canonical, error } = parseHandshakeFile(canonicalPath);
  if (error) throw new Error(error);

  const runId = basename(runDir);
  if (canonical.nodeId === nodeId && isRunId(canonical.runId) && compareRunIds(canonical.runId, runId) < 0) {
    return null;
  }
  const errors = [
    ...handshakeIdentityErrors(exact, nodeId, runId),
    ...handshakeProjectionErrors(canonical, exact, runId),
  ];
  if (!Array.isArray(exact.artifacts)) errors.push("sealed handshake artifacts must be an array");
  if (errors.length > 0) throw new Error(errors.join("; "));
  return canonical;
}

export function writeExtensionHandshake(runDir, exact, canonical) {
  if (!canonical) {
    atomicWriteSync(join(runDir, "handshake.json"), JSON.stringify(exact, null, 2) + "\n");
    return;
  }
  const updated = { ...exact, artifacts: canonicalArtifactsFromExact(exact.artifacts, exact.runId) };
  writeHandshakePair(join(runDir, "..", "handshake.json"), updated, exact);
}
