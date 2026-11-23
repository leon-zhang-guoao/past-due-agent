/** External harnesses own their native pre-tool pause, but OMA remains the
 * source of truth for the resulting confirmation and resumed turn. */
export function preserveAlwaysAskExecuteForHarness(
  harness: string | undefined,
  forConfirmation = false,
): boolean {
  return harness === "strands" || harness === "deepagents" || forConfirmation;
}
