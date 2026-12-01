import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const VISUAL_REVIEW_INPUT = "visual-review.json";

function upstreamEntries(state, template, currentNode) {
  let lastGateIdx = -1;
  for (let i = state.history.length - 1; i >= 0; i--) {
    const entry = state.history[i];
    if (template.nodeTypes?.[entry.nodeId] === "gate" && entry.nodeId !== currentNode) {
      lastGateIdx = i;
      break;
    }
  }
  const slice = lastGateIdx === -1 ? state.history : state.history.slice(lastGateIdx + 1);
  return slice.filter(entry => template.nodeTypes?.[entry.nodeId] !== "gate");
}

function latestRunEntries(entries) {
  const seen = new Set();
  const latest = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry.runId || seen.has(entry.nodeId)) continue;
    seen.add(entry.nodeId);
    latest.unshift(entry);
  }
  return latest;
}

function readVerdict(path) {
  try {
    return { data: JSON.parse(readFileSync(path, "utf8")) };
  } catch (err) {
    return { error: `${path} unreadable: ${err.message}` };
  }
}

function safeInt(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}

function verdictReason(entry, verdict) {
  const aiErrors = safeInt(verdict.aiSmellErrors ?? verdict.ai_smell_errors);
  if (aiErrors > 0) {
    return `DI AI smell verdict failed in ${entry.nodeId}/${entry.runId}: ${aiErrors} error(s)`;
  }
  const recommendation = typeof verdict.recommendation === "string"
    ? verdict.recommendation.toUpperCase()
    : null;
  if (verdict.pass === false || (recommendation && recommendation !== "PASS")) {
    const reasons = Array.isArray(verdict.blockingReasons) && verdict.blockingReasons.length > 0
      ? ` — ${verdict.blockingReasons.join("; ")}`
      : "";
    return `DI verdict failed in ${entry.nodeId}/${entry.runId}: ${verdict.recommendation || "non-PASS"}${reasons}`;
  }
  return null;
}

function reviewInputsMatch(runDir, evidence) {
  if (!Array.isArray(evidence?.captures) || evidence.captures.length !== 2) return false;
  try {
    const manifest = readFileSync(join(runDir, VISUAL_REVIEW_INPUT));
    if (sha256(manifest) !== evidence.manifestSha256) return false;
    const spec = JSON.parse(manifest);
    if (spec?.stage !== "concept" && spec?.stage !== "implementation") return false;
    const inputs = spec.stage === "concept" ? [spec.baselineImage, spec.conceptImage]
      : [spec.conceptImage, spec.renderedImage];
    return inputs.every((input, index) => {
      if (typeof input !== "string" || !input) return false;
      const capture = evidence.captures[index];
      const path = resolve(runDir, input);
      return path === capture?.path && statSync(path).isFile()
        && sha256(readFileSync(path)) === capture.sha256;
    });
  } catch {
    return false;
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function collectDiVerdictReasons(dir, state, template, currentNode) {
  const reasons = [];
  const entries = latestRunEntries(upstreamEntries(state, template, currentNode));
  for (const entry of entries) {
    const runDir = join(dir, "nodes", entry.nodeId, entry.runId);
    const staged = existsSync(join(runDir, VISUAL_REVIEW_INPUT));
    const path = join(runDir, "ext-design-intelligence", "verdict.json");
    if (!existsSync(path)) {
      if (staged) reasons.push(`DI visual review verdict missing in ${entry.nodeId}/${entry.runId}`);
      continue;
    }
    const loaded = readVerdict(path);
    if (loaded.error) {
      reasons.push(`DI verdict unreadable in ${entry.nodeId}/${entry.runId} — fail-closed`);
      continue;
    }
    const verdict = loaded.data || {};
    const reason = verdictReason(entry, verdict);
    if (reason) {
      reasons.push(reason);
    } else if ((staged || verdict.visualReview)
        && (verdict.pass !== true || verdict.recommendation !== "PASS"
            || !reviewInputsMatch(runDir, verdict.visualReview))) {
      reasons.push(`DI visual review inputs unverified or changed in ${entry.nodeId}/${entry.runId}`);
    }
  }
  return reasons;
}
