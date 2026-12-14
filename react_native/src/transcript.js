// Keep transcript presentation independent of transport-specific item shapes.
const executionTypes = new Set([
  "commandExecution", "fileChange", "turnDiff", "mcpToolCall",
  "dynamicToolCall", "functionCall", "functionCallOutput", "webSearch", "plan",
]);
export function isExecutionEntry(entry) {
  return executionTypes.has(entry.type) && !(entry.files?.length || entry.questions?.length) &&
    !["failed", "error", "declined", "interrupted"].includes(entry.status) &&
    !(entry.exitCode != null && entry.exitCode !== 0);
}

export function isThinkingSummary(entry) {
  return entry.type === "reasoning" && !!entry.text && !entry.files?.length && !entry.questions?.length &&
    !["failed", "error", "declined", "interrupted"].includes(entry.status);
}

// One row per turn, anchored at its first execution item. A stable ID means
// expanding a group survives new commands, streaming updates and history reads.
export function transcriptRows(entries) {
  const result = [], groups = new Map();
  for (const entry of entries) {
    if (!isExecutionEntry(entry)) { result.push(entry); continue; }
    const key = entry.turn || entry.id;
    let group = groups.get(key);
    if (!group) {
      group = { id: "execution:" + key, type: "executionGroup", turn: entry.turn, entries: [] };
      groups.set(key, group);
      result.push(group);
    }
    group.entries.push(entry);
  }
  return result;
}
