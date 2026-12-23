# Patchbay

Extensao Chromium (Side Panel IDE + script no `gemini.google.com`) ligada a um servidor MCP local de verdade, sem API key e sem mexer nos seus cookies.

---

## Parte 1: O projeto

Se voce usa o Gemini direto no navegador, conhece a novela: toda hora tem que juntar arquivo, zipar pasta, subir anexo na mao e reexplicar o projeto quando muda tres linhas de codigo. O Patchbay corta essa volta. Voce continua usando a sua propria aba logada do `gemini.google.com` no Chrome, Edge ou Brave, manda `@src/arquivo.ts` ou `C:\caminho\do\projeto` e a extensao puxa direto do disco, ou executa chamadas MCP com preview de diff antes de encostar em qualquer linha.

```text
Navegador (sua aba real de gemini.google.com, ja logada)
  ├── Content Script (Shadow DOM isolado):
  │     • le caminhos (@relativo, C:\absoluto, faixas :10-40) com Ctrl+Shift+L
  │     • empacota pastas inteiras respeitando .gitignore
  │     • detecta blocos mcp-call na resposta e mostra card com diff + aprovacao
  └── Side Panel IDE (ao lado do chat):
        • Arquivos, Busca (grep regex), Exec, Tarefas, Skills, Term (SSE), Git + Checkpoints
               │
               │ chrome.runtime -> Service Worker
               ▼ HTTP / SSE em 127.0.0.1:47821 (chave Bearer local + Origin travado)
Daemon Local + Servidor MCP (@modelcontextprotocol/sdk, Node 22+)
  • mesmo servidor atende a extensao (InMemoryTransport), --stdio e POST /mcp
```

### O que vem nesta edicao (Core)

- **Leitura por caminho sem zipar na mao:** digite `@src/app.ts`, `@packages/server/src/daemon.ts:1-80` ou `C:\projetos\meu-app` no chat e aperte `Ctrl+Shift+L` (ou clique em **Ler caminhos**). Pastas com varios arquivos viram um unico `.md` filtrado pelo `.gitignore`, ignorando `node_modules` e binarios.
- **Side Panel IDE:**
  - **Arquivos:** arvore do workspace, filtro por nome, checkboxes para anexar, juntar `.md` ou jogar inline, e editor rapido que cria checkpoint automatico ao salvar.
  - **Busca:** grep textual ou regex com filtro glob e envio de trecho direto para o prompt.
  - **Exec:** fila espelhada dos `mcp-call` da aba, preview de diff colorido e runner manual para testar qualquer tool MCP.
  - **Tarefas:** checklist da sessao sincronizada com `manage_checklist` + tarefas persistentes por workspace (`todo` / `in_progress` / `done`).
  - **Skills:** indice local de `SKILL.md` com busca, visualizacao e envio direto para o Gemini.
  - **Term:** executor PowerShell com stream ao vivo via SSE, envio de stdin e kill da arvore de processos.
  - **Git:** branch, status, diff por arquivo e lista de checkpoints com **Desfazer** em 1 clique.
- **4 modos de execucao (estilo agente):**
  - **Request Review (`Review`):** leitura automatica no workspace; pausa pedindo confirmacao para escrever ou rodar comandos.
  - **Auto-Approve (`Auto`):** le e altera arquivos no workspace automaticamente (sempre com checkpoint antes de mexer); terminal continua pedindo revisao.
  - **Turbo:** automatiza leitura, escrita e comandos no workspace. Comandos de alto risco, arquivos sensiveis, caminhos externos e MCPs de terceiros continuam pausando.
  - **Mega-Turbo (`MEGA`):** modo sem freio (inclui comandos marcados como alto risco e servidores MCP externos conectados). Exige aceitar um pop-up de aviso de seguranca antes de ativar, deixando claro que arquivos importantes podem ser alterados ou excluidos e que todo uso e por conta e risco do usuario, sem responsabilizacao do autor.
