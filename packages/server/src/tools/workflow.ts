import type { ChecklistItem, TaskStatus } from "@gemini-local-bridge/shared";
import { ToolError, type ToolContext } from "./fs.js";

function wsKey(ctx: ToolContext): string {
  return ctx.config().activeWorkspace || "__global__";
}

export async function toolManageChecklist(
  ctx: ToolContext,
  args: {
    action: "get" | "set" | "update";
    steps?: ChecklistItem[];
  },
) {
  const ws = wsKey(ctx);
  if (args.action === "get") {
    return { workspace: ws, steps: ctx.store.getChecklist(ws) };
  }
  if (!args.steps) {
    throw new ToolError("INVALID_ARGS", "Informe steps[] para action=set/update.");
  }
  const saved = ctx.store.setChecklist(ws, args.steps);
  return { workspace: ws, steps: saved };
}

export async function toolManageTasks(
  ctx: ToolContext,
  args: {
    action: "list" | "create" | "update" | "delete";
    id?: string;
    title?: string;
    details?: string;
    status?: TaskStatus;
    priority?: number;
  },
) {
  const ws = wsKey(ctx);
  switch (args.action) {
    case "list":
      return { workspace: ws, tasks: ctx.store.listTasks(ws, args.status) };
    case "create": {
      if (!args.title?.trim()) {
        throw new ToolError("INVALID_ARGS", "Informe title para criar tarefa.");
      }
      const task = ctx.store.createTask({
        workspace: ws,
        title: args.title.trim(),
        details: args.details?.trim() ?? "",
        status: args.status ?? "todo",
        priority: args.priority ?? 2,
      });
      return { workspace: ws, task };
    }
    case "update": {
      if (!args.id) {
        throw new ToolError("INVALID_ARGS", "Informe id para atualizar tarefa.");
      }
      const task = ctx.store.updateTask(args.id, {
        title: args.title?.trim(),
        details: args.details,
        status: args.status,
        priority: args.priority,
      });
      if (!task) {
        throw new ToolError("NOT_FOUND", `Tarefa nao encontrada: ${args.id}`);
      }
      return { workspace: ws, task };
    }
    case "delete": {
      if (!args.id) {
        throw new ToolError("INVALID_ARGS", "Informe id para deletar tarefa.");
      }
      const deleted = ctx.store.deleteTask(args.id);
      return { workspace: ws, deleted, id: args.id };
    }
  }
}

export async function toolSaveArtifact(
  ctx: ToolContext,
  args: { name: string; content: string },
) {
  if (!args.name.trim()) {
    throw new ToolError("INVALID_ARGS", "Nome do artefato nao pode ser vazio.");
  }
  const ws = wsKey(ctx);
  const record = ctx.store.saveArtifact(ws, args.name.trim(), args.content);
  return {
    workspace: ws,
    name: record.name,
    bytes: Buffer.byteLength(record.content, "utf8"),
    updatedAt: record.updatedAt,
  };
}

export async function toolReadArtifact(ctx: ToolContext, args: { name?: string }) {
  const ws = wsKey(ctx);
  if (!args.name?.trim()) {
    return { workspace: ws, artifacts: ctx.store.listArtifacts(ws) };
  }
  const rec = ctx.store.readArtifact(ws, args.name.trim());
  if (!rec) {
    throw new ToolError("NOT_FOUND", `Artefato nao encontrado: ${args.name}`);
  }
  return rec;
}
