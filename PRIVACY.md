# Política de Privacidade — Harper PT-BR

**Última atualização:** 16 de dezembro de 2026

O **Harper PT-BR** é uma extensão de código aberto para Google Chrome voltada à correção ortográfica, pontuação e revisão textual em Português do Brasil. Esta política descreve como a extensão trata informações durante o uso.

---

## 1. Visão geral

A correção ortográfica, a análise gramatical e a previsão funcionam no navegador. A segunda camada de revisão pode enviar conteúdo a um serviço externo conforme o modo escolhido na seção 4.

---

## 2. Processamento local (1ª Camada — Rust + WebAssembly)

- A 1ª camada utiliza um motor em Rust compilado para WebAssembly (`ext/pkg/harper_ptbr_bg.wasm`) e um dicionário léxico empacotado localmente (`ext/data/pt_br.fst.gz`).
- O autocompletar usa o dicionário, as [frequências locais](ext/data/CREDITOS.md), o contexto e o cache pessoal. Ele funciona offline. A revisão por IA tem controles separados.
- Nenhuma palavra ou texto analisado pela 1ª camada é enviado pela rede.
- A análise ocorre apenas quando o usuário interage com campos editáveis compatíveis:
  - `<textarea>`
  - `<input>` do tipo `text` ou `search` (ou sem atributo `type`, que assume `text`)
  - Elementos com `contenteditable` ativo
- Campos sensíveis ou não editáveis — incluindo `password`, `email`, `number`, `readonly` e `disabled` — são ignorados pela extensão.

---

## 3. Armazenamento local (`chrome.storage.local`)

Estes dados ficam no perfil local do Chrome até serem alterados ou removidos, inclusive pela desinstalação da extensão.

- **`harperSettings`**: preferências de funcionamento (modo por sites, lista de sites ativos/pausados, atalhos personalizados, gírias e configurações da 2ª camada opcional de IA, incluindo a `apiKey` quando informada pelo usuário).
- **`ignoredWords`**: lista de palavras marcadas pelo usuário para não serem sinalizadas.
- **`harperUserCache`**: estatísticas locais de frequência de palavras, pares consecutivos e correções aplicadas, usadas apenas para melhorar a ordenação de sugestões no próprio dispositivo. Com a previsão ativa, o Harper conta palavras concluídas do dicionário local e até 2.500 pares, sem salvar frases, sites ou horários nesse cache. A limpeza do cache também apaga os pares.

- **harperAnonymousClientId** guarda um identificador aleatório persistente gerado no primeiro uso ou teste da IA padrão configurada. Ele permite relacionar tentativas da mesma instalação. Limpar o cache de palavras ou restaurar as preferências não o apaga.

### Backup e exclusão
- Ao exportar um backup em `.json` na tela de configurações, a extensão **remove automaticamente** a chave `harperSettings.ai.apiKey` antes de gerar o arquivo.
- O usuário pode apagar o cache local e restaurar as configurações padrão a qualquer momento pela página de configurações da extensão, ou remover todos os dados locais desinstalando a extensão.

---

## 4. Revisão contextual por IA (2ª Camada opcional)

Instalações novas vêm com a IA habilitada em modo padrão. Nesta versão a URL do Worker vem vazia e precisa ser configurada. Para impedir revisões, desligue a camada de IA no popup ou nas configurações. Também é possível pausar o Harper por site. Importar um backup pode mudar essas preferências e os destinos. Confira o arquivo antes de restaurá-lo.

**Quando há envio.** Nos dois modos, com IA configurada e habilitada, o padrão Auto envia somente o trecho selecionado (frase/parágrafo) e o contexto curto ao provedor após 1,5 s sem digitar. O atraso foi mantido para preservar a pausa existente antes do envio; não há evidência de produção para justificar outro valor. Alt + I também envia sob demanda. Escolha Só Alt+I para impedir envios por pausa ou Desligada para impedir os dois disparos. Repetições idênticas podem usar cache SHA-256 em memória limitada no service worker; o cache não persiste entre reinicializações e confere o contexto antes de reutilizar resultado. Uma correção local de ortografia cancela a solicitação automática pendente daquele ciclo de edição. O Worker/extensão rejeitam saída vazia ou excessiva e verificam a preservação de números, URLs, trechos entre aspas e nomes próprios detectáveis; esses filtros de segurança também são heurísticos. A revisão não é aplicada automaticamente. Apenas Aplicar altera o texto. Dispensar e Escape fecham a proposta. Os filtros automáticos para campos protegidos e sinais de dados sensíveis são heurísticos. Pause o Harper em sites com conteúdo confidencial.

