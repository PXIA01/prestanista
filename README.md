# Prestanista — versão pública com login

Aplicativo mobile (web, abre no navegador do celular) para prestamistas que vendem
produtos no crediário, substituindo o cartão de papel: clientes, carnês, parcelas
semanais/quinzenais/mensais, pagamentos parciais, saldo “resta” automático,
follow-up de lembretes/cobranças/promoções com mensagem, Pix copia e cola e QR Code prontos para copiar, relatórios
e exportação CSV. Cada prestamista tem sua conta e só vê os próprios dados.

**Estado honesto (16/12/2026):** código adaptado para **Netlify Free + Neon
Postgres Free** (sem cartão), com **7 dias grátis + planos mensal/anual** e **follow-up completo**,
testado localmente com 162 testes automatizados (38 modo arquivo + 15 modo
Postgres com fake + 25 da entrada Netlify Functions com fake + 38 de
assinatura + 46 de follow-up/Pix/QR, sem credencial real). O repositório público `PXIA01/prestanista`
já tem a adaptação Netlify commitada e o projeto Neon foi criado, mas
**`prestanista.netlify.app` ainda não foi publicado** (respondia 404 em
16/12/2026): falta colar a `DATABASE_URL` nas variáveis da Netlify, definir
também `ADMIN_ACTIVATION_SECRET` e fazer o deploy guiado. Nada desta versão
está no ar ainda.

## Arquitetura de hospedagem (decisão do Deulen: “Vamos a netlify”)

- **Netlify Free** serve a interface estática (HTML/CSS/JS) com HTTPS e roda a
  API em **Netlify Functions** (serverless). Não há servidor Node contínuo nem
  disco na Netlify: cada chamada de API é uma invocação curta da Function.
- **Neon Free** guarda os dados em Postgres (1 GB, sem cartão, escala a zero
  quando ninguém usa e acorda na conexão). É lá que ficam contas, sessões,
  clientes, carnês, pagamentos e ajustes.
- Railway ficou de fora (limite do plano Trial; Hobby recusado) e o Render foi
  trocado pela Netlify antes do deploy.

### Como a API roda na Netlify sem duplicar regra de negócio

`netlify/functions/api.js` é só um adaptador: converte o evento da Netlify
(método, caminho, query, headers, cookie, body inclusive base64) e chama
`handleApiRequest` do `server.js`, que executa **a mesma função de API** do
servidor local. Como o estado vive em variáveis do módulo, cada invocação:

1. entra numa fila local (invocações quentes não se intercalam);
2. recarrega o estado inteiro do Neon;
3. executa a rota (login, cliente, pagamento, CSV etc.);
4. grava com a coluna `version` otimista. Se outra invocação gravou antes,
   a requisição é **reexecutada sobre o estado novo** (até 3 tentativas) —
   a gravação é atômica e nenhuma resposta foi enviada nesse ponto, então
   não duplica nem sobrescreve.

O pool Postgres em serverless usa 1 conexão, fecha quando ocioso e não segura
o processo. Sem `DATABASE_URL`, health e API respondem `503` com erro claro —
**nunca** caem para arquivo local, porque na Netlify não existe disco.

### Como os dados são guardados

Com `DATABASE_URL` definida, persiste no Postgres numa tabela de estado única:

```sql
prestanista_state (id = 1, data JSONB, version BIGINT, updated_at TIMESTAMPTZ)
```

Justificativa: o app já trabalha com o banco inteiro em memória; guardar o
estado como JSONB mantém funcionalidades e cálculos sem reescrever em tabelas
relacionais nesta etapa, e a `version` protege contra sobrescrita entre
invocações. Para vender em escala (muitos prestamistas simultâneos), o próximo
passo é migrar para tabelas relacionais por entidade.

Regras de segurança da persistência:

- `/api/health` mostra `database: { mode: "postgres", status: "ok" | "error" }`,
  sem vazar segredo. Falha de banco não apaga dados nem cai para JSON.
- TLS do Neon: a connection string é aceita como vem do Neon; para host
  `*.neon.tech`, `sslmode=require/prefer/verify-ca` é elevado para
  `verify-full` e `channel_binding=require` vira a opção
  `enableChannelBinding` do driver `pg`. A verificação nunca é desligada.
- Se houver um `db.json` local e a tabela estiver vazia, ele é importado uma
  única vez (só faz sentido rodando local; na Netlify não há `db.json`).

Sem `DATABASE_URL`, o servidor local (`node server.js`) usa arquivo JSON
(`DATA_DIR/db.json`, escrita atômica + `.bak`) — só desenvolvimento/testes.

