import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ChecklistItem,
  CheckpointSummary,
  // @mr-only:start
  MasterRouterResult,
  // @mr-only:end
  TaskItem,
  TaskStatus,
} from "@gemini-local-bridge/shared";

export interface CheckpointRecord extends CheckpointSummary {
  contentBase64: string;
}

export interface ArtifactRecord {
  name: string;
  workspace: string;
  content: string;
  updatedAt: string;
}

// @mr-only:start
export interface RouterHistoryRecord {
  id: string;
  workspace: string;
  query: string;
  tier: number;
  matchedDomains: string[];
  result: MasterRouterResult;
  createdAt: string;
}
// @mr-only:end

export class BridgeStore {
  private readonly db: DatabaseSync;

  constructor(configDir: string) {
    const dbPath = path.join(configDir, "state.db");
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo',
        priority INTEGER NOT NULL DEFAULT 2,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_ws ON tasks(workspace, status);

      CREATE TABLE IF NOT EXISTS artifacts (
        workspace TEXT NOT NULL,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace, name)
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        file_path TEXT NOT NULL,
        op TEXT NOT NULL,
        existed INTEGER NOT NULL,
        content_base64 TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        reverted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_checkpoints_ws ON checkpoints(workspace, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_checkpoints_turn ON checkpoints(turn_id);

      CREATE TABLE IF NOT EXISTS checklists (
        workspace TEXT PRIMARY KEY,
        steps_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // @mr-only:start
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS router_history (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        query TEXT NOT NULL,
        tier INTEGER NOT NULL,
        matched_domains TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_router_ws ON router_history(workspace, created_at DESC);
    `);
    // @mr-only:end
  }

  close(): void {
    this.db.close();
  }

  // --- Tasks ---

  listTasks(workspace: string, status?: TaskStatus): TaskItem[] {
    const rows = status
      ? (this.db
          .prepare(
            "SELECT id, workspace, title, details, status, priority, created_at, updated_at FROM tasks WHERE workspace = ? AND status = ? ORDER BY priority ASC, created_at DESC",
          )
          .all(workspace, status) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            "SELECT id, workspace, title, details, status, priority, created_at, updated_at FROM tasks WHERE workspace = ? ORDER BY priority ASC, created_at DESC",
          )
          .all(workspace) as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r["id"]),
      workspace: String(r["workspace"]),
      title: String(r["title"]),
      details: String(r["details"] ?? ""),
      status: String(r["status"]) as TaskStatus,
      priority: Number(r["priority"] ?? 2),
      createdAt: String(r["created_at"]),
      updatedAt: String(r["updated_at"]),
    }));
  }

  createTask(input: {
    workspace: string;
    title: string;
    details?: string;
    status?: TaskStatus;
    priority?: number;
  }): TaskItem {
    const now = new Date().toISOString();
    const item: TaskItem = {
      id: `tsk_${crypto.randomBytes(5).toString("hex")}`,
      workspace: input.workspace,
      title: input.title,
      details: input.details ?? "",
      status: input.status ?? "todo",
      priority: input.priority ?? 2,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        "INSERT INTO tasks (id, workspace, title, details, status, priority, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        item.id,
        item.workspace,
        item.title,
        item.details,
        item.status,
        item.priority,
        item.createdAt,
        item.updatedAt,
      );
    return item;
  }

  updateTask(
    id: string,
    patch: { title?: string; details?: string; status?: TaskStatus; priority?: number },
  ): TaskItem | null {
    const row = this.db
      .prepare("SELECT id, workspace, title, details, status, priority, created_at, updated_at FROM tasks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;

    const updated: TaskItem = {
      id: String(row["id"]),
      workspace: String(row["workspace"]),
      title: patch.title ?? String(row["title"]),
      details: patch.details ?? String(row["details"] ?? ""),
      status: patch.status ?? (String(row["status"]) as TaskStatus),
      priority: patch.priority ?? Number(row["priority"] ?? 2),
      createdAt: String(row["created_at"]),
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare("UPDATE tasks SET title = ?, details = ?, status = ?, priority = ?, updated_at = ? WHERE id = ?")
      .run(updated.title, updated.details, updated.status, updated.priority, updated.updatedAt, id);
    return updated;
  }

  deleteTask(id: string): boolean {
    const res = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Checklists ---

  getChecklist(workspace: string): ChecklistItem[] {
    const row = this.db
      .prepare("SELECT steps_json FROM checklists WHERE workspace = ?")
      .get(workspace) as Record<string, unknown> | undefined;
    if (!row) return [];
    try {
      return JSON.parse(String(row["steps_json"])) as ChecklistItem[];
    } catch {
      return [];
    }
  }

  setChecklist(workspace: string, steps: ChecklistItem[]): ChecklistItem[] {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO checklists (workspace, steps_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(workspace) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at",
      )
      .run(workspace, JSON.stringify(steps), now);
    return steps;
  }

  // --- Artifacts ---

  saveArtifact(workspace: string, name: string, content: string): ArtifactRecord {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO artifacts (workspace, name, content, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace, name) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
      )
      .run(workspace, name, content, updatedAt);
    return { workspace, name, content, updatedAt };
  }

  readArtifact(workspace: string, name: string): ArtifactRecord | null {
    const row = this.db
      .prepare("SELECT workspace, name, content, updated_at FROM artifacts WHERE workspace = ? AND name = ?")
      .get(workspace, name) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      workspace: String(row["workspace"]),
      name: String(row["name"]),
      content: String(row["content"]),
      updatedAt: String(row["updated_at"]),
    };
  }

  listArtifacts(workspace: string): Array<{ name: string; updatedAt: string; bytes: number }> {
    const rows = this.db
      .prepare("SELECT name, length(content) as bytes, updated_at FROM artifacts WHERE workspace = ? ORDER BY updated_at DESC")
      .all(workspace) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      name: String(r["name"]),
      bytes: Number(r["bytes"] ?? 0),
      updatedAt: String(r["updated_at"]),
    }));
  }

  // --- Checkpoints ---

  insertCheckpoint(rec: CheckpointRecord): void {
    this.db
      .prepare(
        "INSERT INTO checkpoints (id, turn_id, workspace, file_path, op, existed, content_base64, bytes, created_at, reverted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        rec.id,
        rec.turnId,
        rec.workspace,
        rec.filePath,
        rec.op,
        rec.existed ? 1 : 0,
        rec.contentBase64,
        rec.bytes,
        rec.createdAt,
        rec.revertedAt,
      );
  }

  listCheckpoints(workspace: string, limit = 50): CheckpointSummary[] {
    const rows = workspace
      ? (this.db
          .prepare(
            "SELECT id, turn_id, workspace, file_path, op, existed, bytes, created_at, reverted_at FROM checkpoints WHERE workspace = ? ORDER BY created_at DESC LIMIT ?",
          )
          .all(workspace, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            "SELECT id, turn_id, workspace, file_path, op, existed, bytes, created_at, reverted_at FROM checkpoints ORDER BY created_at DESC LIMIT ?",
          )
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r["id"]),
      turnId: String(r["turn_id"]),
      workspace: String(r["workspace"]),
      filePath: String(r["file_path"]),
      op: String(r["op"]),
      existed: Number(r["existed"]) === 1,
      bytes: Number(r["bytes"] ?? 0),
      createdAt: String(r["created_at"]),
      revertedAt: r["reverted_at"] ? String(r["reverted_at"]) : null,
    }));
  }

  getCheckpoint(id: string): CheckpointRecord | null {
    const r = this.db
      .prepare(
        "SELECT id, turn_id, workspace, file_path, op, existed, content_base64, bytes, created_at, reverted_at FROM checkpoints WHERE id = ?",
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r["id"]),
      turnId: String(r["turn_id"]),
      workspace: String(r["workspace"]),
      filePath: String(r["file_path"]),
      op: String(r["op"]),
      existed: Number(r["existed"]) === 1,
      contentBase64: String(r["content_base64"] ?? ""),
      bytes: Number(r["bytes"] ?? 0),
      createdAt: String(r["created_at"]),
      revertedAt: r["reverted_at"] ? String(r["reverted_at"]) : null,
    };
  }

  getCheckpointsByTurn(turnId: string): CheckpointRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, turn_id, workspace, file_path, op, existed, content_base64, bytes, created_at, reverted_at FROM checkpoints WHERE turn_id = ? AND reverted_at IS NULL ORDER BY rowid DESC",
      )
      .all(turnId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r["id"]),
      turnId: String(r["turn_id"]),
      workspace: String(r["workspace"]),
      filePath: String(r["file_path"]),
      op: String(r["op"]),
      existed: Number(r["existed"]) === 1,
      contentBase64: String(r["content_base64"] ?? ""),
      bytes: Number(r["bytes"] ?? 0),
      createdAt: String(r["created_at"]),
      revertedAt: r["reverted_at"] ? String(r["reverted_at"]) : null,
    }));
  }

  markCheckpointReverted(id: string): void {
    this.db.prepare("UPDATE checkpoints SET reverted_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  // @mr-only:start
  // --- Master Router History ---

  saveRouterRun(workspace: string, result: MasterRouterResult): RouterHistoryRecord {
    const rec: RouterHistoryRecord = {
      id: `rtr_${crypto.randomBytes(5).toString("hex")}`,
      workspace,
      query: result.query,
      tier: result.tier,
      matchedDomains: result.matched_domains,
      result,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO router_history (id, workspace, query, tier, matched_domains, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        rec.id,
        rec.workspace,
        rec.query,
        rec.tier,
        JSON.stringify(rec.matchedDomains),
        JSON.stringify(rec.result),
        rec.createdAt,
      );
    // Prune older than 30 per workspace
    this.db
      .prepare(
        "DELETE FROM router_history WHERE workspace = ? AND id NOT IN (SELECT id FROM router_history WHERE workspace = ? ORDER BY created_at DESC LIMIT 30)",
      )
      .run(workspace, workspace);
    return rec;
  }

  listRouterHistory(workspace: string, limit = 15): RouterHistoryRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace, query, tier, matched_domains, result_json, created_at FROM router_history WHERE workspace = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(workspace, limit) as Array<Record<string, unknown>>;
    const out: RouterHistoryRecord[] = [];
    for (const r of rows) {
      try {
        out.push({
          id: String(r["id"]),
          workspace: String(r["workspace"]),
          query: String(r["query"]),
          tier: Number(r["tier"]),
          matchedDomains: JSON.parse(String(r["matched_domains"])) as string[],
          result: JSON.parse(String(r["result_json"])) as MasterRouterResult,
          createdAt: String(r["created_at"]),
        });
      } catch {
        // skip corrupted row
      }
    }
    return out;
  }
  // @mr-only:end
}
