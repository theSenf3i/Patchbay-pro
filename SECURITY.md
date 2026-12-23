# Politica de Seguranca

Para reportar vulnerabilidades neste projeto, use o canal privado de avisos de seguranca do GitHub:

- https://github.com/theSenf3i/Patchbay-pro/security/advisories/new

Nao abra issues publicas com detalhes exploraveis.

## Modelo de ameaca local

- O daemon local escuta exclusivamente em `127.0.0.1`, valida headers `Host` e `Origin`, exige Bearer token CSPRNG com comparacao `timingSafeEqual` e fixa o `Origin` na extensao Chromium pareada.
- A pasta interna de configuracao (`config.json`, `state.db`, `audit.jsonl`) e bloqueada pelas politicas de acesso, inclusive contra exclusao ou movimentacao recursiva de diretorios ancestrais.
- `grep_search`, `find_files`, `read_file` e `git_diff` validam permissoes por arquivo e desativam hooks externos do Git (`core.fsmonitor`, `diff.external`, `textconv`).
- Comandos `run_command` rodam sem sandbox do sistema operacional quando aprovados; no modo `Turbo`, apenas comandos da allowlist segura executam sem pausa. O modo `Mega-Turbo` exige aceite explicito e e de inteira responsabilidade do usuario.
- A extensao MV3 separa privilegios entre o Side Panel e o `content.js`, nao envia o Bearer token ao content script e usa Shadow DOM `closed`.