## Limites honestos do Netlify Free (conferir na criação da conta)

Os limites mudam; o desenho abaixo foi conferido em dezembro de 2026 e deve
ser confirmado na tela de planos ao criar a conta, sem cadastrar cartão:

- Contas novas estão no modelo de **créditos**: o plano Free tem uma cota
  mensal de créditos com limite rígido (sem cobrança surpresa: ao estourar, o
  site pausa até o próximo ciclo). Deploy de produção, banda, requisições e
  tempo de Function consomem da mesma cota — ou seja, **evitar deploys de
  produção repetidos** e acompanhar o consumo no painel.
- Para poucos prestamistas testando, a cota gratuita tende a sobrar; para
  vender em escala, será preciso plano pago ou outra hospedagem.
- **Primeira chamada pode demorar:** Function fria + Neon acordando do
  scale-to-zero somam alguns segundos na primeira abertura após um tempo
  parado. Não é o ~1 minuto do Render, mas avisar os testadores.
- Sem recuperação de senha por e-mail ainda: quem esquecer a senha perde o
  acesso nesta versão. Avisar e guardar a senha.
- **Assinatura manual, sem checkout automático:** 7 dias grátis a partir do
  cadastro; depois **R$ 19,90/mês** (30 dias) ou **R$ 149,90/ano** (365 dias,
  economia de R$ 88,90/ano). O cliente chama Deulen no WhatsApp
  (92) 98600-1217 pelo botão da tela de Planos, paga por fora (Pix) e Deulen
  ativa a conta pelo endpoint admin protegido (ver abaixo). Não há cobrança
  automática nem renovação automática nesta versão.
- Backup: exportar CSV pelo app de tempos em tempos; o Neon Free não substitui
  backup próprio dos dados dos prestamistas.

## Teste de 7 dias e planos (mensal/anual)

- Conta nova nasce em **teste gratuito de 7 dias corridos** a partir do
  cadastro, com uso completo. O app mostra dias restantes e a data final no
  topo e na tela **Planos**.
- Conta antiga (criada antes dos planos) ganha os 7 dias a partir da
  **primeira entrada após a atualização** — ninguém é bloqueado de surpresa.
- Ao vencer o teste sem plano ativo, a conta entra em **modo leitura**:
  login, consulta de clientes/carnês, relatórios e exportação CSV continuam;
  cadastrar/editar/apagar, registrar/estornar pagamento, salvar ajustes e
  mexer em exemplos respondem `402 SUBSCRIPTION_EXPIRED`. **Nenhum dado é
  apagado** e os carnês não ficam presos.
- Tela **Planos**: 7 dias grátis, Mensal **R$ 19,90**, Anual **R$ 149,90**
  (R$ 12,49/mês, economia de R$ 88,90/ano) e botão de WhatsApp para
  (92) 98600-1217 já com e-mail da conta e plano escolhido na mensagem.
- Ativar/renovar **soma dias a partir do maior entre hoje e o vencimento
  atual** (teste ou plano): ativar no meio do teste não perde os dias
  gratuitos, e renovar antes de vencer não perde dias pagos. Mensal soma
  30 dias, anual soma 365 dias. Plano, início/fim e histórico de ativações
  ficam registrados na conta.

## Follow-up: lembretes, cobrança, promoção e manual

Na tela **Cobranças** ficam as filas de follow-up, calculadas pela data de
vencimento da próxima parcela com saldo (fuso `America/Boa_Vista`):

- **Em 5 dias** e **Amanhã (1 dia antes)**: lembrete antes do vencimento. Nos
  Ajustes o prestamista escolhe a antecedência padrão (5 ou 1 dia), que define
  a fila aberta primeiro; as duas filas ficam sempre visíveis.
- **Hoje** e **Atrasados**: cobrança do vencimento/atraso. Parcela parcial
  cobra só o saldo da parcela; no atraso, o valor é a soma das parcelas
  vencidas com saldo. Parcela quitada sai da fila.
- **Clientes antigos**: sem saldo devedor e sem compra/pagamento há 60+ dias
  (ou cadastrados há 30+ dias sem nunca comprar). A mensagem é de
  retorno/promoção, **sem inventar dívida, desconto ou produto**.

O botão **Follow-up** (na fila, no cartão do carnê e dentro do carnê) gera em
um toque o pacote pronto para copiar e colar:

