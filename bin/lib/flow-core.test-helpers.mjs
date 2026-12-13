export function validHandshake(overrides = {}) {
  return {
    nodeId: "gate-1",
    nodeType: "gate",
    runId: "run_1",
    status: "completed",
    verdict: "PASS",
    summary: "All good",
    timestamp: new Date().toISOString(),
    artifacts: [],
    ...overrides,
  };
}

export const completeTestPlan = `# Test Plan

## Unit smoke
Run npm test for unit coverage.
Cover module smoke behavior.
Assert basic render success.

## Contract edge case
Validate schema boundaries.
Cover invalid input.
Assert error code stability.

## Integration e2e flow
Run playwright test through the workflow.
Cover multi-step happy path.
Assert persisted state.

## UI visual accessibility
Capture screenshot at desktop and mobile viewport.
Check responsive layout.
Run a11y smoke checks.

## Tier baseline polish
Check typography hierarchy.
Check navigation affordance.
Check dark mode baseline.
`;
