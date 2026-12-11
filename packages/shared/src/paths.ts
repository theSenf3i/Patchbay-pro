export interface ExtractedPathRef {
  raw: string;
  path: string;
  startLine?: number;
  endLine?: number;
  kind: "windows" | "workspace";
}

export interface PromptDirectives {
  // @mr-only:start
  masterRouter: {
    raw: string;
    query: string;
  } | null;
  // @mr-only:end
  paths: ExtractedPathRef[];
}

function stripFencedCodeBlocks(text: string): string {
  // Replace fenced code blocks with spaces of same line count to keep detection clean
  return text.replace(/```[\s\S]*?```/g, " ");
}

function parseLineRangeSuffix(raw: string): { path: string; startLine?: number; endLine?: number } {
  const match = raw.match(/^(.*?):(\d+)(?:-(\d+))?$/);
  if (!match) {
    return { path: raw };
  }
  const base = match[1] ?? raw;
  // Ensure we didn't split Windows drive letter like C:\foo
  if (base.length <= 2 && /^[a-zA-Z]:$/.test(base)) {
    return { path: raw };
  }
  const start = Number(match[2]);
  const end = match[3] ? Number(match[3]) : undefined;
  return {
    path: base,
    startLine: Number.isFinite(start) && start > 0 ? start : undefined,
    endLine: end !== undefined && Number.isFinite(end) && end >= start ? end : undefined,
  };
}

function cleanTrailingPunctuation(token: string): string {
  return token.replace(/[),.;!?]+$/, "");
}

export function extractPromptDirectives(prompt: string): PromptDirectives {
  const sanitized = stripFencedCodeBlocks(prompt);

  // @mr-only:start
  let masterRouter: PromptDirectives["masterRouter"] = null;
  const routerMatch = sanitized.match(/(?:^|\s)(\/master-router\b([^\r\n]*))?/i);
  const explicitMatch = sanitized.match(/(?:^|\s)(\/master-router(?:\s+([^\r\n]+))?)/i);
  if (explicitMatch && explicitMatch[1]) {
    const rawDirective = explicitMatch[1].trim();
    const afterCmd = (explicitMatch[2] ?? "").trim();
    const strippedWhole = sanitized.replace(/(?:^|\s)\/master-router\b/gi, " ").replace(/\s+/g, " ").trim();
    masterRouter = {
      raw: rawDirective,
      query: afterCmd || strippedWhole,
    };
  }
  void routerMatch;
  // @mr-only:end

  const refs: ExtractedPathRef[] = [];
  const seen = new Set<string>();

  const pushRef = (ref: ExtractedPathRef) => {
    const cleanPath = ref.path.trim();
    if (!cleanPath) return;
    const key = `${ref.kind}:${cleanPath.toLowerCase()}:${ref.startLine ?? ""}:${ref.endLine ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ ...ref, path: cleanPath });
  };

  // Mask already matched spans so unquoted regex doesn't double-capture inside quotes
  let working = sanitized;

  // 1. Quoted Windows paths: "C:\path with spaces\file.ts":10-20 or "C:\path\file.ts:10-20"
  const quotedWinRegex = /"([a-zA-Z]:[\\/][^"]+)"(?::(\d+)(?:-(\d+))?)?/g;
  working = working.replace(quotedWinRegex, (full, inner: string, extStart?: string, extEnd?: string) => {
    const parsedInner = parseLineRangeSuffix(inner);
    const startLine = extStart ? Number(extStart) : parsedInner.startLine;
    const endLine = extEnd ? Number(extEnd) : parsedInner.endLine;
    pushRef({
      raw: full,
      path: parsedInner.path,
      startLine,
      endLine,
      kind: "windows",
    });
    return " ".repeat(full.length);
  });

  // 2. Quoted workspace @ refs: @"src/my file.ts":1-20
  const quotedAtRegex = /(?:^|[\s(])@"([^"]+)"(?::(\d+)(?:-(\d+))?)?/g;
  working = working.replace(quotedAtRegex, (full, inner: string, extStart?: string, extEnd?: string) => {
    const parsedInner = parseLineRangeSuffix(inner);
    pushRef({
      raw: full.trim(),
      path: parsedInner.path,
      startLine: extStart ? Number(extStart) : parsedInner.startLine,
      endLine: extEnd ? Number(extEnd) : parsedInner.endLine,
      kind: "workspace",
    });
    return " ".repeat(full.length);
  });

  // 3. Unquoted Windows paths: C:\foo\bar.ts or D:/foo/bar:12-30
  const unquotedWinRegex = /(?:^|[\s([{"'])([a-zA-Z]:[\\/][^\s"'<>|*?`]+)/g;
  working = working.replace(unquotedWinRegex, (full, rawPath: string) => {
    const cleaned = cleanTrailingPunctuation(rawPath);
    const parsed = parseLineRangeSuffix(cleaned);
    pushRef({
      raw: cleaned,
      path: parsed.path,
      startLine: parsed.startLine,
      endLine: parsed.endLine,
      kind: "windows",
    });
    return " ".repeat(full.length);
  });

  // 4. Unquoted workspace @ refs: @src/app.ts or @packages/server/src/daemon.ts:1-80
  // Requires start of string or whitespace/punctuation before '@', avoiding emails like user@domain.com
  const unquotedAtRegex = /(?:^|[\s([{"'])(@([^\s"'<>|*?`@]+))/g;
  working.replace(unquotedAtRegex, (full, rawToken: string, body: string) => {
    // Ignore social handles or bare words with no slash, dot, or backslash? Allow single filename with extension or dir/file
    const cleanedBody = cleanTrailingPunctuation(body);
    if (!cleanedBody || cleanedBody.startsWith("http://") || cleanedBody.startsWith("https://")) {
      return full;
    }
    const parsed = parseLineRangeSuffix(cleanedBody);
    pushRef({
      raw: cleanTrailingPunctuation(rawToken),
      path: parsed.path,
      startLine: parsed.startLine,
      endLine: parsed.endLine,
      kind: "workspace",
    });
    return full;
  });

  return {
    // @mr-only:start
    masterRouter,
    // @mr-only:end
    paths: refs,
  };
}