1. **Tipo de mensagem** escolhido pelo usuário: **Lembrete**, **Cobrança**,
   **Promoção** ou **Manual/personalizada**. Os três primeiros usam templates
   editáveis nos Ajustes; o manual é texto digitado por ele, podendo partir da
   mensagem gerada ou em branco, com variáveis inseríveis por toque
   (`{cliente}`, `{objeto}`, `{parcela}`, `{valor}`, `{vencimento}`, `{saldo}`,
   `{pix}`, `{credor}`, `{responsavel}`, `{oferta}`, `{validade}`) e prévia
   final antes de copiar/abrir o WhatsApp.
2. **Promoção** tem campos editáveis de oferta e validade; sem preencher, o
   texto fala só em novidades/condições, sem desconto inventado.
3. **Pix copia e cola** válido no padrão EMV/BR Code (valor exato, chave dos
   Ajustes, nome do responsável, cidade configurável com padrão Manaus,
   `txid` sem dados sensíveis e CRC16 correto) e **QR Code do mesmo payload
   gerado localmente** pela biblioteca leve `qrcode-generator` — chave e valor
   nunca vão para serviço externo de QR. Em lembrete/cobrança o Pix entra
   automaticamente; em promoção/manual, só se ele marcar incluir e informar
   o valor.
4. Botões: **Copiar mensagem completa** (já inclui o Pix copia e cola),
   **Copiar Pix copia e cola**, **Baixar QR Code** (SVG), **Abrir WhatsApp**
   com a mensagem e **Marcar como lembrado**.

Sem chave Pix/nome/cidade completos, a mensagem ainda é gerada sem QR, com
aviso para preencher os Ajustes. **Nada é enviado automaticamente** e a
confirmação do Pix continua manual, ao registrar o pagamento.

O registro do follow-up guarda data/hora, fila, **tipo de mensagem**, cliente,
carnê/parcela, valor e canal pretendido. A fila mostra **“já lembrado hoje”**
e registrar de novo no mesmo dia é bloqueado (`409`), com opção de desfazer o
registro. Com o teste/plano expirado (modo leitura), **gerar e copiar continua
liberado**, mas registrar/desfazer é mutação e responde `402`, como as demais
escritas. API: `GET /api/followups`, `POST /api/followups/generate`,
`POST /api/followups` e `DELETE /api/followups/:id`, sempre isolada por conta
e igual no servidor local, na Netlify Function, no Postgres e no arquivo.

### Como Deulen ativa um cliente pagante (1 minuto)

Pré-requisito único: definir `ADMIN_ACTIVATION_SECRET` nas variáveis de
ambiente da Netlify com um segredo longo e aleatório gerado por Deulen
(ex.: gerenciador de senhas). Esse segredo **nunca** vai para o GitHub, para
este README nem para o chat. Sem ele configurado, o endpoint responde `503`
e ninguém ativa.

Depois de confirmar o pagamento do cliente (Pix/WhatsApp), ativar com uma
requisição (trocar e-mail/plano; o segredo vem da variável de ambiente da
máquina de Deulen, sem colar o valor em lugar público):

```bash
curl -X POST https://prestanista.netlify.app/api/admin/activate \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_ACTIVATION_SECRET" \
  -d '{"email":"cliente@email.com","plan":"mensal"}'
```

`plan` aceita `mensal` ou `anual`. A resposta mostra o novo vencimento;
avisar o cliente no WhatsApp. Renovar é repetir o mesmo comando — os dias
somam ao vencimento atual. Segredo errado responde `401`, e-mail
desconhecido `404`, plano inválido `400`.

## Rodar local

Requer Node.js 18+ (Netlify usa Node 22, definido no `netlify.toml`; testado
localmente com Node 24). A única dependência é o driver oficial `pg`.

```bash
cd app-publico
npm ci             # instala o pg pelo lockfile
npm start          # http://localhost:3000 (JSON local em ./data)
npm test           # 38 arquivo + 15 Postgres (fake) + 25 Netlify (fake) + 38 assinatura
```

Variáveis de ambiente:

| Variável | Onde | Uso |
|---|---|---|
| `DATABASE_URL` | **Só nas variáveis da Netlify** | Connection string do Neon. Obrigatória em produção. Nunca no GitHub/chat |
| `NODE_ENV` | Netlify | `production` (cookie `Secure`) |
| `TRUST_PROXY` | Netlify | `1` (limite de tentativas enxerga o IP real) |
| `ADMIN_ACTIVATION_SECRET` | **Só nas variáveis da Netlify** | Segredo longo/aleatório para ativar plano de cliente pagante via `POST /api/admin/activate`. Nunca no GitHub/chat |
| `PORT`, `DATA_DIR` | Só local | Servidor local/testes. **Não definir na Netlify** |

