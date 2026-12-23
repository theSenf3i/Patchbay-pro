import { isSafeTurboCommand, READ_ONLY_TOOLS } from "@gemini-local-bridge/shared";

export type ExecutionMode = "request-review" | "auto-approve" | "turbo" | "mega-turbo";

export const EXECUTION_MODE_ORDER: readonly ExecutionMode[] = [
  "request-review",
  "auto-approve",
  "turbo",
  "mega-turbo",
];

export const EXECUTION_MODE_META: Record<
  ExecutionMode,
  { label: string; shortLabel: string; description: string }
> = {
  "request-review": {
    label: "Request Review",
    shortLabel: "Review",
    description:
      "Leitura automatica no workspace; pede revisao antes de editar arquivos ou rodar comandos.",
  },
  "auto-approve": {
    label: "Auto-Approve",
    shortLabel: "Auto",
    description:
      "Le e edita arquivos no workspace automaticamente (com checkpoint); comandos de terminal pedem revisao.",
  },
  turbo: {
    label: "Turbo",
    shortLabel: "Turbo",
    description:
      "Executa leitura, edicoes (exceto delete_path) e comandos seguros da allowlist automaticamente no workspace. Demais comandos, arquivos sensiveis e MCPs externos pausam.",
  },
  "mega-turbo": {
    label: "Mega-Turbo",
    shortLabel: "MEGA",
    description:
      "Execucao autonoma maxima: aprova leitura, edicoes, terminal (inclusive comandos de alto risco) e MCPs externos sem pausa. Uso inteiramente por conta e risco do usuario.",
  },
};

export const MEGA_TURBO_WARNING = {
  title: "Aviso de seguranca: ativar modo Mega-Turbo",
  lead: "Este modo desativa as pausas de revisao automaticas da extensao. Leia com atencao antes de continuar:",
  bullets: [
    "Risco elevado de perda de dados: o programa pode alterar, sobrescrever ou excluir arquivos importantes do seu projeto (e de outras pastas, se o escopo estiver em full-local) sem pedir confirmacao previa.",
    "Comandos de terminal marcados como alto risco e servidores MCP externos conectados passam a ser executados automaticamente.",
    "Falhas do modelo ou instrucoes maliciosas contidas em arquivos e saidas podem provocar acoes indesejadas.",
    "Qualquer uso do modo Mega-Turbo e inteiramente por conta e risco do usuario. O desenvolvedor nao se responsabiliza por arquivos excluidos, danos ao sistema ou qualquer outro problema decorrente do uso.",
  ],
  checkboxLabel:
    "Entendo os riscos, sei que arquivos importantes podem ser excluidos e aceito que todo o uso e por minha conta e risco, sem responsabilizacao do autor.",
  confirmLabel: "Aceitar risco e ativar Mega-Turbo",
  cancelLabel: "Cancelar",
  fallbackReviewLabel: "Voltar para Review",
} as const;

export const WORKSPACE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "write_file",
  "edit_file",
  "move_path",
  "manage_checklist",
  "manage_tasks",
  "save_artifact",
]);

export const TERMINAL_AUTO_TOOLS: ReadonlySet<string> = new Set([
  "run_command",
  "send_input",
  "kill_task",
]);

export function resolveExecutionMode(
  raw: { executionMode?: unknown; autoWriteInWorkspace?: unknown } | undefined,
): ExecutionMode {
  if (
    raw?.executionMode === "request-review" ||
    raw?.executionMode === "auto-approve" ||
    raw?.executionMode === "turbo" ||
    raw?.executionMode === "mega-turbo"
  ) {
    return raw.executionMode;
  }
  if (raw?.autoWriteInWorkspace === true) {
    return "auto-approve";
  }
  return "request-review";
}

export function enforceMegaTurboAcceptance(
  mode: ExecutionMode,
  accepted: boolean,
  fallback: ExecutionMode = "request-review",
): ExecutionMode {
  if (mode === "mega-turbo" && !accepted) {
    return fallback === "mega-turbo" ? "request-review" : fallback;
  }
  return mode;
}

export function nextExecutionMode(current: ExecutionMode): ExecutionMode {
  const idx = EXECUTION_MODE_ORDER.indexOf(current);
  const nextIdx = (idx + 1) % EXECUTION_MODE_ORDER.length;
  return EXECUTION_MODE_ORDER[nextIdx] ?? "request-review";
}

export function shouldAutoExecuteTool(params: {
  mode: ExecutionMode;
  tool: string;
  command?: string;
  highRisk: boolean;
  allowAutoExecute: boolean;
  autoTurnsUsed: number;
  maxAutoTurns: number;
}): boolean {
  if (!params.allowAutoExecute) return false;
  if (params.autoTurnsUsed >= params.maxAutoTurns) return false;

  if (params.mode === "mega-turbo") {
    return params.tool.trim().length > 0;
  }

  if (params.highRisk) return false;
  if (params.tool.includes("__")) return false;

  if (READ_ONLY_TOOLS.has(params.tool)) {
    return true;
  }
  if (params.tool === "delete_path") {
    return false;
  }
  if (WORKSPACE_WRITE_TOOLS.has(params.tool)) {
    return params.mode === "auto-approve" || params.mode === "turbo";
  }
  if (TERMINAL_AUTO_TOOLS.has(params.tool)) {
    if (params.mode !== "turbo") return false;
    if (params.tool === "run_command") {
      return typeof params.command === "string" && isSafeTurboCommand(params.command);
    }
    return false;
  }
  return false;
}
