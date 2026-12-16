# Prestanista — versão pública com login

Aplicativo mobile (web, abre no navegador do celular) para prestamistas que vendem
produtos no crediário, substituindo o cartão de papel: clientes, carnês, parcelas
semanais/quinzenais/mensais, pagamentos parciais, saldo “resta” automático,
cobranças de hoje/amanhã/atrasadas com mensagem pronta para WhatsApp, relatórios
e exportação CSV. Cada prestamista tem sua conta e só vê os próprios dados.

**Estado honesto (15/12/2026):** código completo e testado localmente
(38 testes automatizados passando + smoke test HTTP). **Deploy ainda pendente** —
nada foi publicado; o link público só existe depois do deploy guiado abaixo.

## Rodar local

Requer Node.js 18+ (testado com Node 24). Sem dependências externas: não precisa
de `npm install`.

```bash
cd app-publico
npm start          # http://localhost:3000
npm test           # testes automatizados (dados descartáveis)
```

Variáveis de ambiente:

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | `3000` | Porta do servidor (a Railway define sozinha) |
| `DATA_DIR` | `./data` | Pasta do banco JSON; em produção use `/app/data` (volume) |
| `DATA_FILE` | `$DATA_DIR/db.json` | Caminho exato do banco, se quiser sobrescrever |
| `NODE_ENV` | — | `production` liga cookie `Secure` (exige HTTPS) |
| `TRUST_PROXY` | — | `1` atrás de proxy (Railway) para o limite de tentativas ver o IP real |

## Deploy na Railway (passo a passo, guiado com Deulen)

Mesmo padrão do Detector de Golpes já publicado:

1. Criar repositório no GitHub (ex.: `PXIA01/prestanista`) e subir **o conteúdo
   desta pasta** (`server.js`, `public/`, `package.json`, `Dockerfile` etc.).
   Nunca subir `data/` nem `.env` — o `.gitignore` já bloqueia.
2. Na Railway: **New Project → Deploy from GitHub repo** e escolher o repositório.
   A Railway detecta o `Dockerfile` e faz o build sozinha.
3. No serviço criado: **Settings → Volumes → Add Volume**, caminho de montagem
   **`/app/data`** (é onde ficam contas, clientes e carnês; sem volume, os dados
   somem a cada novo deploy).
4. Em **Variables**, conferir/definir:
   - `DATA_DIR=/app/data`
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - (`PORT` a Railway injeta automaticamente; não definir manualmente.)
5. Em **Settings → Networking → Generate Domain** para gerar o link público
   `https://...up.railway.app`.
6. Abrir o link no celular, criar a conta de teste do Deulen, cadastrar um
   cliente e uma venda, registrar pagamento e conferir o “resta”.
7. Só depois mandar o link para prestamistas testarem, com a mensagem pronta.

## Como funciona por dentro

- `server.js` — servidor Node sem dependências: API JSON, contas com senha
  protegida por scrypt + salt, sessão por cookie HttpOnly/SameSite (30 dias),
  isolamento total por conta, limite de tentativas de login/cadastro, headers
  de segurança e CSP.
- `public/` — interface mobile-first em pt-BR (Início, Clientes, Cobranças,
  Relatórios, Ajustes), botões grandes, navegação inferior.
- Banco em arquivo JSON com escrita atômica e cópia `.bak` a cada gravação.
  Instância única: não escalar para várias réplicas sem trocar o banco.
- Fuso `America/Boa_Vista` para “hoje”, vencimentos e recebido do dia.
- Mensagem de cobrança é só montada/copiada ou abre a conversa no WhatsApp;
  **nada é enviado automaticamente**.

## Limitações conhecidas (versão de teste)

- **Sem recuperação de senha por e-mail** ainda: quem esquecer a senha perde o
  acesso à conta nesta versão. Avisar os testadores e guardar a senha.
  (Estrutura pronta para plugar envio de e-mail depois, como no Detector.)
- Sem cobrança/assinatura do próprio Prestanista ainda: teste gratuito para
  validar com prestamistas antes de definir preço e checkout.
- Banco JSON de instância única, adequado para o teste com poucos prestamistas;
  para vender em escala, migrar para PostgreSQL.
- Backup é o `.bak` no volume + CSV exportável pelo app; orientar baixar o CSV
  de tempos em tempos.
