import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { promisify } from "node:util";
import type { BridgeConfig } from "../config.js";
import type { AccessPolicy } from "../policy.js";
import { ToolError } from "./fs.js";

const execFileAsync = promisify(execFile);

const MAX_RING_BYTES = 256 * 1024;
const MAX_TOOL_OUTPUT_CHARS = 24_000;

export interface TerminalTaskSummary {
  taskId: string;
  command: string;
  cwd: string;
  pid: number | null;
  status: "running" | "exited" | "killed" | "timed_out";
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  outputTail: string;
}

interface InternalTask {
  taskId: string;
  command: string;
  cwd: string;
  pid: number | null;
  status: "running" | "exited" | "killed" | "timed_out";
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  outputBuffer: string;
  proc: ChildProcessWithoutNullStreams;
  emitter: EventEmitter;
}

function appendRing(existing: string, chunk: string): string {
  const combined = existing + chunk;
  if (combined.length <= MAX_RING_BYTES) return combined;
  return combined.slice(combined.length - MAX_RING_BYTES);
}

function truncateHeadTail(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const head = Math.floor(maxChars * 0.4);
  const tail = maxChars - head;
  return {
    text: `${text.slice(0, head)}\n\n... [${text.length - maxChars} chars omitidos] ...\n\n${text.slice(text.length - tail)}`,
    truncated: true,
  };
}

export class TerminalManager {
  private readonly tasks = new Map<string, InternalTask>();

  constructor(
    private readonly getConfig: () => BridgeConfig,
    private readonly policy: AccessPolicy,
  ) {}

  private toSummary(t: InternalTask, tailChars = 4000): TerminalTaskSummary {
    return {
      taskId: t.taskId,
      command: t.command,
      cwd: t.cwd,
      pid: t.pid,
      status: t.status,
      exitCode: t.exitCode,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      outputTail: t.outputBuffer.slice(-tailChars),
    };
  }

