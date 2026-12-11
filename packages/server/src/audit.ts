import fs from "node:fs/promises";
import path from "node:path";
import type { AuditEntry } from "@gemini-local-bridge/shared";

const SENSITIVE_KEY_RE = /token|secret|password|apikey|api_key|authorization|cookie|credential/i;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}...[+${value.length - 500} chars]` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export class AuditLogger {
  private readonly filePath: string;

  constructor(configDir: string) {
    this.filePath = path.join(configDir, "audit.jsonl");
  }

  async log(entry: AuditEntry): Promise<void> {
    const clean: AuditEntry = {
      ...entry,
      args: (sanitizeValue(entry.args) as Record<string, unknown>) ?? {},
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(clean)}\n`, "utf8");
  }

  async readRecent(limit = 100): Promise<AuditEntry[]> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const lines = raw.trim().split(/\r?\n/).filter(Boolean);
      const slice = lines.slice(-limit).reverse();
      const entries: AuditEntry[] = [];
      for (const line of slice) {
        try {
          entries.push(JSON.parse(line) as AuditEntry);
        } catch {
          // ignore partial line
        }
      }
      return entries;
    } catch {
      return [];
    }
  }
}
