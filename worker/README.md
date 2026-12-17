# Worker de IA padrão do Harper

O navegador envia o trecho e o contexto para `POST /v1/review` (até 2.500 caracteres somados). O Worker consulta um serviço OpenAI-compatible com até 300 tokens de saída. A configuração fornecida usa Groq. `GET /health` indica apenas que o processo responde.

## Teste local sem credenciais

Na raiz, com Node 24 ou mais recente, rode `node --test tests/*.test.mjs`. Para testar a extensão, execute `node tests/local_worker_server.mjs` e use `http://127.0.0.1:8787` em um perfil temporário. O mock intercepta o provedor e executa o SQL em memória. A rota local /posts expõe corpos de teste enquanto o processo roda. Use só dados fictícios e encerre o processo ao terminar.

## Configuração para o operador

1. Em worker/, revise wrangler.toml. Mantenha o binding QUOTA e a migração v1 da classe DailyQuota baseada em SQLite. A implantação requer suporte a Durable Objects. Não há fallback para KV, cache ou memória.
2. Ajuste AI_BASE_URL, AI_MODEL, DAILY_LIMIT e GLOBAL_DAILY_LIMIT. Use inteiros positivos para as cotas. Restrinja ALLOWED_ORIGINS às origens das extensões, separadas por vírgulas. A lista vazia permite origens chrome-extension. Requisições sem Origin são aceitas. CORS não autentica clientes.
3. Para uma implantação autorizada, use Wrangler autenticado na conta correta, configure o segredo com `npx wrangler secret put AI_API_KEY` e publique com `npx wrangler deploy`. O segredo remoto não configura desenvolvimento local. Para wrangler dev, use worker/.dev.vars ignorado pelo Git com AI_API_KEY de teste e aponte AI_BASE_URL para um simulador local. Nunca inclua chaves no pacote.
4. Em Configurações → IA padrão, informe a URL HTTPS de confiança do Worker, sem /v1/review, e clique em Testar conexão. Para distribuir com destino pré-configurado, defina DEFAULT_AI_WORKER_URL em ext/defaults.js antes de empacotar. Verifique permissões e CORS em domínio próprio.

## Cota e custos

Um único objeto chamado daily reserva em transação uma tentativa por IP (CF-Connecting-IP), por instalação (X-Harper-Client-Id) e no total. O primeiro limite atingido bloqueia o envio ao provedor com 429. Os padrões são 40 por IP, 40 por instalação e 500 no total por dia UTC. A primeira reserva no novo dia limpa a tabela anterior. Identificadores podem mudar e IPs podem ser compartilhados. Testes e falhas do provedor consomem reservas. Pedidos inválidos e recusados por cota não incrementam contadores. Sem IP, binding ou armazenamento funcional, o Worker retorna 503. O limite global restringe chamadas ao provedor. Tráfego para a Cloudflare, armazenamento e consultas recusadas ainda podem gerar custos. Configure alertas e limites operacionais antes de distribuir.
