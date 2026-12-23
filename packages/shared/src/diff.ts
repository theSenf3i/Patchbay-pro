import { createTwoFilesPatch } from "diff";

export interface UnifiedDiffResult {
  patch: string;
  added: number;
  removed: number;
  truncated: boolean;
}

export function buildUnifiedDiff(
  filePath: string,
  beforeText: string,
  afterText: string,
  maxLines = 400,
): UnifiedDiffResult {
  const raw = createTwoFilesPatch(filePath, filePath, beforeText, afterText, "before", "after", {
    context: 3,
  });
  const lines = raw.split(/\r?\n/);
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  if (lines.length <= maxLines) {
    return { patch: raw, added, removed, truncated: false };
  }
  const clipped = lines.slice(0, maxLines);
  clipped.push(`... [diff truncado: ${lines.length - maxLines} linhas omitidas]`);
  return {
    patch: clipped.join("\n"),
    added,
    removed,
    truncated: true,
  };
}
