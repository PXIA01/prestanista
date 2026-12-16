# Prestanista — versão pública com login

Aplicativo mobile (web, abre no navegador do celular) para prestamistas que vendem
produtos no crediário, substituindo o cartão de papel: clientes, carnês, parcelas
semanais/quinzenais/mensais, pagamentos parciais, saldo “resta” automático,
cobranças de hoje/amanhã/atrasadas com mensagem pronta para WhatsApp, relatórios
e exportação CSV. Cada prestamista tem sua conta e só vê os próprios dados.

**Estado honesto (15/12/2026):** código migrado para **Render Free + Neon
Postgres Free** (sem cartão), testado localmente com 53 testes automatizados
(38 do modo arquivo + 15 do modo Postgres com fake do cliente, sem credencial
real). Repositório público `PXIA01/prestanista` já existe com a versão anterior
(commit `2db86b1`); **falta o novo commit desta migração e o deploy guiado**.
Nada desta versão foi publicado ainda.

## Arquitetura de hospedagem (decisão do Deulen)

- **Render Free** roda o servidor Node e gera o domínio `*.onrender.com` com
  HTTPS. Limites honestos: o serviço **dorme após 15 minutos sem uso** e a
  primeira abertura depois disso demora **cerca de 1 minuto** para acordar;
  o disco é **efêmero** (arquivos locais somem em restart/redeploy) e não há
  disco persistente no plano gratuito.
- **Neon Free** guarda os dados em Postgres (1 GB, sem cartão, escala a zero
  quando ninguém usa e acorda na conexão). É lá que ficam contas, sessões,
  clientes, carnês, pagamentos e ajustes — sobrevivem a restart, redeploy e
  hibernação do Render.
- Railway ficou de fora: a conta Trial atingiu o limite de projetos e o plano
  Hobby (US$ 5/mês) foi recusado, assim como cartão de validação em outra
  hospedagem.

### Como os dados são guardados

Com `DATABASE_URL` definida, o servidor persiste no Postgres numa tabela de
estado única:

```sql
prestanista_state (id = 1, data JSONB, version BIGINT, updated_at TIMESTAMPTZ)
```

Justificativa: o app já trabalha com o banco inteiro em memória e roda em
**instância única** (Render Free = 1 instância). Guardar o estado como JSONB
mantém todas as funcionalidades e cálculos atuais sem reescrever o app em
tabelas relacionais nesta etapa. A fila de escrita serializa as gravações e a
coluna `version` impede sobrescrever um estado mais novo: se outra instância
gravar antes, a gravação velha falha com conflito em vez de apagar dados.
Para vender em escala (várias instâncias/muitos prestamistas), o próximo passo
é migrar para tabelas relacionais por entidade.

Regras de segurança da persistência:

- O servidor só aceita tráfego depois de carregar o estado; antes disso,
  página e API respondem `503` e `/api/health` mostra
  `database: { mode: "postgres", status: "starting" | "error" | "ok" }`,
  sem vazar segredo.
- Se o Postgres falhar, o app **não cai para JSON silenciosamente** nem apaga
  dados: fica indisponível e tenta de novo a cada 15 segundos.
- TLS do Neon: a connection string é aceita como vem do Neon; para host
  `*.neon.tech`, `sslmode=require/prefer/verify-ca` é elevado para
  `verify-full` (verifica certificado e hostname) e `channel_binding=require`
  vira a opção `enableChannelBinding` do driver `pg`. A verificação nunca é
  desligada por padrão.
- Migração de dados existentes: se houver um `db.json` local e a tabela do
  Postgres estiver vazia, ele é importado **uma única vez** na primeira carga.
  Se o Postgres já tem dados, o arquivo é ignorado e nunca sobrescreve o banco.
  No Render não há `db.json`, então a primeira carga começa vazia.

Sem `DATABASE_URL`, o servidor usa arquivo JSON local (`DATA_DIR/db.json`, com
escrita atômica e cópia `.bak`) — só para desenvolvimento e testes. **Nunca**
rode produção sem `DATABASE_URL` no Render: os dados sumiriam no disco efêmero.

## Rodar local

Requer Node.js 18+ (testado com Node 24). A única dependência é o driver
oficial `pg` (fixado em `package.json` + `package-lock.json`).

```bash
cd app-publico
npm ci             # instala o pg pelo lockfile
npm start          # http://localhost:3000 (JSON local em ./data)
npm test           # 38 testes modo arquivo + 15 modo Postgres (fake)
```

Para testar contra um Postgres de verdade local, defina `DATABASE_URL` no
ambiente do terminal (nunca cole a URL real em arquivo do repositório nem no
chat) e rode `npm start`.

