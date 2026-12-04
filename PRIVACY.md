# Política de Privacidade — Harper PT-BR

**Última atualização:** 04 de dezembro de 2026

O **Harper PT-BR** é uma extensão de código aberto para Google Chrome voltada à correção ortográfica, pontuação e revisão textual em Português do Brasil. Esta política descreve como a extensão trata informações durante o uso.

---

## 1. Visão geral

- O desenvolvedor **não mantém servidor próprio**, **não coleta telemetria**, **não exibe anúncios** e **não realiza rastreamento** de navegação ou de texto digitado.
- Todo o processamento principal de ortografia, pontuação e análise gramatical ocorre **100% localmente** no navegador do usuário.

---

## 2. Processamento local (1ª Camada — Rust + WebAssembly)

- A 1ª camada utiliza um motor em Rust compilado para WebAssembly (`ext/pkg/harper_ptbr_bg.wasm`) e um dicionário léxico empacotado localmente (`ext/data/pt_br.fst`).
- Nenhuma palavra ou texto analisado pela 1ª camada é enviado pela rede.
- A análise ocorre apenas quando o usuário interage com campos editáveis compatíveis:
  - `<textarea>`
  - `<input>` do tipo `text` ou `search` (ou sem atributo `type`, que assume `text`)
  - Elementos com `contenteditable` ativo
- Campos sensíveis ou não editáveis — incluindo `password`, `email`, `number`, `readonly` e `disabled` — são ignorados pela extensão.

---

## 3. Armazenamento local (`chrome.storage.local`)

A extensão armazena dados exclusivamente no armazenamento local do navegador (`chrome.storage.local`), sob três chaves:

- **`harperSettings`**: preferências de funcionamento (modo por sites, lista de sites ativos/pausados, atalhos personalizados, gírias e configurações da 2ª camada opcional de IA, incluindo a `apiKey` quando informada pelo usuário).
- **`ignoredWords`**: lista de palavras marcadas pelo usuário para não serem sinalizadas.
- **`harperUserCache`**: estatísticas locais de frequência de palavras e correções aplicadas, usadas apenas para melhorar a ordenação de sugestões no próprio dispositivo.

### Backup e exclusão
- Ao exportar um backup em `.json` na tela de configurações, a extensão **remove automaticamente** a chave `harperSettings.ai.apiKey` antes de gerar o arquivo.
- O usuário pode apagar o cache local e restaurar as configurações padrão a qualquer momento pela página de configurações da extensão, ou remover todos os dados locais desinstalando a extensão.

---

## 4. Revisão contextual por IA (2ª Camada opcional)

- A revisão por IA é **desativada por padrão** (`ai.enabled = false`).
- Ela só envia texto pela rede quando o usuário ativa o recurso nas configurações, informa um provedor/endpoint e aciona a revisão manualmente (atalho `Alt + I`) ou habilita explicitamente o modo automático após pausa na digitação (`autoAfterPause`).
- Quando acionada:
  - O envio é limitado a **4.000 caracteres** por requisição.
  - A requisição parte **diretamente do navegador** para o provedor configurado pelo usuário:
    - **Groq** (`https://api.groq.com/*`)
    - **Google Gemini** (`https://generativelanguage.googleapis.com/*`)
    - **OpenAI** (`https://api.openai.com/*`)
    - **OpenRouter** (`https://openrouter.ai/*`)
    - **Ollama local** (`http://localhost/*` ou `http://127.0.0.1/*`)
    - **Endpoint HTTPS personalizado**, mediante autorização explícita do usuário sob demanda (`optional_host_permissions`).
- O texto enviado a provedores externos fica sujeito às políticas de privacidade e termos do respectivo serviço escolhido pelo usuário.

---

## 5. Permissões utilizadas (`manifest.json`)

- **`storage`**: salvar localmente preferências, atalhos, gírias, palavras ignoradas, cache de sugestões e configurações da IA no `chrome.storage.local`.
- **`activeTab`**: identificar o domínio da aba ativa ao abrir o popup ou usar o atalho `Alt + Shift + P` para ativar/pausar a extensão no site atual.
- **`host_permissions` e `optional_host_permissions`**: permitir que o usuário conecte diretamente a extensão à API de IA escolhida (presets oficiais, servidor local `localhost`/`127.0.0.1`, ou endpoint HTTPS personalizado autorizado sob demanda).
- **`content_scripts` (`<all_urls>`)**: oferecer correção ortográfica, expansão de atalhos/gírias e revisão em campos de texto editáveis nos sites em que o usuário mantiver a extensão ativa.

---

## 6. Código remoto

A extensão **não baixa nem executa código remoto**. Todos os scripts JavaScript, o módulo WebAssembly (`harper_ptbr_bg.wasm`) e o dicionário (`pt_br.fst`) estão empacotados integralmente na extensão.

---

## 7. Compartilhamento e venda de dados

O desenvolvedor não coleta, acessa, vende, aluga ou compartilha dados dos usuários com terceiros.

---

## 8. Alterações e contato

Atualizações desta política serão publicadas neste mesmo documento no repositório oficial do projeto. Dúvidas ou solicitações podem ser abertas em:

- **Repositório:** [https://github.com/williamdunbar1/harper](https://github.com/williamdunbar1/harper)
- **Issues:** [https://github.com/williamdunbar1/harper/issues](https://github.com/williamdunbar1/harper/issues)
