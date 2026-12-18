# Worker de IA padrão do Harper

O navegador envia somente o trecho selecionado e o contexto curto para `POST /v1/review` (até 2.500 caracteres somados). O Worker consulta um serviço OpenAI-compatible, com saída limitada a `min(300, max(32, ceil(caracteres do trecho × 0,75)))` tokens. A configuração do repositório usa Groq, `openai/gpt-oss-120b`, temperatura 0,1 e `reasoning_effort=low`; `llama-3.1-8b-instant` é apenas a alternativa configurada quando o modelo principal Groq retorna 429. Configuração de repositório não confirma a implantação. `GET /health` indica apenas que o processo responde.

## Teste local sem credenciais

Na raiz, com Node 24 ou mais recente, rode `node --test tests/*.test.mjs`. O corpus PT-BR compartilhado está em `tests/fixtures/ptbr_quality_cases.json`; o harness offline está em `tests/ptbr_quality_harness.mjs` e os testes não chamam nenhum provedor. Os critérios objetivos de aprovação são pelo menos 90% de correspondência exata geral, 85% em cada categoria, 100% de preservação de conteúdo protegido e 100% nas categorias de preservação/sentido. A avaliação não faz chamadas de modelo por padrão. Para testar a extensão, execute `node tests/local_worker_server.mjs` e use `http://127.0.0.1:8787` em um perfil temporário. O mock intercepta o provedor e executa o SQL em memória. A rota local /posts expõe corpos de teste enquanto o processo roda. Use só dados fictícios e encerre o processo ao terminar.

### Comparação ao vivo 8B vs. 120B (opt-in do operador)

Esta comparação é separada dos testes offline e nunca é executada por `node --test`. O script usa somente `process.env.GROQ_API_KEY`; não aceita chave em argumento nem lê arquivos de credenciais. O corpus contém 74 casos e executa, em ordem, uma chamada por caso para `llama-3.1-8b-instant` e depois uma para `openai/gpt-oss-120b`: máximo planejado de **74 requisições por modelo / 148 no total**. Não há retry, fallback, replay ou cache. Falhas também contam como tentativas e aparecem no relatório. Tokens variam conforme resposta/modelo e só são contabilizados pelos campos `usage` retornados, nunca estimados.

Na raiz deste worktree (`C:\Users\William\orca\workspaces\harper\harper-ai-phase1-inspect`), depois de configurar `GROQ_API_KEY` no ambiente do processo de forma segura, rode no PowerShell:

```powershell
Set-Location 'C:\Users\William\orca\workspaces\harper\harper-ai-phase1-inspect'
node .\tests\run_ptbr_quality_eval.mjs --live
```

O relatório JSON vai para `artifacts\ptbr-quality-evaluation.json` (ignorado pelo Git). Pode-se escolher outro destino local com `--output .\caminho\relatorio.json`. O relatório contém entradas/saídas avaliadas e uso de tokens; revise e proteja esse arquivo localmente. Chave, header Authorization, headers arbitrários e texto de erro do provedor não são registrados. O script requer o opt-in `--live` e encerra antes da primeira chamada se `GROQ_API_KEY` não estiver definida.

## Configuração para o operador

1. Em worker/, revise wrangler.toml. Mantenha o binding QUOTA e a migração v1 da classe DailyQuota baseada em SQLite. A implantação requer suporte a Durable Objects. Não há fallback para KV, cache ou memória.
2. Ajuste AI_BASE_URL, AI_MODEL, AI_FALLBACK_MODELS, DAILY_LIMIT e GLOBAL_DAILY_LIMIT. O fallback só é tentado no endpoint oficial da Groq e somente após HTTP 429 do modelo anterior; cada modelo configurado é tentado no máximo uma vez. Use inteiros positivos para as cotas. Restrinja ALLOWED_ORIGINS às origens das extensões, separadas por vírgulas. A lista vazia permite origens chrome-extension. Requisições sem Origin são aceitas. CORS não autentica clientes.
3. Para uma implantação autorizada, use Wrangler autenticado na conta correta, configure o segredo com `npx wrangler secret put AI_API_KEY` e publique com `npx wrangler deploy`. O segredo remoto não configura desenvolvimento local. Para wrangler dev, use worker/.dev.vars ignorado pelo Git com AI_API_KEY de teste e aponte AI_BASE_URL para um simulador local. Nunca inclua chaves no pacote.
4. Em Configurações → IA padrão, informe a URL HTTPS de confiança do Worker, sem /v1/review, e clique em Testar conexão. Para distribuir com destino pré-configurado, defina DEFAULT_AI_WORKER_URL em ext/defaults.js antes de empacotar. Verifique permissões e CORS em domínio próprio.

## Cota e custos

Um único objeto chamado daily reserva uma solicitação por IP (`CF-Connecting-IP`), por instalação (`X-Harper-Client-Id`) e no total. Os limites locais configurados são 40 por IP, 40 por instalação e 500 no total por dia UTC; eles limitam o serviço Harper e **não representam nem medem a cota da Groq**. A primeira reserva no novo dia limpa a tabela anterior. Identificadores podem mudar e IPs podem ser compartilhados. Testes e falhas do provedor consomem uma reserva; uma solicitação que usa fallback ainda consome apenas uma reserva Harper, mas cada tentativa Groq pode gerar uso faturável. Pedidos inválidos e recusados pela cota não incrementam contadores. Sem IP, binding ou armazenamento funcional, o Worker retorna 503.

Cada tentativa integrada escreve nos logs do Worker apenas modelo, modo (`automatic`/`manual`), resultado, status HTTP, tokens de entrada/saída presentes em `usage` e uma lista restrita de headers de rate limit da Groq; texto, chave, IP e identificador não são registrados. `x-ratelimit-limit-requests` informa RPD e `x-ratelimit-limit-tokens` informa TPM; os limites exatos dependem da organização/modelo e devem ser vistos na página Limits autenticada. O Worker devolve somente valores numéricos allowlisted e `Retry-After` validado para diagnóstico. A extensão mostra uma mensagem genérica para 429 do provedor e não recebe corpos do provedor. A disponibilidade e retenção dos logs dependem da configuração Cloudflare; a configuração do checkout não fornece histórico de produção. Tokens por tentativa ajudam a medir uso, mas custo por revisão depende de preço e tarifação atuais por modelo e ainda não é calculado.

Neste checkout não havia variável de ambiente Groq nem arquivo local de credenciais de teste; a qualidade ao vivo de `llama-3.1-8b-instant` não foi medida, o modelo primário não foi trocado e métricas de produção permanecem pendentes. O 8B fica apenas como fallback após 429 do modelo principal, não como default avaliado. Mantenha o atraso automático de 1,5 s: preserva a pausa já existente antes do envio e evita alterar o ritmo sem evidência medida. Configure alertas e limites operacionais antes de distribuir.