Variáveis de ambiente:

| Variável | Padrão | Uso |
|---|---|---|
| `DATABASE_URL` | — | Connection string do Neon. **Obrigatória em produção.** Só vai no Render, nunca no GitHub/chat |
| `PORT` | `3000` | Porta do servidor (o Render define sozinha; não definir manualmente lá) |
| `NODE_ENV` | — | `production` liga cookie `Secure` (exige HTTPS) |
| `TRUST_PROXY` | — | `1` atrás do proxy do Render para o limite de tentativas ver o IP real |
| `DATA_DIR` / `DATA_FILE` | `./data` / `$DATA_DIR/db.json` | Só desenvolvimento/testes e importação única do `db.json`. **Não definir no Render** |

## Deploy Render + Neon (passo a passo, guiado com Deulen)

1. **Novo commit no GitHub:** subir os arquivos atualizados achatados na raiz de
   `PXIA01/prestanista` (lista exata na pasta `upload/` do projeto local).
   Nunca subir `data/`, `.env` nem `DATABASE_URL`.
2. **Neon:** criar conta gratuita (sem cartão), criar um projeto Postgres e
   copiar a connection string em **Connect** (a versão com `-pooler` serve).
   Guardar essa string como segredo: ela só é colada no Render, no passo 4.
3. **Render:** criar conta gratuita e **New → Web Service**, conectar o
   repositório `PXIA01/prestanista`, branch `main`, plano **Free**.
   - Caminho recomendado: **Docker** (o Render detecta o `Dockerfile`, que faz
     `npm ci` pelo lockfile e roda `node server.js`).
   - Alternativa sem Docker: runtime **Node**, build command `npm ci`,
     start command `node server.js`.
4. **Variáveis no Render** (Environment):
   - `DATABASE_URL` = connection string copiada do Neon (só aqui)
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - Não definir `PORT` nem `DATA_DIR`.
5. Aguardar o deploy e abrir o domínio `https://....onrender.com` gerado.
   A primeira abertura pode demorar cerca de 1 minuto se o serviço estava
   dormindo — isso é o plano gratuito, não erro.
6. Verificar `https://....onrender.com/api/health`: precisa responder
   `ok: true` com `database: { mode: "postgres", status: "ok" }`.
7. Criar a conta de teste do Deulen, cadastrar cliente e venda, registrar
   pagamento, conferir o “resta”, esperar o serviço dormir (ou redeployar) e
   confirmar que os dados continuam lá — essa é a prova do Neon.
8. Só depois mandar o link para prestamistas testarem, avisando da demora da
   primeira abertura e para guardarem a senha (ainda não há recuperação).

## Como funciona por dentro

- `server.js` — servidor Node: API JSON, contas com senha protegida por
  scrypt + salt, sessão por cookie HttpOnly/SameSite (30 dias), isolamento
  total por conta, limite de tentativas de login/cadastro, headers de
  segurança e CSP, persistência Postgres/JSON conforme `DATABASE_URL`.
  Aceita os arquivos estáticos achatados na raiz (upload web do GitHub) e só
  serve `index.html`, `app.js`, `styles.css` e `manifest.webmanifest` —
  `server.js` nunca é exposto.
- `public/` — interface mobile-first em pt-BR (Início, Clientes, Cobranças,
  Relatórios, Ajustes), botões grandes, navegação inferior. No repositório os
  arquivos vão achatados na raiz, sem a pasta `public/`.
- Fuso `America/Boa_Vista` para “hoje”, vencimentos e recebido do dia.
- Mensagem de cobrança é só montada/copiada ou abre a conversa no WhatsApp;
  **nada é enviado automaticamente**.

## Limitações conhecidas (versão de teste)

- **Render Free dorme:** primeira abertura após 15 minutos parado demora cerca
  de 1 minuto. Avisar os prestamistas testadores.
- **Instância única:** não escalar para várias instâncias com a tabela de
  estado JSONB; a coluna `version` protege contra sobrescrita, mas a segunda
  instância ficaria em conflito. Escala pede tabelas relacionais.
- **Sem recuperação de senha por e-mail** ainda: quem esquecer a senha perde o
  acesso à conta nesta versão. Avisar os testadores e guardar a senha.
- Sem cobrança/assinatura do próprio Prestanista ainda: teste gratuito para
  validar com prestamistas antes de definir preço e checkout.
- Backup: exportar CSV pelo app de tempos em tempos; o Neon Free não substitui
  backup próprio dos dados dos prestamistas.
