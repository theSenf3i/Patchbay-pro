# Patchbay Pro

Edicao completa do [Patchbay](https://github.com/theSenf3i/Patchbay) com integracao nativa ao `/master-router` direto no `gemini.google.com`. Mesma base sem API key e sem mexer em cookies: voce continua na sua aba ja logada do Chrome, Edge ou Brave, lendo arquivos locais, rodando chamadas MCP com diff antes de salvar e usando o `/master-router` para deixar a IA muito mais afiada.

> **Aviso importante antes de clonar:** este repositorio **nao inclui** a skill `/master-router` nem o catalogo dentro dele. O codigo daqui traz toda a ponte e a aba **Router** prontas; voce baixa os arquivos do `/master-router` separado pelo tutorial logo abaixo e o Patchbay Pro le direto da pasta no seu PC.

## O que o Patchbay Pro tem alem da versao normal

Sem guia, o modelo tende a responder no piloto automatico com codigo generico. Se voce despejar dezenas de `SKILL.md` inteiros no prompt, ele tambem se atrapalha com regra demais competindo ao mesmo tempo. Com o `/master-router` conectado, a resposta sobe de patamar:

- **Roteamento deterministico por grafo (`SKILL_GRAPH.json` + `CATALOGO_INDEX.json`):** cruza termos em PT-BR e EN, puxa o cluster completo de skills do dominio (`composes_with`, `references`) e descarta versoes antigas (`supersedes`).
- **Calibragem por Tier (1, 2 e 3):** tarefa simples vai direto ao ponto; tarefa media puxa revisao; tarefa complexa exige plano antes de sair alterando arquivo e sugere agentes especialistas.
- **Entrega limpa em 2 niveis (`[card]` e `[full-read]`):** regras curtas entram inline em 1 ou 2 linhas (`[card]`) e guias tecnicos mais densos (`[full-read]`) entram agrupados em `master-router-pack.md` ou sob demanda via `read_skill`. A IA fica focada no que importa e erra bem menos.
- **Tudo integrado no Side Panel e no chat:**
  - Aba **Router** (filtros por categoria, `min-score` e `top`, selecao manual, pre-visualizacao de tamanho e historico por workspace).
  - Atalho `Ctrl+Shift+M` na caixa do Gemini Web e captura opcional de `/master-router <tarefa>` ao apertar `Enter`.
  - Tools MCP `route_skills` e `bundle_master_router` disponiveis tanto na extensao quanto via `--stdio` e `POST /mcp`.

### Preview do grafo em 3D

**[Veja e mexa no grafo completo em 3D aqui](https://thesenf3i.github.io/master-router/)** (hospedado diretamente no repositorio oficial do `/master-router`).

<a href="https://thesenf3i.github.io/master-router/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/master-router-3d-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/master-router-3d-light.png">
    <img alt="Preview em 3D do grafo completo do /master-router (950 nos e 483 conexoes)" src="./assets/master-router-3d-light.png" width="100%">
  </picture>
</a>

### Base compartilhada com o Patchbay normal

- **Leitura por caminho:** `Ctrl+Shift+L` (ou **Ler caminhos**) resolve `@arquivo`, faixas `:10-40` e pastas inteiras em `.md` respeitando `.gitignore`.
- **Side Panel IDE:** `Arquivos`, `Router`, `Busca` (grep regex), `Exec` (fila de `mcp-call` com preview de diff), `Tarefas`, `Skills`, `Term` (PowerShell ao vivo via SSE) e `Git` (status, diff e rollback de checkpoints).
- **4 modos de execucao:** `Request Review`, `Auto-Approve`, `Turbo` e `Mega-Turbo` (execucao autonoma maxima que exige aceite explicito no pop-up de aviso de risco de alteracao/exclusao de arquivos).

## Como instalar e rodar

Requisitos: Node.js 22+, npm e Python 3 com `py` no PATH (necessario para rodar o `route_lookup.py` do `/master-router`).

1. Clone e compile o projeto:

```powershell
git clone https://github.com/theSenf3i/Patchbay-pro.git
cd Patchbay-pro
npm install
npm run build
```

2. Suba o daemon local com dois cliques no `start-bridge.cmd` (ou pelo terminal):

```powershell
.\start-bridge.cmd
```

O terminal mostra a porta (`47821`) e a chave de pareamento em `TOKEN PAREAMENTO`.

3. Carregue a extensao no navegador:
   - Abra `chrome://extensions` (ou `edge://extensions` / `brave://extensions`).
   - Ligue o **Modo do desenvolvedor**.
   - Clique em **Carregar sem compactacao** e escolha a pasta `packages\extension\dist`.
   - Abra `https://gemini.google.com`, clique no icone da extensao para abrir o Side Panel, cole a chave mostrada no terminal e clique em **Conectar e parear**.

## Tutorial: como baixar e ligar o `/master-router`

Como os arquivos do `/master-router` ficam fora deste repo, siga estes passos para o Patchbay Pro enxergar tudo:

1. Baixe os arquivos no repositorio do `/master-router`: [https://github.com/theSenf3i/master-router](https://github.com/theSenf3i/master-router) (via `git clone` ou **Code -> Download ZIP**).
2. Coloque o conteudo na pasta padrao que o Patchbay Pro ja procura automaticamente: `%USERPROFILE%\Documents\.AI_skills_guide`. Pelo PowerShell, fica assim:

```powershell
git clone https://github.com/theSenf3i/master-router.git "$env:USERPROFILE\Documents\.AI_skills_guide"
```

A estrutura esperada dentro dessa pasta e:

```text
%USERPROFILE%\Documents\.AI_skills_guide\
  catalogo\
    CATALOGO_INDEX.json
    SKILL_GRAPH.json
  master-router\
    scripts\
      route_lookup.py
    references\   (opcional)
```

3. **Se quiser salvar em outra pasta:** abra a engrenagem (**Config**) no Side Panel, preencha **Script route_lookup.py** com o caminho do `route_lookup.py` dentro da pasta onde voce extraiu e clique em **Salvar caminhos**. Seguindo a estrutura acima, o Patchbay Pro detecta a pasta `catalogo\` automaticamente.
4. Abra a aba **Router** no Side Panel e confira se Python, `route_lookup.py`, indice e grafo aparecem prontos. Se suas skills (`SKILL.md`) estiverem em outra pasta do computador, adicione o caminho em **Raizes de skills** na aba **Config**.

### Como atualizar quando sair novidade

- **Atualizar o `/master-router`:** por enquanto a atualizacao e manual. Sempre que sair versao nova no repositorio do `/master-router`, volte la, baixe a versao nova (ou rode `git pull` dentro de `%USERPROFILE%\Documents\.AI_skills_guide`) e **coloque os arquivos novos no mesmo lugar**, substituindo os antigos. Nao precisa recompilar o Patchbay Pro.
- **Atualizar o Patchbay Pro:** entre na pasta `Patchbay-pro`, rode `git pull`, `npm install` e `npm run build`, reinicie o `start-bridge.cmd` e clique em recarregar a extensao em `chrome://extensions`.

## Criando o Gem fixo (modo agente + /master-router)

Para o Gemini responder usando blocos `mcp-call` sem voce repetir instrucoes toda vez:

1. No Side Panel, clique no icone de engrenagem (**Config**).
2. Marque `Incluir /master-router` e clique em **Copiar prompt do Gem**.
3. Crie um Gem no `gemini.google.com` com esse texto nas instrucoes.

## Usando o servidor MCP em outros clientes (opcional)

Na aba **Config**, os snippets ja aparecem com o caminho da sua instalacao:

- **Via `stdio`:**

```json
{
  "mcpServers": {
    "gemini-local-bridge": {
      "command": "node",
      "args": [
        "--no-warnings",
        "C:\\caminho\\para\\Patchbay-pro\\packages\\server\\dist\\mcp-stdio.js"
      ]
    }
  }
}
```

- **Via Streamable HTTP:** `POST http://127.0.0.1:47821/mcp` com `Authorization: Bearer <CHAVE_DO_TERMINAL>`.

## Mantendo a versao normal sincronizada (`Patchbay`)

Esta pasta e a base para gerar o codigo da versao normal sem `/master-router`. Sempre que alterar algo no nucleo aqui e quiser espelhar para a pasta limpa do Core, rode:

```powershell
npm run sync:core
```

O script copia para `..\Patchbay`, remove fisicamente os arquivos e blocos marcados do `/master-router` e aplica o README da edicao normal (`docs/README.public.md`).

## Seguranca e DOM do Gemini

- Sem API key, sem `cookies`, sem `webRequest`, sem `<all_urls>` e sem RPC privado do Google.
- O daemon escuta so em `127.0.0.1`, valida `Host` e `Origin`, exige chave Bearer CSPRNG salva fora do projeto (`%APPDATA%\gemini-local-bridge\config.json` com modo restritivo) e trava o pareamento no ID da sua extensao.
- Resolucao canonica com `fs.realpath`, validacao por arquivo em `grep_search`/`find_files`, bloqueio rigido da pasta interna da chave, allowlist no modo `Turbo`, flags seguras no `git`, confirmacao explicita (`Autorizar uma vez`) para `.env`/chaves SSH e checkpoint automatico no SQLite antes de alterar o disco.
- Consulte [SECURITY.md](SECURITY.md) para reportar vulnerabilidades.
- Se o Google mudar o HTML do `gemini.google.com`, abra **Config -> Diagnostico DOM -> Rodar diagnostico** para checar o [gemini-adapter.ts](packages/extension/src/content/gemini-adapter.ts).

## Licenca

Distribuido sob a licenca [MIT](LICENSE).
