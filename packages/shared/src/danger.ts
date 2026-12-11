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
    pattern: /Remove-Item\b[^\n]*(?:-Recurse|-r\b)[^\n]*(?:-Force|-fo\b)[^\n]*(?:[a-z]:\\(?:\s|$|["'])|\$env:USERPROFILE|\$HOME|~)/i,
    reason: "Remove-Item recursivo forcado em raiz ou perfil do usuario.",
  },
  {
    pattern: /\b(?:rd|rmdir)\s+\/s\s+\/q\s+(?:["']?[a-z]:\\["']?(?:\s|$)|%userprofile%)/i,
    reason: "Remocao recursiva forcada (rd/rmdir /s /q) em raiz ou perfil.",
  },
  { pattern: /\brm\s+-rf\s+\/(?:\s|$|\*)/i, reason: "Remocao recursiva em raiz (rm -rf /)." },
  { pattern: /\b(?:Invoke-Expression|iex)\s*\(/i, reason: "Execucao dinamica de string (Invoke-Expression/iex)." },
];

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
