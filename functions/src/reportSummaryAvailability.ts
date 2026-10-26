/** An absent/malformed document or a failed read must never enable AI. No cache. */
export async function reportSummaryEnabled(read: () => Promise<unknown>): Promise<boolean> {
  try {
    const data = await read();
    return typeof data === "object" && data !== null && "enabled" in data && data.enabled === true;
  } catch {
    return false;
  }
}
