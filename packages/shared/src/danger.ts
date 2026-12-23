export interface CommandRiskAssessment {
  highRisk: boolean;
  reasons: string[];
}

const HIGH_RISK_RULES: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:^|\s|;|&&|\|)format(\.com|\.exe)?\s+[a-z]:/i, reason: "Formatacao de disco detectada (format)." },
  { pattern: /\bdiskpart\b/i, reason: "Utilitario de particionamento de disco (diskpart)." },
  { pattern: /\bbcdedit\b/i, reason: "Modificacao de boot do Windows (bcdedit)." },
  { pattern: /\bClear-Disk\b/i, reason: "Limpeza de disco via PowerShell (Clear-Disk)." },
  { pattern: /\breg\s+delete\b/i, reason: "Remocao de chave de registro (reg delete)." },
  { pattern: /\b(Stop-Computer|Restart-Computer|shutdown(\.exe)?)\b/i, reason: "Desligamento ou reinicio do sistema." },
  {
    pattern: /\b(?:Remove-Item|ri|rm|erase|del)\b[^\n]*(?:-(?:Recurse|r|Force|fo)\b|\/s\b|\/q\b|\/f\b)/i,
    reason: "Remocao recursiva ou forcada detectada (Remove-Item/rm/del).",
  },
  {
    pattern: /\b(?:rd|rmdir)\b[^\n]*\/s\b/i,
    reason: "Remocao recursiva de diretorio (rd/rmdir /s).",
  },
  { pattern: /\brm\s+-[a-z]*r[a-z]*\b/i, reason: "Remocao recursiva detectada (rm -r)." },
  { pattern: /\b(?:Invoke-Expression|iex)\b/i, reason: "Execucao dinamica de string (Invoke-Expression/iex)." },
  { pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*(?:-(?:enc|encodedcommand|e)\b)/i, reason: "Execucao codificada do PowerShell (-EncodedCommand)." },
  { pattern: /\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm|curl|wget|certutil|bitsadmin)\b/i, reason: "Requisicao de rede ou download externo detectado." },
  { pattern: /\b(?:Start-Process|saps|Invoke-Command|icm|scriptblock::Create)\b/i, reason: "Execucao indireta de processo ou scriptblock." },
  { pattern: /(?:gemini-local-bridge|\\\.ssh\\|id_rsa|id_ed25519|\\\.env\b|cookies\.sqlite|login data)/i, reason: "Acesso potencial a segredos ou configuracao interna do bridge." },
];

const SAFE_TURBO_ALLOWLIST: RegExp[] = [
  /^git\s+(?:status|diff|log|branch|show)(?:\s+[\w./:=@-]+)*$/i,
  /^npm\s+(?:test|run\s+(?:test|typecheck|lint|build|check))$/i,
  /^npx\s+(?:tsc(?:\s+--noEmit)?|vitest\s+run)$/i,
  /^node\s+--test(?:\s+[\w./-]+)*$/i,
  /^(?:py|python|python3)\s+-m\s+(?:unittest|pytest)(?:\s+[\w./-]+)*$/i,
  /^pytest(?:\s+[\w./-]+)*$/i,
];

export function isSafeTurboCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  // Reject shell metacharacters, chaining, redirection, subexpressions, and backticks
  if (/[;&|`$<>()\r\n]/.test(trimmed)) return false;
  return SAFE_TURBO_ALLOWLIST.some((re) => re.test(trimmed));
}

export function assessCommandRisk(command: string): CommandRiskAssessment {
  const reasons: string[] = [];
  for (const rule of HIGH_RISK_RULES) {
    if (rule.pattern.test(command)) {
      reasons.push(rule.reason);
    }
  }
  return {
    highRisk: reasons.length > 0,
    reasons,
  };
}