**Atualização.** O antigo modo padrão que impunha a pausa desligada passa a usar Auto quando o formato legado é identificável. Preferências manuais explícitas e IA desligada são mantidas.

**Modo padrão.** O navegador envia o trecho e até 500 caracteres de contexto de cada lado ao endereço configurado, com o identificador da instalação. O navegador limita o conjunto a 4.000 caracteres e o Worker aceita até 2.500. O Worker na Cloudflare recebe também o IP e encaminha o trecho e contexto com instruções de revisão à Groq por padrão. O operador pode configurar outro provedor. O código não inclui o IP, o identificador ou a chave pessoal na mensagem ao modelo.

**Cota e telemetria.** O Worker armazena IP e identificador em contadores separados, com dia UTC e quantidade de solicitações, e mantém um total diário. Na configuração do repositório são 40 por IP, 40 por instalação e 500 no total; são limites Harper, não a cota exata da Groq. A primeira reserva válida de um novo dia remove os registros anteriores da tabela ativa. Sem novas reservas eles podem permanecer por mais tempo. O contador não armazena o texto. Uma solicitação autorizada conta mesmo se o provedor falhar; uma tentativa de fallback permanece dentro da mesma reserva Harper, mas pode gerar uso adicional no provedor. O Worker registra em seus logs modelo, modo automático/manual, resultado, status e quantidade de tokens de entrada/saída retornados pelo provedor, sem texto, chave, IP ou identificador. Os headers numéricos de rate limit expostos são allowlisted e não incluem corpo do provedor; o header de requisições da Groq representa RPD e o de tokens TPM, com limites exatos específicos à organização/modelo. Retenção e disponibilidade dos logs são determinadas pela conta Cloudflare; o checkout não confirma métricas de produção nem calcula custo por revisão. Sem acesso à cota Harper, o serviço recusa a revisão.

**Provedor próprio.** A revisão envia o trecho e o contexto diretamente ao endpoint escolhido, até 4.000 caracteres no conjunto. A preferência é lembrada ao voltar a ele. O endpoint pode ser local (Ollama), Groq, Gemini, OpenAI, OpenRouter ou outro compatível. A chave pessoal, se fornecida, autentica chamadas ao endpoint, inclusive para listar modelos. O destinatário pode observar o IP de origem.

**Teste de conexão.** O botão envia uma frase fixa de exemplo ao destino selecionado mesmo com a camada desligada. No modo padrão ele também usa o identificador e consome cota. Desativar a IA não recolhe dados já enviados.

---

## 5. Permissões utilizadas (`manifest.json`)

- **`storage`**: salvar localmente preferências, atalhos, gírias, palavras ignoradas, cache de sugestões e configurações da IA no `chrome.storage.local`.
- **`activeTab`**: identificar o domínio da aba ativa ao abrir o popup ou usar o atalho `Alt + Shift + P` para ativar/pausar a extensão no site atual.
- **`host_permissions` e `optional_host_permissions`**: conectar a extensão ao Worker configurado ou à API de IA escolhida (presets oficiais, servidor local `localhost`/`127.0.0.1`, ou endpoint HTTPS personalizado autorizado sob demanda).
- **`content_scripts` (`<all_urls>`)**: oferecer correção ortográfica, expansão de atalhos/gírias e revisão em campos de texto editáveis nos sites em que o usuário mantiver a extensão ativa.

---

## 6. Código remoto

A extensão **não baixa nem executa código remoto**. Todos os scripts JavaScript, o módulo WebAssembly (`harper_ptbr_bg.wasm`) e o dicionário (`pt_br.fst.gz`) estão empacotados integralmente na extensão.

---

## 7. Compartilhamento e venda de dados

Os destinatários da seção 4 processam os dados para revisão e controle de uso. O código não define os prazos de retenção de logs, backups ou conteúdo nos serviços externos. Consulte o operador do Worker, a Cloudflare e o provedor escolhido antes de enviar informações sensíveis.

---

## 8. Alterações e contato

Atualizações desta política serão publicadas neste mesmo documento no repositório oficial do projeto. Dúvidas ou solicitações podem ser abertas em:

- **Repositório:** [https://github.com/williamdunbar1/harper](https://github.com/williamdunbar1/harper)
- **Issues:** [https://github.com/williamdunbar1/harper/issues](https://github.com/williamdunbar1/harper/issues)
