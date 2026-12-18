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
* **Autocompletar local** mostra uma palavra em cinza a partir de duas letras e prioriza o vocabulário pessoal, o contexto e a frequência publicada. A busca ignora acentos; em palavras digitadas com quatro ou cinco letras, também corrige erros próximos, e a partir de seis letras aceita até duas edições para candidatos frequentes. Tab ou seta direita aceitam prefixos sem inserir espaço e substituem tokens aproximados por inteiro; Escape dispensa e reduz a prioridade após repetição. Todo o processamento e feedback permanecem locais.
* **Sugestões com contexto limitado:** após o padrão explícito “ter que”, só são sugeridos candidatos marcados no dicionário como verbos no infinitivo. Candidatos sem metadados morfológicos confiáveis são omitidos; nos demais contextos, o ranking continua baseado em similaridade lexical, não em análise semântica geral.
* **Pontuação automática:** aplica maiúscula no início da mensagem, após quebras de linha e pontuação final (`.`, `!`, `?`), além de vírgulas em saudações, conectivos e conjunções adversativas.
* **Gírias de chat editáveis:** expande abreviações como `vc → você`, `tbm → também` e `fds → fim de semana`. Permite adicionar, remover ou restaurar gírias diretamente nas configurações.
* **Atalhos personalizados:** expanda textos frequentes digitando gatilhos seguidos de espaço (ex.: `/pix`).
* **Detecção de inglês:** pausa a correção automaticamente quando identifica frases em inglês.
* **Aprendizado local:** armazena frequência de uso, correções comuns e lista de palavras ignoradas no navegador.

### 2ª Camada — Revisão por IA (opcional)
* **Revisão contextual:** corrige concordância, crase, regência e fluidez preservando o sentido e o tom original da mensagem.
* **IA padrão** habilitada em instalações novas. A revisão envia texto do campo ao Worker Cloudflare, que consulta a Groq. A URL vem vazia. Veja a [configuração do Worker](worker/README.md). Testar conexão usa uma frase de exemplo e também consome cota.
* **Provedor próprio** com envio direto à Groq, Gemini, OpenAI, OpenRouter, Ollama local ou endpoint compatível. A chave pessoal fica no perfil local e é omitida do backup.
* **Auto · 1,5 s** é o padrão nos dois modos. Com a IA configurada, a pausa após editar um trecho elegível envia texto e contexto ao provedor. Alt + I também funciona. No popup, escolha **Só Alt+I** para restringir o envio ao atalho ou **Desligada**. A revisão só muda o texto quando você escolhe **Aplicar**. Dispensar ou Escape fecha a proposta. Ctrl + Z desfaz a edição no navegador.
* Consulte a [política de privacidade](PRIVACY.md) para dados enviados, limites e retenção.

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
  node --test tests/*.test.mjs
  ```
* **Recompilar o motor WebAssembly (após editar arquivos em `src/`):**
  ```bash
  wasm-pack build --target web --out-dir ext/pkg --no-typescript
  ```
* **Gerar novamente o dicionário FST comprimido (opcional):**
  O arquivo `ext/data/pt_br.fst.gz` é o FST léxico do repositório (usado pela extensão via `DecompressionStream('gzip')` nativo e pelos testes Rust). Ele é construído de forma reproduzível a partir de duas bases lexicais abertas (não versionadas como submódulos para manter o clone limpo):
  - **LibreOffice Vero (`pt_BR.dic` + `pt_BR.aff`):** https://github.com/LibreOffice/dictionaries/tree/master/pt_BR (licença LGPLv3 / MPL-2.0 — vocabulário PT-BR atualizado conforme o Acordo Ortográfico de 2009, expandido nativamente pelo `build_dict`)
  - **MorphoBr (`nouns/`, `adjectives/`, `adverbs/`, `verbs/`):** https://github.com/LR-POR/MorphoBr (licença Apache-2.0 — enriquecimento de metadados morfológicos de gênero, número e classe gramatical)

  Em seguida, execute:
  ```bash
  cargo run --release --bin build_dict -- ext/data/pt_br.fst.gz pt_BR.dic morphobr/nouns morphobr/adjectives morphobr/adverbs morphobr/verbs
  ```

---

## Licença

Distribuído sob a licença [MIT](LICENSE).

### Frequências para o autocompletar

O arquivo empacotado em ext/data/pt_br.freq.gz é independente do cache pessoal. Veja os [créditos e adaptações da lista palavras-ptbr de Gerson Locci e da Leipzig Corpora Collection, CC BY 4.0](ext/data/CREDITOS.md). Se o FST for reconstruído, gere novamente as frequências a partir da raiz, antes de recarregar a extensão.

    curl -fL https://raw.githubusercontent.com/gelocci/palavras-ptbr/2e47282acf77fce64da939a401e51698a32f4a22/saida/ptbr.tsv -o ptbr.tsv
    cargo run --release --bin build_frequency -- ptbr.tsv

SHA-256 do TSV original — fb48a626b2c275dbad24b3e63cbc7a521ba47fe04780c7f04242abbadc1130c1. A lista ordenada é indexada uma vez por inicialização do motor. A consulta usa busca binária e uma árvore de máximos por intervalo. Só os arquivos empacotados são necessários durante o uso.