## Estrutura no repositório (arquivos achatados + pasta da Function)

O repositório `PXIA01/prestanista` tem os arquivos achatados na raiz. Esta
adaptação mantém isso e adiciona só dois arquivos novos:

```text
index.html  app.js  styles.css  manifest.webmanifest   (interface)
server.js  package.json  package-lock.json  Dockerfile  README.md
netlify.toml                                           (build/redirects)
netlify/functions/api.js                               (adaptador serverless)
```

O `netlify.toml` faz o build copiar **somente os 4 estáticos** para `dist/`
(publish), então `server.js`/`package.json` nunca são publicados como arquivo;
`/api/*` é reescrito para a Function preservando o caminho, e qualquer outra
rota cai no `index.html` (SPA). A Function importa `../../server` e a Netlify
empacota o `server.js` + `pg` (external) no bundle da Function.

**Como subir pelo navegador do GitHub:** na página do repositório,
**Add file → Upload files** e arrastar os arquivos mantendo a pasta
`netlify/functions/` (arrastar a pasta preserva o caminho). Alternativa sem
arrastar: **Add file → Create new file**, digitar o nome
`netlify/functions/api.js` (as barras criam as pastas) e colar o conteúdo;
idem `netlify.toml` na raiz. Conferir a lista final antes de commitar.

## Deploy Netlify + Neon (passo a passo, guiado com Deulen)

1. **Novo commit no GitHub:** subir os arquivos atualizados da pasta `upload/`
   local (lista exata no relatório da adaptação), incluindo `netlify.toml` e
   `netlify/functions/api.js`. Nunca subir `data/`, `.env` nem `DATABASE_URL`.
2. **Neon:** criar conta gratuita (sem cartão; se a verificação do Cloudflare
   travar, resolver na tela e continuar), criar um projeto Postgres
   (sugerido: `prestanista`) e copiar a connection string em **Connect**
   (a versão com `-pooler` serve). Essa string é segredo: só é colada na
   Netlify, no passo 4.
3. **Netlify:** criar conta gratuita com o GitHub (sem cartão, plano Free) e
   **Add new site → Import an existing project → GitHub → `PXIA01/prestanista`**,
   branch `main`. Build command, publish e functions já vêm do `netlify.toml`;
   não mudar para plano pago se a tela oferecer.
4. **Variáveis na Netlify** (Site configuration → Environment variables):
   - `DATABASE_URL` = connection string copiada do Neon (só aqui)
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `ADMIN_ACTIVATION_SECRET` = segredo longo/aleatório gerado por Deulen
     (só aqui; é o que libera ativar plano de cliente pagante)
   - Não definir `PORT` nem `DATA_DIR`.
5. Aguardar o deploy e abrir o domínio `https://....netlify.app` gerado.
   A primeira abertura pode demorar alguns segundos (Function fria + Neon
   acordando) — isso é o plano gratuito, não erro.
6. Verificar `https://....netlify.app/api/health`: precisa responder
   `ok: true` com `database: { mode: "postgres", status: "ok" }`.
7. Criar a conta de teste do Deulen (nasce com 7 dias grátis), cadastrar
   cliente e venda, registrar pagamento, conferir o “resta”, fechar e reabrir
   o app (login de novo) e confirmar que os dados continuam lá — essa é a
   prova do Neon. Testar também uma ativação admin de mentira na própria
   conta de teste e conferir o vencimento na tela Planos. Se possível,
   repetir após um novo deploy.
8. Só depois mandar o link para prestamistas testarem, avisando da possível
   demora da primeira abertura e para guardarem a senha.

## Como funciona por dentro

- `server.js` — API JSON completa, contas com senha protegida por scrypt +
  salt, sessão por cookie HttpOnly/SameSite (30 dias), isolamento total por
  conta, limite de tentativas de login/cadastro, headers de segurança e CSP,
  persistência Postgres/JSON e a entrada serverless `handleApiRequest`.
- `netlify/functions/api.js` — adaptador Netlify ↔ API (sem regra de negócio).
- `public/` local / arquivos achatados no repo — interface mobile-first em
  pt-BR (Início, Clientes, Cobranças, Relatórios, Ajustes).
- Fuso `America/Boa_Vista` para “hoje”, vencimentos e recebido do dia.
- Mensagem de cobrança é só montada/copiada ou abre a conversa no WhatsApp;
  **nada é enviado automaticamente**.
