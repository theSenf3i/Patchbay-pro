import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PolicyBlockInfo } from "@gemini-local-bridge/shared";
import type { BridgeConfig } from "./config.js";

export type PolicyErrorCode = PolicyBlockInfo["code"];

export class PolicyError extends Error {
  readonly code: PolicyErrorCode;
  readonly details: PolicyBlockInfo;

  constructor(details: PolicyBlockInfo) {
    super(details.message);
    this.name = "PolicyError";
    this.code = details.code;
    this.details = details;
  }
}

interface OnceGrant {
  canonicalPath: string;
  op: "read" | "write";
  allowSensitive: boolean;
  expiresAt: number;
}

const BROWSER_SENSITIVE_NAMES = new Set([
  "cookies",
  "login data",
  "web data",
  "local state",
  "key4.db",
  "logins.json",
  "cookies.sqlite",
]);

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/\//g, "\\");
  // Keep trailing slash only for drive roots like C:\
  const stripped = resolved.length > 3 ? resolved.replace(/\\+$/, "") : resolved;
  return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}

export function isInsideDir(targetPath: string, rootDir: string): boolean {
  if (!rootDir) return false;
  const target = normalizeForCompare(targetPath);
  const root = normalizeForCompare(rootDir);
  if (target === root) return true;
  const prefix = root.endsWith("\\") ? root : `${root}\\`;
  return target.startsWith(prefix);
}

export function isSensitivePath(canonicalPath: string): boolean {
  const norm = normalizeForCompare(canonicalPath);
  const base = path.basename(norm);

  if (base === ".env" || base.startsWith(".env.")) {
    if (
      base === ".env.example" ||
      base === ".env.sample" ||
      base === ".env.template" ||
      base === ".env.dist"
    ) {
      return false;
    }
    return true;
  }

  if (
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.endsWith(".p12") ||
    base.endsWith(".pfx") ||
    base === "id_rsa" ||
    base === "id_ed25519" ||
    base === "id_ecdsa"
  ) {
    return true;
  }

  if (
    norm.includes("\\.ssh\\") ||
    norm.endsWith("\\.ssh") ||
    norm.includes("\\.gnupg\\") ||
    norm.endsWith("\\.aws\\credentials")
  ) {
    return true;
  }

  if (BROWSER_SENSITIVE_NAMES.has(base)) {
    return true;
  }

  return false;
}

async function realpathNearestAncestor(absPath: string): Promise<string> {
  const resolved = path.resolve(absPath);
  try {
    return await fs.realpath(resolved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return resolved;
    }
  }

  const missingSegments: string[] = [];
  let cursor = resolved;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
    try {
      const realParent = await fs.realpath(cursor);
      return path.join(realParent, ...missingSegments);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        return resolved;
      }
    }
  }
}

export class AccessPolicy {
  private readonly configDirCanonical: string;
  private readonly grants = new Map<string, OnceGrant>();

  constructor(
    private readonly configDir: string,
    private readonly getConfig: () => BridgeConfig,
  ) {
    this.configDirCanonical = path.resolve(configDir);
  }

  private async getCanonicalConfigDir(): Promise<string> {
    try {
      return await fs.realpath(this.configDirCanonical);
    } catch {
      return this.configDirCanonical;
    }
  }

  private pruneExpiredGrants(): void {
    const now = Date.now();
    for (const [id, grant] of this.grants.entries()) {
      if (grant.expiresAt <= now) {
        this.grants.delete(id);
      }
    }
  }

  async resolveCanonicalPath(inputPath: string): Promise<string> {
    const trimmed = inputPath.trim();
    if (!trimmed) {
      throw new PolicyError({
        requestedPath: inputPath,
        code: "INVALID_PATH",
        message: "Caminho vazio.",
        op: "read",
      });
    }

    const cfg = this.getConfig();
    if (path.isAbsolute(trimmed)) {
      return realpathNearestAncestor(trimmed);
    }
    if (!cfg.activeWorkspace) {
      throw new PolicyError({
        requestedPath: inputPath,
        code: "NO_WORKSPACE",
        message: "Nenhum workspace ativo selecionado para resolver caminho relativo.",
        op: "read",
      });
    }
    return realpathNearestAncestor(path.join(cfg.activeWorkspace, trimmed));
  }