  async runCommand(args: {
    command: string;
    cwd?: string;
    timeoutSeconds?: number;
    background?: boolean;
    grantId?: string;
  }): Promise<{
    taskId: string;
    cwd: string;
    status: string;
    exitCode: number | null;
    output: string;
    truncated: boolean;
    background: boolean;
  }> {
    if (!args.command.trim()) {
      throw new ToolError("INVALID_ARGS", "Comando vazio.");
    }

    const cfg = this.getConfig();
    const targetCwd = args.cwd?.trim() || cfg.activeWorkspace;
    if (!targetCwd) {
      throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para run_command.");
    }
    const canonicalCwd = await this.policy.assertAccess(targetCwd, "write", args.grantId);

    const taskId = `cmd_${crypto.randomBytes(5).toString("hex")}`;
    const utf8Command =
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${args.command}`;

    const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", utf8Command], {
      cwd: canonicalCwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const task: InternalTask = {
      taskId,
      command: args.command,
      cwd: canonicalCwd,
      pid: proc.pid ?? null,
      status: "running",
      exitCode: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      outputBuffer: "",
      proc,
      emitter: new EventEmitter(),
    };

    this.tasks.set(taskId, task);
    if (this.tasks.size > 100) {
      for (const [oldId, oldTask] of this.tasks.entries()) {
        if (this.tasks.size <= 100) break;
        if (oldTask.status !== "running") {
          this.tasks.delete(oldId);
        }
      }
    }

    const pushChunk = (stream: "stdout" | "stderr", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      task.outputBuffer = appendRing(task.outputBuffer, text);
      task.emitter.emit("data", { stream, text });
    };

    proc.stdout.on("data", (d: Buffer) => pushChunk("stdout", d));
    proc.stderr.on("data", (d: Buffer) => pushChunk("stderr", d));

    const donePromise = new Promise<void>((resolve) => {
      proc.on("close", (code) => {
        if (task.status === "running") {
          task.status = "exited";
        }
        task.exitCode = code;
        task.endedAt = new Date().toISOString();
        task.emitter.emit("done", { status: task.status, exitCode: code });
        resolve();
      });
      proc.on("error", (err) => {
        const msg = `\n[process error: ${err.message}]\n`;
        task.outputBuffer = appendRing(task.outputBuffer, msg);
        if (task.status === "running") {
          task.status = "exited";
        }
        task.exitCode = 1;
        task.endedAt = new Date().toISOString();
        task.emitter.emit("data", { stream: "stderr", text: msg });
        task.emitter.emit("done", { status: task.status, exitCode: 1 });
        resolve();
      });
    });

    if (args.background) {
      // Wait briefly so quick startup failures show up immediately
      await Promise.race([donePromise, new Promise((r) => setTimeout(r, 250))]);
      const clipped = truncateHeadTail(task.outputBuffer);
      return {
        taskId: task.taskId,
        cwd: task.cwd,
        status: task.status,
        exitCode: task.exitCode,
        output: clipped.text,
        truncated: clipped.truncated,
        background: true,
      };
    }

    const timeoutMs = Math.max(1, Math.min(300, args.timeoutSeconds ?? 30)) * 1000;
    const timer = setTimeout(() => {
      if (task.status === "running") {
        task.status = "timed_out";
        void this.killTask(taskId, true);
      }
    }, timeoutMs);

    await donePromise;
    clearTimeout(timer);

    const clipped = truncateHeadTail(task.outputBuffer);
    return {
      taskId: task.taskId,
      cwd: task.cwd,
      status: task.status,
      exitCode: task.exitCode,
      output: clipped.text,
      truncated: clipped.truncated,
      background: false,
    };
  }

  listTasks(): TerminalTaskSummary[] {
    return Array.from(this.tasks.values())
      .slice(-30)
      .reverse()
      .map((t) => this.toSummary(t, 1200));
  }

  getTaskStatus(taskId: string): TerminalTaskSummary {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new ToolError("TASK_NOT_FOUND", `Tarefa de terminal nao encontrada: ${taskId}`);
    }
    return this.toSummary(task, 16_000);
  }

  sendInput(taskId: string, input: string): { taskId: string; sent: boolean } {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new ToolError("TASK_NOT_FOUND", `Tarefa de terminal nao encontrada: ${taskId}`);
    }
    if (task.status !== "running") {
      throw new ToolError("TASK_NOT_RUNNING", `Processo ja encerrado (${task.status}).`);
    }
    task.proc.stdin.write(input);
    return { taskId, sent: true };
  }

  subscribe(
    taskId: string,
    onData: (ev: { stream: "stdout" | "stderr"; text: string }) => void,
    onDone: (ev: { status: string; exitCode: number | null }) => void,
  ): () => void {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new ToolError("TASK_NOT_FOUND", `Tarefa de terminal nao encontrada: ${taskId}`);
    }
    if (task.outputBuffer) {
      onData({ stream: "stdout", text: task.outputBuffer });
    }
    if (task.status !== "running") {
      onDone({ status: task.status, exitCode: task.exitCode });
      return () => {};
    }
    task.emitter.on("data", onData);
    task.emitter.on("done", onDone);
    return () => {
      task.emitter.off("data", onData);
      task.emitter.off("done", onDone);
    };
  }

  async killTask(taskId: string, preserveTimeoutStatus = false): Promise<{ taskId: string; killed: boolean }> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new ToolError("TASK_NOT_FOUND", `Tarefa de terminal nao encontrada: ${taskId}`);
    }
    if (!preserveTimeoutStatus && task.status === "running") {
      task.status = "killed";
    }
    if (process.platform === "win32" && task.pid) {
      try {
        await execFileAsync("taskkill", ["/PID", String(task.pid), "/T", "/F"], {
          windowsHide: true,
          timeout: 5000,
        });
        return { taskId, killed: true };
      } catch {
        // Fall back to direct kill if taskkill exited non-zero
      }
    }
    try {
      task.proc.kill("SIGKILL");
    } catch {
      // ignore already exited
    }
    return { taskId, killed: true };
  }

  async killAll(): Promise<void> {
    const running = Array.from(this.tasks.values()).filter((t) => t.status === "running");
    await Promise.all(running.map((t) => this.killTask(t.taskId)));
  }
}