- **Servidor MCP reaproveitavel:** alem da extensao, o mesmo servidor roda em modo `--stdio` ou Streamable HTTP (`POST /mcp`) para plugar em outros clientes compativeis com MCP.

### Como instalar e rodar

Requisitos: Node.js 22+ e npm.

1. Clone e compile o monorepo:

```powershell
git clone https://github.com/theSenf3i/Patchbay.git
cd Patchbay
npm install
npm run build
```

2. Suba o servidor local dando dois cliques no `start-bridge.cmd` (ou rodando direto no terminal):

```powershell
.\start-bridge.cmd
```

O terminal vai mostrar a porta (`47821`) e a chave de pareamento em `TOKEN PAREAMENTO`.

3. Carregue a extensao no navegador:
   - Abra `chrome://extensions` (ou `edge://extensions` / `brave://extensions`).
   - Ligue o **Modo do desenvolvedor**.
   - Clique em **Carregar sem compactacao** e selecione a pasta `packages\extension\dist`.
   - Abra `https://gemini.google.com`, clique no icone do **Gemini Local Bridge** para abrir o Side Panel, cole a chave mostrada no terminal e clique em **Conectar e parear**.

### Criando um Gem fixo no Gemini

Para o Gemini responder usando blocos `mcp-call` sem voce colar instrucoes toda vez:

1. No Side Panel, clique no icone de engrenagem (**Config**).
2. Clique em **Copiar prompt do Gem**.
3. Crie um Gem no `gemini.google.com` com esse texto nas instrucoes.

### Usando o servidor MCP em outros clientes (opcional)

Na aba **Config**, voce ja pega os JSONs prontos para copiar:

- **Via `stdio`:**

```json
{
  "mcpServers": {
    "gemini-local-bridge": {
      "command": "node",
      "args": [
        "--no-warnings",
        "C:\\caminho\\para\\Patchbay\\packages\\server\\dist\\mcp-stdio.js"
      ]
    }
  }
}
```

- **Via Streamable HTTP:** `POST http://127.0.0.1:47821/mcp` com header `Authorization: Bearer <CHAVE_DO_TERMINAL>`.

### Seguranca e manutencao do DOM

- **Sem API key e sem cookie:** a extensao nao pede `cookies`, `webRequest` nem `<all_urls>`, e nao usa RPC interno privado do Google.
- **Daemon travado em `127.0.0.1`:** toda chamada exige chave Bearer CSPRNG salva fora do projeto (`%APPDATA%\gemini-local-bridge\config.json`) e header `Origin` travado no ID pareado da sua extensao.
- **Sandbox real de caminhos:** resolucao canonica com `fs.realpath` (bloqueia `..\..` e escapes por junction/symlink), bloqueio rigido da propria pasta de configuracao da chave, e confirmacao explicita (`Autorizar uma vez`) para `.env`, chaves SSH e bancos do navegador.
- **Checkpoints e auditoria:** toda escrita/edicao salva snapshot antes no SQLite (`state.db`) e grava log JSONL (`audit.jsonl`) com segredos e chaves redigidos.
- **Diagnostico DOM:** se o Google mudar o HTML do `gemini.google.com`, todos os seletores ficam isolados em [gemini-adapter.ts](../packages/extension/src/content/gemini-adapter.ts) e voce testa na hora em **Config -> Rodar diagnostico**.

---

## Parte 2: Olha o que tem no Patchbay Pro (`/master-router`)

O Patchbay Lite ja resolve o trabalho bracal de ler arquivos, editar com diff e rodar terminal no `gemini.google.com`. So que, sem contexto de especialidade, o Gemini ainda responde no piloto automatico, mistura convencoes de arquitetura e trata um ajuste de duas linhas igual a uma refatoracao grande.