  async issueOnceGrant(input: {
    path: string;
    op: "read" | "write";
    allowSensitive?: boolean;
    ttlMs?: number;
  }): Promise<{ grantId: string; canonicalPath: string; expiresAt: string }> {
    this.pruneExpiredGrants();
    const canonicalPath = await this.resolveCanonicalPath(input.path);
    const hardDir = await this.getCanonicalConfigDir();
    if (isInsideDir(canonicalPath, hardDir)) {
      throw new PolicyError({
        requestedPath: input.path,
        canonicalPath,
        code: "HARD_BLOCKED",
        message: "A pasta de configuracao interna do bridge e bloqueada permanentemente.",
        op: input.op,
      });
    }

    const grantId = `gr_${crypto.randomBytes(8).toString("hex")}`;
    const expiresAtMs = Date.now() + (input.ttlMs ?? 120_000);
    this.grants.set(grantId, {
      canonicalPath,
      op: input.op,
      allowSensitive: Boolean(input.allowSensitive),
      expiresAt: expiresAtMs,
    });
    return {
      grantId,
      canonicalPath,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  private consumeGrant(grantId: string | undefined, canonicalPath: string, op: "read" | "write"): OnceGrant | null {
    if (!grantId) return null;
    this.pruneExpiredGrants();
    const grant = this.grants.get(grantId);
    if (!grant) return null;
    if (normalizeForCompare(grant.canonicalPath) !== normalizeForCompare(canonicalPath)) {
      return null;
    }
    if (grant.op !== op) {
      return null;
    }
    // Single-use
    this.grants.delete(grantId);
    return grant;
  }

  private async getReadOnlyAllowlist(cfg: BridgeConfig): Promise<string[]> {
    const raw = [
      ...cfg.skillRoots,
      // @mr-only:start
      cfg.masterRouter.guideRoot,
      // @mr-only:end
      cfg.globalAgentsPath,
      path.join(os.homedir(), ".gemini", "config", "plugins"),
    ].filter(Boolean);
    const out: string[] = [];
    for (const p of raw) {
      out.push(await realpathNearestAncestor(p));
    }
    return out;
  }

  async assertAccess(inputPath: string, op: "read" | "write", grantId?: string): Promise<string> {
    let canonicalPath: string;
    try {
      canonicalPath = await this.resolveCanonicalPath(inputPath);
    } catch (err) {
      if (err instanceof PolicyError) {
        throw new PolicyError({ ...err.details, op });
      }
      throw err;
    }

    const cfg = this.getConfig();
    const hardDir = await this.getCanonicalConfigDir();
    if (isInsideDir(canonicalPath, hardDir)) {
      throw new PolicyError({
        requestedPath: inputPath,
        canonicalPath,
        code: "HARD_BLOCKED",
        message: "Acesso bloqueado: pasta interna de segredos/configuracao do bridge.",
        op,
      });
    }

    const activeWsReal = cfg.activeWorkspace ? await realpathNearestAncestor(cfg.activeWorkspace) : "";
    const allowedRootsReal = await Promise.all(cfg.allowedRoots.map((r) => realpathNearestAncestor(r)));
    const readOnlyAllowlist = await this.getReadOnlyAllowlist(cfg);

    const inWorkspace = activeWsReal ? isInsideDir(canonicalPath, activeWsReal) : false;
    const inAllowedRoots = allowedRootsReal.some((r) => isInsideDir(canonicalPath, r));
    const inReadOnlySkills = readOnlyAllowlist.some((r) => isInsideDir(canonicalPath, r));

    const grant = this.consumeGrant(grantId, canonicalPath, op);

    if (op === "read") {
      const scopeAllows = cfg.accessScope === "free-read" || cfg.accessScope === "full-local";
      if (!inWorkspace && !inAllowedRoots && !inReadOnlySkills && !scopeAllows && !grant) {
        throw new PolicyError({
          requestedPath: inputPath,
          canonicalPath,
          parentDir: path.dirname(canonicalPath),
          code: "OUTSIDE_WORKSPACE",
          message: `Leitura fora do workspace ativo: ${canonicalPath}`,
          op: "read",
        });
      }
    } else {
      const scopeAllows = cfg.accessScope === "full-local";
      if (!inWorkspace && !inAllowedRoots && !scopeAllows && !grant) {
        throw new PolicyError({
          requestedPath: inputPath,
          canonicalPath,
          parentDir: path.dirname(canonicalPath),
          code: "OUTSIDE_WORKSPACE",
          message: `Escrita fora do workspace ativo: ${canonicalPath}`,
          op: "write",
        });
      }
      if (inReadOnlySkills && !inWorkspace && !inAllowedRoots && !scopeAllows && !grant) {
        throw new PolicyError({
          requestedPath: inputPath,
          canonicalPath,
          parentDir: path.dirname(canonicalPath),
          code: "OUTSIDE_WORKSPACE",
          message: `Pasta de skills e somente leitura neste modo: ${canonicalPath}`,
          op: "write",
        });
      }
    }

    if (isSensitivePath(canonicalPath) && !(grant && grant.allowSensitive)) {
      throw new PolicyError({
        requestedPath: inputPath,
        canonicalPath,
        parentDir: path.dirname(canonicalPath),
        code: "SENSITIVE_PATH",
        message: `Arquivo sensivel requer confirmacao explicita: ${canonicalPath}`,
        op,
      });
    }

    return canonicalPath;
  }
}
