import fs from "node:fs/promises";
import path from "node:path";
import type { AuditEntry } from "@gemini-local-bridge/shared";

const SENSITIVE_KEY_RE = /token|secret|password|apikey|api_key|authorization|cookie|credential/i;
const SENSITIVE_VALUE_RE = /(?:Bearer\s+[A-Za-z0-9._\-+/=]{12,}|(?:sk|ghp|gho|ghu|ghs|ghr|hf)_[A-Za-z0-9_\-]{12,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z\-_]{25,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/gi;
const MAX_AUDIT_BYTES = 10 * 1024 * 1024;

function redactString(input: string): string {
  const scrubbed = input.replace(SENSITIVE_VALUE_RE, "[REDACTED]");
  return scrubbed.length > 500 ? `${scrubbed.slice(0, 500)}...[+${scrubbed.length - 500} chars]` : scrubbed;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return redactString(value);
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
  return redactString(String(value));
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
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    try {
      const st = await fs.stat(this.filePath);
      if (st.size > MAX_AUDIT_BYTES) {
        await fs.rename(this.filePath, `${this.filePath}.1`).catch(() => {});
      }
    } catch {
      // file does not exist yet
    }
    await fs.appendFile(this.filePath, `${JSON.stringify(clean)}\n`, { encoding: "utf8", mode: 0o600 });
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
