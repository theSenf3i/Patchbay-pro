import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { CheckpointSummary } from "@gemini-local-bridge/shared";
import type { AccessPolicy } from "./policy.js";
import type { BridgeStore, CheckpointRecord } from "./store.js";

const MAX_CHECKPOINT_BYTES = 5 * 1024 * 1024;

export interface CaptureResult {
  captured: boolean;
  checkpointId?: string;
  warning?: string;
}

export async function captureCheckpoint(params: {
  store: BridgeStore;
  workspace: string;
  filePath: string;
  op: "write" | "edit" | "move_from" | "move_to" | "delete";
  turnId?: string;
}): Promise<CaptureResult> {
  const turnId = params.turnId || `turn_${Date.now().toString(36)}`;
  let existed = false;
  let bytes = 0;
  let contentBase64 = "";

  try {
    const stat = await fs.stat(params.filePath);
    if (!stat.isFile()) {
      return { captured: false, warning: "Checkpoint ignorado: alvo nao e arquivo regular." };
    }
    if (stat.size > MAX_CHECKPOINT_BYTES) {
      return {
        captured: false,
        warning: `Checkpoint ignorado: arquivo maior que 5 MB (${stat.size} bytes).`,
      };
    }
    const buf = await fs.readFile(params.filePath);
    existed = true;
    bytes = buf.length;
    contentBase64 = buf.toString("base64");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
    existed = false;
    bytes = 0;
    contentBase64 = "";
  }

  const rec: CheckpointRecord = {
    id: `chk_${crypto.randomBytes(6).toString("hex")}`,
    turnId,
    workspace: params.workspace || path.dirname(params.filePath),
    filePath: params.filePath,
    op: params.op,
    existed,
    contentBase64,
    bytes,
    createdAt: new Date().toISOString(),
    revertedAt: null,
  };
  params.store.insertCheckpoint(rec);
  return { captured: true, checkpointId: rec.id };
}

export function listCheckpoints(store: BridgeStore, workspace: string, limit = 50): CheckpointSummary[] {
  return store.listCheckpoints(workspace, limit);
}

async function applyRevertRecord(rec: CheckpointRecord, policy: AccessPolicy): Promise<void> {
  // Verify the file path is still permitted before modifying disk
  const target = await policy.assertAccess(rec.filePath, "write");
  if (rec.existed) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const buf = Buffer.from(rec.contentBase64, "base64");
    const tmp = `${target}.revert.${crypto.randomBytes(4).toString("hex")}`;
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, target);
  } else {
    try {
      await fs.unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
}

export async function revertCheckpoint(
  store: BridgeStore,
  id: string,
  policy: AccessPolicy,
): Promise<{ reverted: boolean; checkpoint: CheckpointSummary }> {
  const rec = store.getCheckpoint(id);
  if (!rec) {
    throw new Error(`Checkpoint nao encontrado: ${id}`);
  }
  if (rec.revertedAt) {
    throw new Error(`Checkpoint ja foi revertido em ${rec.revertedAt}`);
  }
  await applyRevertRecord(rec, policy);
  store.markCheckpointReverted(rec.id);
  const updated = store.getCheckpoint(id);
  return {
    reverted: true,
    checkpoint: {
      id: rec.id,
      turnId: rec.turnId,
      workspace: rec.workspace,
      filePath: rec.filePath,
      op: rec.op,
      existed: rec.existed,
      bytes: rec.bytes,
      createdAt: rec.createdAt,
      revertedAt: updated?.revertedAt ?? new Date().toISOString(),
    },
  };
}

export async function revertTurnCheckpoints(
  store: BridgeStore,
  turnId: string,
  policy: AccessPolicy,
): Promise<{ revertedIds: string[] }> {
  const recs = store.getCheckpointsByTurn(turnId);
  const revertedIds: string[] = [];
  for (const rec of recs) {
    await applyRevertRecord(rec, policy);
    store.markCheckpointReverted(rec.id);
    revertedIds.push(rec.id);
  }
  return { revertedIds };
}
