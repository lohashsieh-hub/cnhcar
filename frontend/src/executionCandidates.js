export function shouldShowExecutionCreateCandidate({ executionCount, maxExecutionCount, executionLinks }) {
  return !(executionCount >= maxExecutionCount
    && executionCount > 0
    && executionLinks.length > 0
    && executionLinks.every((link) => link.status === 'completed'));
}