No **[Patchbay Pro](https://github.com/theSenf3i/Patchbay-pro)**, antes de o modelo escrever uma linha de codigo, o **`/master-router`** consulta o grafo local e acende exatamente o bloco de especialidades da sua tarefa (frontend, backend, seguranca, debug, Roblox, Godot, video e afins), sem voce precisar decorar nome de comando nem colar manuais na mao.

### Teste um gostinho do Pro direto no navegador (grafo 3D)

Da uma olhada no mapa real por baixo do capo (**950 skills** e **483 conexoes**). **[Clique aqui para abrir e mexer no grafo completo em 3D](https://thesenf3i.github.io/master-router/)**: gira a esfera, filtra por dominio ou digita uma tarefa no simulador para ver na hora quais skills acendem juntas.

<a href="https://thesenf3i.github.io/master-router/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/master-router-3d-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/master-router-3d-light.png">
    <img alt="Preview em 3D do grafo completo do /master-router (950 nos e 483 conexoes)" src="./assets/master-router-3d-light.png" width="100%">
  </picture>
</a>

### O que muda na pratica dentro do Gemini Web

1. **Resposta de especialista em vez de chute generico (`SKILL_GRAPH.json` + `CATALOGO_INDEX.json`):**
   - Cruza palavras-chave tecnicas em PT-BR e EN, puxa as skills do dominio que trabalham juntas (`composes_with`, `references`) e deixa regras ultrapassadas (`supersedes`) de fora.
   - Em vez de codigo generico, a IA recebe exatamente as convencoes de arquitetura, seguranca, estilo e verificacao que combinam com o seu pedido.
2. **Peso certo para o tamanho da tarefa (Tier 1, 2 e 3):**
   - Tarefa curta (`Tier 1`) vai direto ao ponto, sem burocracia desnecessaria.
   - Ajuste medio (`Tier 2`) puxa checklist de revisao e os padroes do dominio.
   - Projeto grande (`Tier 3`) obriga plano estruturado antes de sair editando e sugere os agentes especialistas do catalogo.
3. **Menos ruido na cabeca da IA (`[card]` e `[full-read]`):**
   - Regras curtas (`[card]`) entram num resumo direto de 1 ou 2 linhas.
   - Guias tecnicos pesados (`[full-read]`) entram apenas quando fazem diferenca (agrupados em `master-router-pack.md` ou lidos sob demanda via `read_skill`). Menos bagunca no prompt deixa o Gemini mais focado, assertivo e consistente.
4. **Tudo na mesma janela do navegador:**
   - Aba **Router** no Side Panel (filtros por categoria, `min-score` e `top`, selecao manual por skill ou agente, medidor de tamanho antes de enviar e historico por workspace).
   - Atalho `Ctrl+Shift+M` e interceptacao opcional quando voce digita `/master-router <tarefa>` e aperta `Enter`.

### Comparativo das duas edicoes

| Recurso | Patchbay Lite (este repo) | Patchbay Pro |
|---|---|---|
| Extensao MV3 + barra flutuante no `gemini.google.com` | Sim | Sim |
| Leitura de caminhos (`@arquivo`, pasta, `:linha`) | Sim | Sim |
| Side Panel IDE (`Arquivos`, `Busca`, `Exec`, `Tarefas`, `Skills`, `Term`, `Git`) | Sim | Sim |
| 4 modos (`Review`, `Auto-Approve`, `Turbo`, `Mega-Turbo`) | Sim | Sim |
| Servidor MCP padrao (`--stdio` e `POST /mcp`) + checkpoints + sandbox | Sim | Sim |
| Aba `Router`, `Ctrl+Shift+M`, `route_skills` e `bundle_master_router` | Nao | Sim |
| Roteamento por grafo (`SKILL_GRAPH.json`) e entrega `[card]`/`[full-read]` | Nao | Sim |

Curtiu o Lite e quer levar o Gemini Web com esse grafo inteiro ligado? As duas versoes sao abertas sob licenca [MIT](LICENSE) e gratuitas no GitHub, com o mesmo nucleo (consulte [SECURITY.md](SECURITY.md) para relatar vulnerabilidades):

**[Ir para o Patchbay Pro](https://github.com/theSenf3i/Patchbay-pro)** | **[Abrir o grafo 3D interativo](https://thesenf3i.github.io/master-router/)**
