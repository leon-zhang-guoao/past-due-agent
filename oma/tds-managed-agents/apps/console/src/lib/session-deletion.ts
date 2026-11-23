export async function deleteSessionsBatch(
  sessionIds: string[],
  remove: (sessionId: string) => Promise<unknown>,
): Promise<{ deleted: number; failed: number }> {
  const outcomes = await Promise.allSettled(sessionIds.map((sessionId) => remove(sessionId)));
  return {
    deleted: outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    failed: outcomes.filter((outcome) => outcome.status === "rejected").length,
  };
}
