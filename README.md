<div align="center">
  <img src="ext/icons/icon128.png" alt="Harper PT-BR Logo" width="84" />
  <h1>Harper PT-BR</h1>
  <p>
    Extensão para Chrome (Manifest V3) de correção ortográfica e revisão em tempo real para Português do Brasil, combinando motor local em <strong>Rust + WebAssembly</strong> com uma segunda camada opcional de <strong>IA contextual</strong>.
  </p>
</div>

---

## Recursos

### 1ª Camada — Motor WASM (instantâneo e offline)
* **Correção ao apertar espaço:** corrige erros de digitação e acentuação em tempo real, com proteção para nomes próprios, links, menções e conjugações verbais.
* **Sugestões com contexto limitado:** após o padrão explícito “ter que”, só são sugeridos candidatos marcados no dicionário como verbos no infinitivo. Candidatos sem metadados morfológicos confiáveis são omitidos; nos demais contextos, o ranking continua baseado em similaridade lexical, não em análise semântica geral.
* **Pontuação automática:** aplica maiúscula no início da mensagem, após quebras de linha e pontuação final (`.`, `!`, `?`), além de vírgulas em saudações, conectivos e conjunções adversativas.
* **Gírias de chat editáveis:** expande abreviações como `vc → você`, `tbm → também` e `fds → fim de semana`. Permite adicionar, remover ou restaurar gírias diretamente nas configurações.
* **Atalhos personalizados:** expanda textos frequentes digitando gatilhos seguidos de espaço (ex.: `/pix`).
* **Detecção de inglês:** pausa a correção automaticamente quando identifica frases em inglês.
* **Aprendizado local:** armazena frequência de uso, correções comuns e lista de palavras ignoradas no navegador.

### 2ª Camada — Revisão por IA (opcional)
* **Revisão contextual:** corrige concordância, crase, regência e fluidez preservando o sentido e o tom original da mensagem.
* **Múltiplos provedores (OpenAI-compatible):** suporte pronto para **Groq**, **Google Gemini**, **OpenAI**, **OpenRouter**, **Ollama (local)** ou qualquer endpoint compatível.
* **Listagem dinâmica de modelos:** busca diretamente na API (`/models`) os modelos disponíveis para a sua chave.
* **Dois modos de uso:** revisão sob demanda com **`Alt + I`** ou aplicação automática após **1,5s** de pausa na digitação.
* **Privacidade:** a API Key fica salva exclusivamente no `chrome.storage.local` do navegador e é removida automaticamente ao exportar backups `.json`.

### Interface e controle
* **Popup minimalista:** controle rápido para ativar/desativar no site atual, alternar entre *Todos os sites* e *Só escolhidos*, e gerenciar os recursos principais.
* **Painel de configurações completo:** abas dedicadas para *Geral & Motor* (com testador do WASM em tempo real), *Sites & Domínios*, *Atalhos & Gírias*, *IA (2ª Camada)*, *Cache & Ignoradas* e *Backup & Restauração*.

---

## Instalação (sem precisar compilar)

Os binários WebAssembly (`ext/pkg`) e os dados do dicionário (`ext/data`) já estão incluídos no repositório.

1. Clone o repositório:
   ```bash
   git clone https://github.com/williamdunbar1/harper.git
   cd harper
   ```
2. No Chrome, acesse `chrome://extensions/` e ative o **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação** e selecione a pasta `ext/` do repositório.

---

## Desenvolvimento e testes

* **Testes do motor Rust (ortografia, linters, tokenizador e dicionário FST):**
  ```bash
  cargo test --all-targets
  ```
* **Testes da extensão JavaScript (background, content script, opções e popup):**
  ```bash
  node --test tests/ext.test.mjs
  ```
* **Recompilar o motor WebAssembly (após editar arquivos em `src/`):**
  ```bash
  wasm-pack build --target web --out-dir ext/pkg --no-typescript
  ```
* **Gerar novamente o dicionário FST (opcional):**
  O arquivo `ext/data/pt_br.fst` é o único FST do repositório (usado pela extensão e pelos testes Rust). Caso queira reconstruí-lo do zero, baixe localmente as fontes lexicais oficiais (não versionadas como submódulos para manter o clone limpo):
  - **MorphoBr:** https://github.com/LR-POR/MorphoBr
  - **LanguageTool `portuguese-pos-dict`:** https://github.com/languagetool-org/portuguese-pos-dict

  Em seguida, execute:
  ```bash
  cargo run --release --bin build_dict -- ext/data/pt_br.fst <arquivo1> [arquivo2 ...]
  ```

---

## Licença

Distribuído sob a licença [MIT](LICENSE).
