'use strict';
/* Prestanista — versão pública com login e follow-up. Node >=18.
   Persistência: Postgres (Neon) quando DATABASE_URL está definida;
   arquivo JSON local apenas para desenvolvimento/testes sem DATABASE_URL. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const ROOT = __dirname;
const PUBLIC_DIR = fs.existsSync(path.join(ROOT, 'public', 'index.html')) ? path.join(ROOT, 'public') : ROOT; // aceita upload achatado na raiz (GitHub web)
const PORT = (() => { const p = Number(process.env.PORT || 3000); return Number.isInteger(p) && p > 0 && p < 65536 ? p : 3000; })();
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'db.json');
const DATABASE_URL = String(process.env.DATABASE_URL || '').trim();
const SESSION_DAYS = 30;
const TZ = 'America/Boa_Vista';
const FREQUENCIES = ['semanal', 'quinzenal', 'mensal'];
const METHODS = ['Pix', 'Dinheiro', 'Cartão', 'Transferência'];
const TRIAL_DAYS = 7;
const PLANS = {
  mensal: { id: 'mensal', label: 'Mensal', priceCents: 1990, days: 30 },
  anual: { id: 'anual', label: 'Anual', priceCents: 14990, days: 365 },
};
const OWNER_WHATSAPP = '5592986001217';
const DEFAULT_MESSAGE = 'Olá, {cliente}! Passando para lembrar da parcela {parcela} do {objeto}, no valor de {valor}, com vencimento em {vencimento}. Saldo restante: {saldo}. Chave Pix: {pix}. Obrigado!';
const DEFAULT_FOLLOWUP_BEFORE = 'Olá, {cliente}! Tudo bem? Passando para lembrar, com antecedência, da parcela {parcela} do {objeto}, no valor de {valor}, com vencimento em {vencimento}. Saldo restante do carnê: {saldo}. Para facilitar, segue o Pix copia e cola e o QR Code. Qualquer dúvida, me chama. Obrigado! — {credor}';
const DEFAULT_FOLLOWUP_DUE = 'Olá, {cliente}! Tudo bem? A parcela {parcela} do {objeto}, no valor de {valor}, {situacao} ({vencimento}). Saldo restante do carnê: {saldo}. Para facilitar, segue o Pix copia e cola e o QR Code. Se já pagou, me avisa para eu baixar aqui. Obrigado! — {credor}';
const DEFAULT_FOLLOWUP_RETURN = 'Olá, {cliente}! Tudo bem? Aqui é {responsavel}, do {credor}. Faz um tempo que você não compra com a gente e passei para saber se está precisando de alguma coisa. Temos novidades e condições no crediário para clientes como você. Quer que eu te mostre?';
const FOLLOWUP_TYPES = ['5dias', '1dia', 'hoje', 'atraso', 'retorno', 'geral'];
const FOLLOWUP_KINDS = ['lembrete', 'cobranca', 'promocao', 'manual'];
const DEFAULT_FOLLOWUP_PROMO = 'Olá, {cliente}! Tudo bem? Aqui é {responsavel}, do {credor}. Passando para te contar uma novidade: {oferta}{validade}. Se quiser, me chama aqui que te explico direitinho, sem compromisso.';
const OLD_CLIENT_DAYS = 60;

const emptyDb = () => ({ users: [], sessions: [], clients: [], sales: [], payments: [], followups: [] });
function normalizeDb(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('formato de banco inválido');
  const loaded = emptyDb();
  for (const k of Object.keys(loaded)) if (Array.isArray(parsed[k])) loaded[k] = parsed[k];
  return loaded;
}
const dbHasData = (value) => Object.values(value).some((arr) => Array.isArray(arr) && arr.length > 0);

// ---------- persistência em arquivo (desenvolvimento/testes) ----------
function readFileDbIfExists() {
  let raw;
  try { raw = fs.readFileSync(DATA_FILE, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  return normalizeDb(JSON.parse(raw));
}
function loadFileDb() {
  try { return readFileDbIfExists() || emptyDb(); }
  catch (e) {
    const backup = DATA_FILE + '.corrompido-' + Date.now();
    try { fs.renameSync(DATA_FILE, backup); } catch {}
    console.error(`[erro] banco local ilegível (${e.message}). Cópia preservada em ${backup}; começando vazio.`);
    return emptyDb();
  }
}
async function writeFileDb(snapshot) {
  await fs.promises.mkdir(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp-' + crypto.randomBytes(4).toString('hex');
  const handle = await fs.promises.open(tmp, 'w');
  try { await handle.writeFile(JSON.stringify(snapshot, null, 2), 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
  try { await fs.promises.copyFile(DATA_FILE, DATA_FILE + '.bak'); } catch {}
  await fs.promises.rename(tmp, DATA_FILE);
}
function createFileStorage() {
  return {
    mode: 'file',
    async load() { return { db: loadFileDb(), imported: false, version: null }; },
    async save(snapshot) { await writeFileDb(snapshot); },
    async health() { return true; },
    async close() {},
    get version() { return null; },
  };
}

// ---------- persistência Postgres/Neon (produção Netlify/Render) ----------
// Desenho: uma única linha de estado JSONB (prestanista_state id=1).
// O app já trabalha com o banco inteiro em memória e é de instância única
// (instância única / invocações serializadas); a fila de escrita serializa gravações e a
// coluna version impede sobrescrever um estado mais novo (conflito = erro,
// nunca sobrescrita silenciosa). Isso mantém contas/sessões/clientes/vendas/
// pagamentos/ajustes sobrevivendo a restart, redeploy e hibernação,
// sem depender de disco local, que na Netlify nem existe.
function normalizeDatabaseUrl(rawUrl) {
  const url = new URL(rawUrl);
  let enableChannelBinding = false;
  const channelBinding = url.searchParams.get('channel_binding');
  if (channelBinding) {
    // node-postgres não lê channel_binding da URL; a opção equivalente é
    // enableChannelBinding no Pool. Remover da string evita opção desconhecida.
    enableChannelBinding = channelBinding === 'require';
    url.searchParams.delete('channel_binding');
  }
  if (/(^|\.)neon\.tech$/i.test(url.hostname)) {
    const sslmode = url.searchParams.get('sslmode');
    if (!sslmode || ['prefer', 'require', 'verify-ca'].includes(sslmode)) {
      // Neon exige TLS e recomenda verify-full (certificado + hostname).
      // Nunca desligamos a verificação por padrão.
      url.searchParams.set('sslmode', 'verify-full');
    }
  }
  return { connectionString: url.toString(), enableChannelBinding };
}
function createPostgresPool(rawUrl = DATABASE_URL, options = {}) {
  const { Pool } = require('pg');
  const { connectionString, enableChannelBinding } = normalizeDatabaseUrl(rawUrl);
  const pool = new Pool({
    connectionString,
    enableChannelBinding,
    max: options.max || 3,
    idleTimeoutMillis: options.idleTimeoutMillis || 30000,
    connectionTimeoutMillis: options.connectionTimeoutMillis || 15000,
    allowExitOnIdle: Boolean(options.allowExitOnIdle),
  });
  pool.on('error', (e) => console.error('[erro] pool Postgres:', safeErrorMessage(e)));
  return pool;
}
function createPostgresStorage(pool, { importFileDb = null } = {}) {
  let version = null;
  return {
    mode: 'postgres',
    get version() { return version; },
    async load() {
      await pool.query(`CREATE TABLE IF NOT EXISTS prestanista_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data JSONB NOT NULL,
        version BIGINT NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query('SELECT data, version FROM prestanista_state WHERE id = 1 FOR UPDATE');
        if (found.rows.length > 0) {
          version = Number(found.rows[0].version);
          const loaded = normalizeDb(found.rows[0].data);
          await client.query('COMMIT');
          return { db: loaded, imported: false, version };
        }
        // Banco vazio: importa o db.json local uma única vez, se existir.
        // Se a tabela já tem dados, nunca sobrescreve (ramo acima).
        let initial = emptyDb();
        let imported = false;
        if (importFileDb) {
          const fromFile = await importFileDb();
          if (fromFile) { initial = normalizeDb(fromFile); imported = dbHasData(initial); }
        }
        const inserted = await client.query(
          'INSERT INTO prestanista_state (id, data, version) VALUES (1, $1::jsonb, 1) RETURNING version',
          [JSON.stringify(initial)],
        );
        version = Number(inserted.rows[0].version);
        await client.query('COMMIT');
        return { db: initial, imported, version };
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch {}
        throw e;
      } finally {
        client.release();
      }
    },
    async save(snapshot) {
      if (version == null) throw new Error('banco Postgres ainda não foi carregado');
      const updated = await pool.query(
        `UPDATE prestanista_state
            SET data = $1::jsonb, version = version + 1, updated_at = now()
          WHERE id = 1 AND version = $2
          RETURNING version`,
        [JSON.stringify(snapshot), version],
      );
      if (updated.rows.length === 0) {
        const conflict = new Error('conflito de versão no banco: o estado foi alterado por outra invocação; recarregue e tente de novo sem sobrescrever dados');
        conflict.code = 'PRESTANISTA_VERSION_CONFLICT';
        throw conflict;
      }
      version = Number(updated.rows[0].version);
    },
    async health() {
      await pool.query('SELECT 1');
      return true;
    },
    async close() { await pool.end(); },
  };
}

function safeErrorMessage(e) {
  let message = String((e && e.message) || e || 'erro desconhecido');
  if (DATABASE_URL) message = message.split(DATABASE_URL).join('[DATABASE_URL]');
  try {
    const password = DATABASE_URL ? new URL(DATABASE_URL).password : '';
    if (password) message = message.split(decodeURIComponent(password)).join('[senha]');
  } catch {}
  return message.slice(0, 300);
}

let db = emptyDb();
let storage = null;
let storageReady = false;
let storageError = null;
let writeQueue = Promise.resolve();
let initPromise = null;

async function initStorage({ pool = null, databaseUrl = DATABASE_URL } = {}) {
  if (storageReady) return { mode: storage.mode, version: storage.version };
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      storage = (pool || databaseUrl)
        ? createPostgresStorage(pool || createPostgresPool(databaseUrl), { importFileDb: async () => readFileDbIfExists() })
        : createFileStorage();
      const loaded = await storage.load();
      db = loaded.db;
      storageReady = true;
      storageError = null;
      return { mode: storage.mode, version: storage.version, imported: loaded.imported };
    } catch (e) {
      // Falha de banco NÃO cai para JSON silenciosamente: o app fica
      // indisponível (health 503) até o Postgres responder.
      storageReady = false;
      storageError = e;
      const failedStorage = storage;
      storage = null;
      if (failedStorage) { try { await failedStorage.close(); } catch {} }
      throw e;
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}
function saveDb() {
  if (!storageReady || !storage) return Promise.reject(new Error('banco de dados ainda não está pronto'));
  const snapshot = structuredClone(db);
  const task = writeQueue.then(async () => {
    await storage.save(snapshot);
    storageError = null;
  });
  // A fila continua mesmo se uma gravação falhar; o erro vai para quem chamou
  // e para o /api/health, e a próxima gravação leva o estado completo atual.
  writeQueue = task.catch((e) => { storageError = e; });
  return task;
}

// ---------- utilidades ----------
const id = () => crypto.randomUUID();
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function safeEqual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function hashPassword(password, salt) { return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex'); }
const str = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
function todayTZ(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
function parseDate(v) {
  const s = str(v, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}
function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function addMonths(dateStr, months) {
  const [y, m, day] = dateStr.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1, 12));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}
function dueDate(first, frequency, index) {
  if (frequency === 'semanal') return addDays(first, index * 7);
  if (frequency === 'quinzenal') return addDays(first, index * 15);
  return addMonths(first, index);
}
function moneyToCents(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * 100);
  let s = str(v, 30).replace(/[R$\s]/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}
const centsInput = (v) => Number.isInteger(v) ? v : moneyToCents(v);
function buildInstallments(financedCents, count, installmentCents, firstDue, frequency) {
  const base = installmentCents || Math.floor(financedCents / count);
  const list = [];
  for (let i = 0; i < count; i++) {
    const amountCents = i === count - 1 ? financedCents - base * (count - 1) : base;
    if (amountCents <= 0) return null;
    list.push({ n: i + 1, dueDate: dueDate(firstDue, frequency, i), amountCents });
  }
  return list;
}
function enrichSale(sale, today = todayTZ()) {
  const payments = db.payments.filter((p) => p.saleId === sale.id && p.userId === sale.userId && !p.voided)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  const paidCents = payments.reduce((s, p) => s + p.amountCents, 0);
  const remainingCents = Math.max(0, sale.totalCents - sale.downPaymentCents - paidCents);
  let pool = paidCents;
  const installments = sale.installments.map((inst) => {
    const paid = Math.min(inst.amountCents, Math.max(0, pool));
    pool -= paid;
    const rest = inst.amountCents - paid;
    const status = rest === 0 ? 'paga' : (inst.dueDate < today ? 'atrasada' : (paid > 0 ? 'parcial' : 'pendente'));
    return { ...inst, paidCents: paid, remainingCents: rest, status };
  });
  const overdueCents = installments.filter((i) => i.status === 'atrasada').reduce((s, i) => s + i.remainingCents, 0);
  const status = remainingCents === 0 ? 'quitado' : (overdueCents > 0 ? 'atrasado' : 'em dia');
  const next = installments.find((i) => i.remainingCents > 0) || null;
  return { ...sale, payments, paidCents, remainingCents, overdueCents, status, installments, nextInstallment: next };
}
// ---------- assinatura: 7 dias grátis, depois mensal/anual ----------
// Preços: teste gratuito de 7 dias corridos a partir do cadastro; depois
// R$ 19,90/mês (30 dias) ou R$ 149,90/ano (365 dias). Não há checkout
// automático nesta versão: o cliente chama Deulen no WhatsApp, paga por fora
// e Deulen ativa pelo endpoint admin protegido por ADMIN_ACTIVATION_SECRET
// (variável de ambiente da Netlify, nunca no código/repositório).
// Ao expirar sem plano, a conta entra em modo leitura: login, consulta e
// exportação CSV continuam; criações/edições/pagamentos são bloqueados.
// Nenhum dado é apagado ao expirar.
const DAY_MS = 86400e3;
function newSubscription(now = Date.now()) {
  return {
    trialStartedAt: now,
    trialEndsAt: now + TRIAL_DAYS * DAY_MS,
    plan: null,
    planStartedAt: null,
    planEndsAt: null,
    history: [],
  };
}
function ensureSubscription(user, now = Date.now()) {
  const sub = user.subscription;
  const valid = sub && Number.isFinite(sub.trialStartedAt) && Number.isFinite(sub.trialEndsAt);
  if (!valid) {
    // Conta antiga (criada antes dos planos): ganha os 7 dias a partir da
    // primeira entrada após a atualização, para ninguém ser bloqueado de
    // surpresa. A migração fica registrada e só acontece uma vez.
    user.subscription = { ...newSubscription(now), migratedAt: now };
    return true;
  }
  if (!Array.isArray(sub.history)) sub.history = [];
  return false;
}
function subscriptionStatus(user, now = Date.now()) {
  ensureSubscription(user, now);
  const sub = user.subscription;
  const planEndsAt = Number.isFinite(sub.planEndsAt) ? sub.planEndsAt : null;
  const currentEndsAt = Math.max(sub.trialEndsAt, planEndsAt || 0);
  const status = planEndsAt && planEndsAt > now ? 'active'
    : sub.trialEndsAt > now ? 'trial' : 'expired';
  return {
    status,
    plan: sub.plan || null,
    trialStartedAt: new Date(sub.trialStartedAt).toISOString(),
    trialEndsAt: new Date(sub.trialEndsAt).toISOString(),
    planStartedAt: sub.planStartedAt ? new Date(sub.planStartedAt).toISOString() : null,
    planEndsAt: planEndsAt ? new Date(planEndsAt).toISOString() : null,
    currentEndsAt: new Date(currentEndsAt).toISOString(),
    daysRemaining: Math.max(0, Math.ceil((currentEndsAt - now) / DAY_MS)),
    trialDays: TRIAL_DAYS,
    plans: Object.values(PLANS).map((pl) => ({ ...pl })),
    ownerWhatsapp: OWNER_WHATSAPP,
    history: sub.history.map((h) => ({ ...h })),
  };
}
function activateSubscription(user, planId, now = Date.now()) {
  const plan = PLANS[planId];
  if (!plan) return null;
  ensureSubscription(user, now);
  const sub = user.subscription;
  // Estende a partir do maior entre agora e o vencimento atual (teste ou
  // plano): ativar/renovar antes de vencer não faz perder dias já pagos
  // nem os dias gratuitos restantes.
  const base = Math.max(now, sub.trialEndsAt || 0, sub.planEndsAt || 0);
  const previousEndsAt = Math.max(sub.trialEndsAt || 0, sub.planEndsAt || 0) || null;
  const newEndsAt = base + plan.days * DAY_MS;
  if (!sub.planStartedAt || !(sub.planEndsAt > now)) sub.planStartedAt = base;
  sub.plan = plan.id;
  sub.planEndsAt = newEndsAt;
  sub.history.push({
    plan: plan.id,
    priceCents: plan.priceCents,
    activatedAt: new Date(now).toISOString(),
    previousEndsAt: previousEndsAt ? new Date(previousEndsAt).toISOString() : null,
    newEndsAt: new Date(newEndsAt).toISOString(),
    source: 'admin',
  });
  return subscriptionStatus(user, now);
}
function publicUser(u) {
  return { id: u.id, businessName: u.businessName, ownerName: u.ownerName, email: u.email, settings: ensureSettings(u), createdAt: u.createdAt, subscription: subscriptionStatus(u) };
}
function defaultSettings(businessName, ownerName) {
  return {
    businessName, ownerName, whatsapp: '', pixKey: '', pixCity: 'Manaus',
    messageTemplate: DEFAULT_MESSAGE,
    followupLeadDays: 5,
    followupBeforeTemplate: DEFAULT_FOLLOWUP_BEFORE,
    followupDueTemplate: DEFAULT_FOLLOWUP_DUE,
    followupReturnTemplate: DEFAULT_FOLLOWUP_RETURN,
    followupReminderTemplate: DEFAULT_FOLLOWUP_BEFORE,
    followupChargeTemplate: DEFAULT_FOLLOWUP_DUE,
    followupPromoTemplate: DEFAULT_FOLLOWUP_PROMO,
  };
}
function ensureSettings(user) {
  const defaults = defaultSettings(user.businessName, user.ownerName);
  user.settings = { ...defaults, ...(user.settings || {}) };
  if (![5, 1].includes(Number(user.settings.followupLeadDays))) user.settings.followupLeadDays = 5;
  else user.settings.followupLeadDays = Number(user.settings.followupLeadDays);
  if (!str(user.settings.pixCity, 60)) user.settings.pixCity = 'Manaus';
  return user.settings;
}


// ---------- follow-up: lembretes + Pix copia e cola + QR Code ----------
// Filas por data de vencimento da próxima parcela com saldo (fuso
// America/Boa_Vista): 5 dias antes, 1 dia antes (amanhã), hoje e atrasados.
// Clientes antigos: sem saldo devedor e sem compra/pagamento há 60+ dias
// (ou cadastrados há 30+ dias sem nunca comprar) — mensagem de retorno,
// nunca cobrança de dívida inexistente. O botão Follow-up gera, em um
// toque, mensagem + Pix copia e cola (EMV/BR Code) + QR Code gerado
// localmente; nada é enviado automaticamente e a confirmação do Pix
// continua manual, ao registrar o pagamento.
function daysBetween(fromDate, toDate) {
  return Math.round((Date.parse(toDate + 'T12:00:00Z') - Date.parse(fromDate + 'T12:00:00Z')) / 86400e3);
}
function followupTypeForDue(dueDate, today) {
  const diff = daysBetween(today, dueDate);
  if (diff === 5) return '5dias';
  if (diff === 1) return '1dia';
  if (diff === 0) return 'hoje';
  if (diff < 0) return 'atraso';
  return null;
}
const brlText = (cents) => 'R$ ' + (cents / 100).toFixed(2).replace('.', ',');
const fmtDateBR = (d) => d ? d.split('-').reverse().join('/') : '—';
function fillTemplate(template, vars) {
  let out = String(template || '');
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll('{' + k + '}', String(v == null ? '' : v));
  return out;
}
// --- Pix BR Code (EMV) ---
function emvField(id, value) {
  const v = String(value);
  return id + String(v.length).padStart(2, '0') + v;
}
function crc16Ccitt(payload) {
  let crc = 0xFFFF;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function normalizePixText(v, max) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, max);
}
function buildPixPayload({ key, name, city, amountCents, txid, description }) {
  const pixKey = str(key, 77).replace(/\s+/g, '');
  const receiver = normalizePixText(name, 25);
  const receiverCity = normalizePixText(city, 15);
  if (!pixKey || !receiver || !receiverCity) return null;
  if (!Number.isInteger(amountCents) || amountCents <= 0) return null;
  const cleanTxid = String(txid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || 'PRESTANISTA';
  const merchantAccount = emvField('00', 'br.gov.bcb.pix') + emvField('01', pixKey)
    + (description ? emvField('02', normalizePixText(description, 40)) : '');
  const payload = emvField('00', '01')
    + emvField('26', merchantAccount)
    + emvField('52', '0000')
    + emvField('53', '986')
    + emvField('54', (amountCents / 100).toFixed(2))
    + emvField('58', 'BR')
    + emvField('59', receiver)
    + emvField('60', receiverCity)
    + emvField('62', emvField('05', cleanTxid))
    + '6304';
  return payload + crc16Ccitt(payload);
}
function pixQrSvg(payload) {
  // QR gerado localmente (biblioteca qrcode-generator, sem rede): a chave
  // Pix e o valor nunca saem para serviço externo de QR Code.
  const qrcode = require('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(payload, 'Byte');
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true });
}
function followupRecordKey(f) {
  return [f.type, f.saleId || '', f.installmentN || '', f.clientId || ''].join('|');
}
function lastFollowupFor(userId, type, saleId, installmentN, clientId) {
  return db.followups
    .filter((f) => f.userId === userId && f.type === type
      && (saleId ? (f.saleId === saleId && f.installmentN === installmentN) : f.clientId === clientId))
    .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
}
function followupItem(user, client, sale, type, today) {
  const inst = sale ? sale.nextInstallment : null;
  const amountCents = !sale ? 0 : (type === 'atraso' ? sale.overdueCents : (inst ? inst.remainingCents : 0));
  const last = lastFollowupFor(user.id, type, sale && sale.id, inst && inst.n, client.id);
  return {
    type,
    clientId: client.id,
    clientName: client.name,
    clientWhatsapp: client.whatsapp || '',
    neighborhood: client.neighborhood || '',
    saleId: sale ? sale.id : null,
    item: sale ? sale.item : null,
    installmentN: inst ? inst.n : null,
    installmentsCount: sale ? sale.installments.length : null,
    dueDate: inst ? inst.dueDate : null,
    daysUntilDue: inst ? daysBetween(today, inst.dueDate) : null,
    amountCents,
    remainingCents: sale ? sale.remainingCents : 0,
    overdueCents: sale ? sale.overdueCents : 0,
    lastFollowupAt: last ? new Date(last.createdAt).toISOString() : null,
    lastFollowupId: last ? last.id : null,
    remindedToday: Boolean(last && last.date === today),
  };
}
function oldClients(user, today) {
  const sales = db.sales.filter((s) => s.userId === user.id).map((s) => enrichSale(s, today));
  const out = [];
  for (const client of db.clients.filter((c) => c.userId === user.id)) {
    const clientSales = sales.filter((s) => s.clientId === client.id);
    const debt = clientSales.reduce((a, s) => a + s.remainingCents, 0);
    if (debt > 0) continue; // devendo não é "antigo": entra nas cobranças
    const lastSale = clientSales.slice().sort((a, b) => b.createdAt - a.createdAt)[0] || null;
    const lastPaymentDate = db.payments
      .filter((p) => p.userId === user.id && !p.voided && clientSales.some((s) => s.id === p.saleId))
      .map((p) => p.date).sort().pop() || null;
    const lastActivity = lastPaymentDate || (lastSale ? todayTZ(new Date(lastSale.createdAt)) : todayTZ(new Date(client.createdAt)));
    const idleDays = daysBetween(lastActivity, today);
    const threshold = lastSale ? OLD_CLIENT_DAYS : 30;
    if (idleDays >= threshold) {
      out.push({ ...followupItem(user, client, null, 'retorno', today), item: lastSale ? lastSale.item : null, lastActivityDate: lastActivity, idleDays });
    }
  }
  return out.sort((a, b) => b.idleDays - a.idleDays);
}
function followupQueues(user, today = todayTZ()) {
  const queues = { '5dias': [], '1dia': [], hoje: [], atraso: [], retorno: [] };
  const clientsById = new Map(db.clients.filter((c) => c.userId === user.id).map((c) => [c.id, c]));
  for (const raw of db.sales.filter((s) => s.userId === user.id)) {
    const sale = enrichSale(raw, today);
    if (sale.remainingCents <= 0 || !sale.nextInstallment) continue;
    const type = followupTypeForDue(sale.nextInstallment.dueDate, today);
    if (!type) continue;
    const client = clientsById.get(sale.clientId);
    if (client) queues[type].push(followupItem(user, client, sale, type, today));
  }
  for (const key of ['5dias', '1dia', 'hoje', 'atraso']) {
    queues[key].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || a.clientName.localeCompare(b.clientName));
  }
  queues.retorno = oldClients(user, today);
  return queues;
}
function buildFollowupPackage(user, { type, saleId, clientId, messageKind, manualText, offer, validUntil, includePix, customAmountCents }, today = todayTZ()) {
  ensureSettings(user);
  const settings = user.settings;
  let client = null, sale = null, inst = null, amountCents = 0;
  if (type === 'retorno') {
    client = db.clients.find((c) => c.id === clientId && c.userId === user.id);
    if (!client) return { error: 'Cliente não encontrado.', status: 404 };
    if (saleId) {
      const raw = db.sales.find((s) => s.id === saleId && s.userId === user.id && s.clientId === client.id);
      if (raw) { sale = enrichSale(raw, today); inst = sale.nextInstallment; amountCents = inst ? inst.remainingCents : 0; }
    }
  } else {
    const raw = db.sales.find((s) => s.id === saleId && s.userId === user.id);
    if (!raw) return { error: 'Carnê não encontrado.', status: 404 };
    sale = enrichSale(raw, today);
    client = db.clients.find((c) => c.id === sale.clientId && c.userId === user.id);
    if (!client) return { error: 'Cliente do carnê não encontrado.', status: 404 };
    inst = sale.nextInstallment;
    if (!inst || sale.remainingCents <= 0) return { error: 'Este carnê já está quitado. Nada a cobrar.', status: 409 };
    amountCents = type === 'atraso' ? sale.overdueCents : inst.remainingCents;
    if (amountCents <= 0) return { error: 'Nada a cobrar nesta parcela.', status: 409 };
  }
  const kind = FOLLOWUP_KINDS.includes(messageKind) ? messageKind
    : type === 'retorno' ? 'promocao'
    : (type === '5dias' || type === '1dia') ? 'lembrete' : 'cobranca';
  const customCents = Number.isInteger(customAmountCents) ? customAmountCents : 0;
  const pixAmountCents = (kind === 'lembrete' || kind === 'cobranca')
    ? amountCents
    : (includePix === true ? (customCents > 0 ? customCents : amountCents) : 0);
  const offerText = str(offer, 300) || 'temos novidades e condições especiais no crediário para você';
  const validDate = parseDate(validUntil);
  const vars = {
    cliente: client.name,
    objeto: sale ? sale.item : '',
    parcela: inst ? `${inst.n} de ${sale.installments.length}` : '',
    valor: brlText(amountCents),
    vencimento: inst ? fmtDateBR(inst.dueDate) : '',
    saldo: sale ? brlText(sale.remainingCents) : '',
    pix: settings.pixKey || '(informe sua chave Pix nos Ajustes)',
    credor: settings.businessName,
    responsavel: settings.ownerName,
    dias: inst ? Math.abs(daysBetween(today, inst.dueDate)) : '',
    situacao: type === 'atraso' ? 'venceu' : 'vence hoje',
    oferta: offerText,
    validade: validDate ? ` (válido até ${fmtDateBR(validDate)})` : '',
    valorPix: pixAmountCents > 0 ? brlText(pixAmountCents) : '',
  };
  let template;
  if (kind === 'manual') {
    template = str(manualText, 1500);
    if (!template) return { error: 'Digite o texto manual da mensagem.', status: 400 };
  } else if (kind === 'lembrete') template = settings.followupReminderTemplate || settings.followupBeforeTemplate;
  else if (kind === 'cobranca') template = settings.followupChargeTemplate || settings.followupDueTemplate;
  else template = settings.followupPromoTemplate || settings.followupReturnTemplate;
  let message = fillTemplate(template, vars);
  let pixPayload = null, qrSvg = null;
  const wantsPix = pixAmountCents > 0;
  const missingPix = wantsPix && (!str(settings.pixKey, 160) || !normalizePixText(settings.ownerName, 25) || !normalizePixText(settings.pixCity, 15));
  if (wantsPix && !missingPix) {
    const txid = 'PR' + sha256((sale ? sale.id : client.id) + ':' + (inst ? inst.n : kind) + ':' + pixAmountCents).slice(0, 20).toUpperCase();
    pixPayload = buildPixPayload({
      key: settings.pixKey,
      name: settings.ownerName,
      city: settings.pixCity,
      amountCents: pixAmountCents,
      txid,
      description: sale && inst ? `Parcela ${inst.n} ${sale.item}` : 'Pagamento Prestanista',
    });
    if (pixPayload) {
      qrSvg = pixQrSvg(pixPayload);
      message += `\n\nPix copia e cola (${brlText(pixAmountCents)}):\n${pixPayload}`;
    }
  }
  const last = lastFollowupFor(user.id, type, sale && sale.id, inst && inst.n, client.id);
  return {
    type,
    clientId: client.id,
    clientName: client.name,
    clientWhatsapp: client.whatsapp || '',
    saleId: sale ? sale.id : null,
    item: sale ? sale.item : null,
    installmentN: inst ? inst.n : null,
    dueDate: inst ? inst.dueDate : null,
    amountCents,
    remainingCents: sale ? sale.remainingCents : 0,
    message,
    pixPayload,
    qrSvg,
    messageKind: kind,
    offer: kind === 'promocao' ? offerText : '',
    validUntil: validDate || null,
    pixAmountCents,
    missingPix: Boolean(missingPix || (wantsPix && !pixPayload)),
    pixKey: settings.pixKey || '',
    remindedToday: Boolean(last && last.date === today),
    lastFollowupId: last ? last.id : null,
    lastFollowupAt: last ? new Date(last.createdAt).toISOString() : null,
  };
}

// rate limit simples (auth)
const buckets = new Map();
function rateLimited(key, limit, windowMs) {
  const t = Date.now();
  const arr = (buckets.get(key) || []).filter((x) => t - x < windowMs);
  arr.push(t); buckets.set(key, arr);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.length || t - v[v.length - 1] > 3600e3) buckets.delete(k);
  return arr.length > limit;
}
const clientIp = (req) => String(req.headers['x-nf-client-connection-ip'] || '').trim()
  || (process.env.TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '')
  || (req.socket && req.socket.remoteAddress) || 'local';

// ---------- HTTP ----------
function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}
const fail = (res, status, message) => sendJson(res, status, { ok: false, error: message });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 128 * 1024) { reject(new Error('too-large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('bad-json')); }
    });
    req.on('error', reject);
  });
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionUser(req) {
  const token = cookies(req).prestanista_session;
  if (!token) return null;
  const hash = sha256(token);
  const session = db.sessions.find((s) => safeEqual(s.tokenHash, hash));
  if (!session || session.expiresAt <= Date.now()) return null;
  return db.users.find((u) => u.id === session.userId) || null;
}
function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions = db.sessions.filter((s) => s.expiresAt > Date.now());
  db.sessions.push({ tokenHash: sha256(token), userId: user.id, createdAt: Date.now(), expiresAt: Date.now() + SESSION_DAYS * 86400e3 });
  const secure = (process.env.NODE_ENV === 'production' || process.env.NETLIFY === 'true') ? '; Secure' : '';
  return `prestanista_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}
function csvEscape(v) { const s = String(v == null ? '' : v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function sendCsv(res, filename, rows) {
  const body = '\uFEFF' + rows.map((r) => r.map(csvEscape).join(';')).join('\r\n');
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
  res.end(body);
}
const brl = (cents) => (cents / 100).toFixed(2).replace('.', ',');

function validateClient(body) {
  const c = {
    name: str(body.name, 120), whatsapp: str(body.whatsapp, 30), address: str(body.address, 160),
    number: str(body.number, 20), neighborhood: str(body.neighborhood, 80), reference: str(body.reference, 160),
    workplace: str(body.workplace, 120), note: str(body.note, 500),
  };
  if (c.name.length < 2) return { error: 'Informe o nome do cliente.' };
  return { value: c };
}

async function api(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  let body = {};
  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    try { body = await readBody(req); } catch (e) { return fail(res, e.message === 'too-large' ? 413 : 400, 'Dados inválidos ou grandes demais.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(res, 400, 'Dados inválidos.');
  }

  if (p === '/api/health' && method === 'GET') {
    const mode = storage ? storage.mode : (DATABASE_URL ? 'postgres' : 'file');
    if (!storageReady) {
      return sendJson(res, 503, { ok: false, app: 'Prestanista', today: todayTZ(), database: { mode, status: storageError ? 'error' : 'starting' } });
    }
    try {
      await storage.health();
      if (storageError) throw storageError;
    } catch {
      return sendJson(res, 503, { ok: false, app: 'Prestanista', today: todayTZ(), database: { mode, status: 'error' } });
    }
    return sendJson(res, 200, { ok: true, app: 'Prestanista', today: todayTZ(), database: { mode, status: 'ok' } });
  }
  if (!storageReady) return fail(res, 503, 'Banco de dados indisponível no momento. Tente novamente em instantes.');

  if (p === '/api/auth/register' && method === 'POST') {
    if (rateLimited('reg:' + clientIp(req), 10, 3600e3)) return fail(res, 429, 'Muitas tentativas. Aguarde um pouco.');
    const businessName = str(body.businessName, 120), ownerName = str(body.ownerName, 120);
    const email = str(body.email, 160).toLowerCase(), password = String(body.password || '');
    if (businessName.length < 2) return fail(res, 400, 'Informe o nome do crediário ou negócio.');
    if (ownerName.length < 2) return fail(res, 400, 'Informe o nome do responsável.');
    if (!isEmail(email)) return fail(res, 400, 'Informe um e-mail válido.');
    if (password.length < 8) return fail(res, 400, 'A senha precisa ter pelo menos 8 caracteres.');
    if (db.users.some((u) => u.email === email)) return fail(res, 409, 'Já existe uma conta com esse e-mail. Faça login.');
    const salt = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    const user = { id: id(), businessName, ownerName, email, salt, passHash: hashPassword(password, salt), createdAt: now, settings: defaultSettings(businessName, ownerName), subscription: newSubscription(now) };
    db.users.push(user);
    const cookie = startSession(res, user);
    await saveDb();
    return sendJson(res, 201, { ok: true, user: publicUser(user) }, { 'Set-Cookie': cookie });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    if (rateLimited('login:' + clientIp(req), 30, 900e3)) return fail(res, 429, 'Muitas tentativas. Aguarde um pouco.');
    const email = str(body.email, 160).toLowerCase(), password = String(body.password || '');
    const user = db.users.find((u) => u.email === email);
    if (!user || !safeEqual(user.passHash, hashPassword(password, user.salt))) return fail(res, 401, 'E-mail ou senha incorretos.');
    ensureSubscription(user);
    const cookie = startSession(res, user);
    await saveDb();
    return sendJson(res, 200, { ok: true, user: publicUser(user) }, { 'Set-Cookie': cookie });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const token = cookies(req).prestanista_session;
    if (token) db.sessions = db.sessions.filter((s) => !safeEqual(s.tokenHash, sha256(token)));
    await saveDb();
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'prestanista_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
  }

  if (p === '/api/admin/activate' && method === 'POST') {
    // Ativação manual após pagamento confirmado por fora (WhatsApp/Pix).
    // Protegida pelo segredo ADMIN_ACTIVATION_SECRET, definido só nas
    // variáveis de ambiente da Netlify. Sem segredo configurado, ninguém ativa.
    if (rateLimited('admin:' + clientIp(req), 30, 900e3)) return fail(res, 429, 'Muitas tentativas. Aguarde um pouco.');
    const secret = String(process.env.ADMIN_ACTIVATION_SECRET || '');
    if (!secret) return fail(res, 503, 'Ativação não configurada: defina ADMIN_ACTIVATION_SECRET nas variáveis de ambiente.');
    const provided = String(req.headers['x-admin-secret'] || '').trim()
      || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!provided || !safeEqual(provided, secret)) return fail(res, 401, 'Segredo de ativação inválido.');
    const email = str(body.email, 160).toLowerCase();
    const plan = str(body.plan, 20).toLowerCase();
    if (!PLANS[plan]) return fail(res, 400, 'Plano inválido. Use mensal ou anual.');
    const target = db.users.find((u) => u.email === email);
    if (!target) return fail(res, 404, 'Conta não encontrada para esse e-mail.');
    const subscription = activateSubscription(target, plan);
    await saveDb();
    return sendJson(res, 200, { ok: true, email: target.email, subscription });
  }

  const user = sessionUser(req);
  if (!user) return fail(res, 401, 'Faça login para continuar.');
  if (ensureSubscription(user)) await saveDb();
  const subscription = subscriptionStatus(user);
  const followupGenerate = p === '/api/followups/generate' && method === 'POST';
  if (subscription.status === 'expired' && method !== 'GET' && !followupGenerate) {
    return sendJson(res, 402, {
      ok: false,
      code: 'SUBSCRIPTION_EXPIRED',
      error: 'Seu teste gratuito de 7 dias terminou. Seus dados estão salvos e você pode consultar e exportar; para voltar a cadastrar e registrar pagamentos, ative o plano mensal (R$ 19,90) ou anual (R$ 149,90) chamando no WhatsApp.',
      subscription,
    });
  }
  const mine = (arr) => arr.filter((x) => x.userId === user.id);
  const today = todayTZ();
  if (p === '/api/subscription' && method === 'GET') return sendJson(res, 200, { ok: true, subscription });

  if (p === '/api/me' && method === 'GET') return sendJson(res, 200, { ok: true, user: publicUser(user), subscription, today });
  if (p === '/api/state' && method === 'GET') {
    const clients = mine(db.clients).map((c) => {
      const sales = mine(db.sales).filter((s) => s.clientId === c.id).map((s) => enrichSale(s, today));
      return { ...c, debtCents: sales.reduce((sum, s) => sum + s.remainingCents, 0), overdueCents: sales.reduce((sum, s) => sum + s.overdueCents, 0), salesCount: sales.length };
    });
    const sales = mine(db.sales).map((s) => enrichSale(s, today));
    const payments = mine(db.payments).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
    const followups = mine(db.followups).sort((a, b) => b.createdAt - a.createdAt).slice(0, 200);
    return sendJson(res, 200, { ok: true, user: publicUser(user), subscription, today, clients, sales, payments, followups });
  }
  if (p === '/api/settings' && method === 'PUT') {
    ensureSettings(user);
    user.settings = {
      businessName: str(body.businessName, 120) || user.settings.businessName,
      ownerName: str(body.ownerName, 120) || user.settings.ownerName,
      whatsapp: str(body.whatsapp, 30), pixKey: str(body.pixKey, 160),
      pixCity: str(body.pixCity, 60) || user.settings.pixCity || 'Manaus',
      messageTemplate: str(body.messageTemplate, 600) || DEFAULT_MESSAGE,
      followupLeadDays: [5, 1].includes(Number(body.followupLeadDays)) ? Number(body.followupLeadDays) : user.settings.followupLeadDays,
      followupBeforeTemplate: str(body.followupBeforeTemplate, 800) || DEFAULT_FOLLOWUP_BEFORE,
      followupDueTemplate: str(body.followupDueTemplate, 800) || DEFAULT_FOLLOWUP_DUE,
      followupReturnTemplate: str(body.followupReturnTemplate, 800) || DEFAULT_FOLLOWUP_RETURN,
      followupReminderTemplate: str(body.followupReminderTemplate, 800) || str(body.followupBeforeTemplate, 800) || DEFAULT_FOLLOWUP_BEFORE,
      followupChargeTemplate: str(body.followupChargeTemplate, 800) || str(body.followupDueTemplate, 800) || DEFAULT_FOLLOWUP_DUE,
      followupPromoTemplate: str(body.followupPromoTemplate, 800) || DEFAULT_FOLLOWUP_PROMO,
    };
    user.businessName = user.settings.businessName; user.ownerName = user.settings.ownerName;
    await saveDb();
    return sendJson(res, 200, { ok: true, user: publicUser(user) });
  }

  if (p === '/api/clients' && method === 'POST') {
    const v = validateClient(body); if (v.error) return fail(res, 400, v.error);
    const client = { id: id(), userId: user.id, example: false, createdAt: Date.now(), ...v.value };
    db.clients.push(client); await saveDb();
    return sendJson(res, 201, { ok: true, client });
  }
  const clientMatch = p.match(/^\/api\/clients\/([^/]+)$/);
  if (clientMatch && ['PUT', 'DELETE'].includes(method)) {
    const client = db.clients.find((c) => c.id === clientMatch[1] && c.userId === user.id);
    if (!client) return fail(res, 404, 'Cliente não encontrado.');
    if (method === 'DELETE') {
      if (db.sales.some((s) => s.clientId === client.id && s.userId === user.id)) return fail(res, 409, 'Este cliente tem carnês. Apague os carnês antes de apagar o cliente.');
      db.clients = db.clients.filter((c) => c.id !== client.id); await saveDb();
      return sendJson(res, 200, { ok: true });
    }
    const v = validateClient(body); if (v.error) return fail(res, 400, v.error);
    Object.assign(client, v.value); await saveDb();
    return sendJson(res, 200, { ok: true, client });
  }

  if (p === '/api/sales' && method === 'POST') {
    const client = db.clients.find((c) => c.id === body.clientId && c.userId === user.id);
    if (!client) return fail(res, 400, 'Escolha um cliente válido.');
    const item = str(body.item, 160);
    const totalCents = centsInput(body.totalCents != null ? body.totalCents : body.total);
    const downPaymentCents = body.downPaymentCents != null || body.downPayment ? centsInput(body.downPaymentCents != null ? body.downPaymentCents : body.downPayment) : 0;
    const count = Number(body.installmentsCount);
    const frequency = str(body.frequency, 20);
    const firstDueDate = parseDate(body.firstDueDate);
    const installmentCents = body.installmentCents != null || body.installment ? centsInput(body.installmentCents != null ? body.installmentCents : body.installment) : 0;
    if (item.length < 2) return fail(res, 400, 'Informe o objeto vendido.');
    if (!Number.isInteger(totalCents) || totalCents <= 0) return fail(res, 400, 'Informe o valor total da venda.');
    if (!Number.isInteger(downPaymentCents) || downPaymentCents < 0 || downPaymentCents >= totalCents) return fail(res, 400, 'A entrada precisa ser menor que o valor total.');
    if (!Number.isInteger(count) || count < 1 || count > 120) return fail(res, 400, 'Informe de 1 a 120 parcelas.');
    if (!FREQUENCIES.includes(frequency)) return fail(res, 400, 'Escolha semanal, quinzenal ou mensal.');
    if (!firstDueDate) return fail(res, 400, 'Informe a data da primeira parcela.');
    if (installmentCents && (!Number.isInteger(installmentCents) || installmentCents <= 0)) return fail(res, 400, 'Valor da parcela inválido.');
    const installments = buildInstallments(totalCents - downPaymentCents, count, installmentCents, firstDueDate, frequency);
    if (!installments) return fail(res, 400, 'A parcela ajustada ficou grande demais para o saldo. Diminua o valor da parcela.');
    const sale = { id: id(), userId: user.id, clientId: client.id, item, totalCents, downPaymentCents, frequency, firstDueDate, note: str(body.note, 500), example: false, createdAt: Date.now(), installments };
    db.sales.push(sale); await saveDb();
    return sendJson(res, 201, { ok: true, sale: enrichSale(sale, today) });
  }
  const saleMatch = p.match(/^\/api\/sales\/([^/]+)$/);
  if (saleMatch && method === 'GET') {
    const sale = db.sales.find((s) => s.id === saleMatch[1] && s.userId === user.id);
    if (!sale) return fail(res, 404, 'Carnê não encontrado.');
    return sendJson(res, 200, { ok: true, sale: enrichSale(sale, today) });
  }
  if (saleMatch && method === 'DELETE') {
    const sale = db.sales.find((s) => s.id === saleMatch[1] && s.userId === user.id);
    if (!sale) return fail(res, 404, 'Carnê não encontrado.');
    db.sales = db.sales.filter((s) => s.id !== sale.id);
    db.payments = db.payments.filter((pay) => pay.saleId !== sale.id);
    await saveDb(); return sendJson(res, 200, { ok: true });
  }
  const payMatch = p.match(/^\/api\/sales\/([^/]+)\/payments$/);
  if (payMatch && method === 'POST') {
    const sale = db.sales.find((s) => s.id === payMatch[1] && s.userId === user.id);
    if (!sale) return fail(res, 404, 'Carnê não encontrado.');
    const enriched = enrichSale(sale, today);
    const amountCents = centsInput(body.amountCents != null ? body.amountCents : body.amount);
    const date = parseDate(body.date || today);
    const payMethod = str(body.method, 30) || 'Pix';
    if (!Number.isInteger(amountCents) || amountCents <= 0) return fail(res, 400, 'Informe o valor recebido.');
    if (amountCents > enriched.remainingCents) return fail(res, 400, 'O pagamento é maior que o saldo restante do carnê.');
    if (!date) return fail(res, 400, 'Data do pagamento inválida.');
    if (!METHODS.includes(payMethod)) return fail(res, 400, 'Forma de pagamento inválida.');
    const payment = { id: id(), userId: user.id, saleId: sale.id, amountCents, date, method: payMethod, note: str(body.note, 300), voided: false, createdAt: Date.now() };
    db.payments.push(payment); await saveDb();
    return sendJson(res, 201, { ok: true, payment, sale: enrichSale(sale, today) });
  }
  const voidMatch = p.match(/^\/api\/payments\/([^/]+)\/void$/);
  if (voidMatch && method === 'POST') {
    const payment = db.payments.find((pay) => pay.id === voidMatch[1] && pay.userId === user.id);
    if (!payment) return fail(res, 404, 'Pagamento não encontrado.');
    payment.voided = true; payment.voidedAt = Date.now(); await saveDb();
    const sale = db.sales.find((s) => s.id === payment.saleId && s.userId === user.id);
    return sendJson(res, 200, { ok: true, payment, sale: sale ? enrichSale(sale, today) : null });
  }

  if (p === '/api/examples' && method === 'POST') {
    if (mine(db.clients).some((c) => c.example)) return fail(res, 409, 'Os dados de exemplo já estão carregados.');
    const client = { id: id(), userId: user.id, example: true, createdAt: Date.now(), name: 'Maria Exemplo', whatsapp: '(92) 90000-0000', address: 'Rua de Exemplo', number: '100', neighborhood: 'Centro', reference: 'Perto da praça', workplace: '', note: 'Cliente de demonstração. Pode apagar.' };
    db.clients.push(client);
    const installments = buildInstallments(55000, 5, 11000, addMonths(today, -1), 'mensal');
    const sale = { id: id(), userId: user.id, clientId: client.id, item: '1 espelho (exemplo)', totalCents: 55000, downPaymentCents: 0, frequency: 'mensal', firstDueDate: installments[0].dueDate, note: 'Exemplo parecido com o cartão de papel, sem dados reais.', example: true, createdAt: Date.now(), installments };
    db.sales.push(sale);
    db.payments.push({ id: id(), userId: user.id, saleId: sale.id, amountCents: 11000, date: installments[0].dueDate, method: 'Pix', note: 'Pagamento de exemplo', voided: false, createdAt: Date.now() });
    await saveDb();
    return sendJson(res, 201, { ok: true });
  }
  if (p === '/api/examples' && method === 'DELETE') {
    const exampleSaleIds = new Set(mine(db.sales).filter((s) => s.example).map((s) => s.id));
    db.payments = db.payments.filter((pay) => !(pay.userId === user.id && exampleSaleIds.has(pay.saleId)));
    db.sales = db.sales.filter((s) => !(s.userId === user.id && s.example));
    db.clients = db.clients.filter((c) => !(c.userId === user.id && c.example));
    await saveDb(); return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/followups' && method === 'GET') {
    ensureSettings(user);
    return sendJson(res, 200, {
      ok: true, today, leadDays: user.settings.followupLeadDays,
      queues: followupQueues(user, today),
      followups: mine(db.followups).sort((a, b) => b.createdAt - a.createdAt).slice(0, 200),
    });
  }
  if (p === '/api/followups/generate' && method === 'POST') {
    // Gerar/copiar é leitura: continua liberado no modo leitura (expirado).
    // Registrar que lembrou é mutação e segue bloqueado no expirado.
    const type = str(body.type, 20);
    if (!FOLLOWUP_TYPES.includes(type)) return fail(res, 400, 'Tipo de follow-up inválido.');
    const pkg = buildFollowupPackage(user, {
      type, saleId: str(body.saleId, 80), clientId: str(body.clientId, 80),
      messageKind: str(body.messageKind, 20), manualText: body.manualText,
      offer: body.offer, validUntil: body.validUntil,
      includePix: body.includePix === true,
      customAmountCents: body.customAmountCents != null || body.customAmount ? centsInput(body.customAmountCents != null ? body.customAmountCents : body.customAmount) : 0,
    }, today);
    if (pkg.error) return fail(res, pkg.status || 400, pkg.error);
    return sendJson(res, 200, { ok: true, followup: pkg });
  }
  if (p === '/api/followups' && method === 'POST') {
    const type = str(body.type, 20);
    if (!FOLLOWUP_TYPES.includes(type)) return fail(res, 400, 'Tipo de follow-up inválido.');
    const pkg = buildFollowupPackage(user, {
      type, saleId: str(body.saleId, 80), clientId: str(body.clientId, 80),
      messageKind: str(body.messageKind, 20), manualText: body.manualText,
      offer: body.offer, validUntil: body.validUntil,
      includePix: body.includePix === true,
      customAmountCents: body.customAmountCents != null || body.customAmount ? centsInput(body.customAmountCents != null ? body.customAmountCents : body.customAmount) : 0,
    }, today);
    if (pkg.error) return fail(res, pkg.status || 400, pkg.error);
    const channel = ['whatsapp', 'copiar', 'presencial', 'outro'].includes(str(body.channel, 20)) ? str(body.channel, 20) : 'whatsapp';
    const existing = db.followups.find((f) => f.userId === user.id && f.date === today
      && followupRecordKey(f) === followupRecordKey({ type, saleId: pkg.saleId, installmentN: pkg.installmentN, clientId: pkg.clientId }));
    if (existing && body.force !== true) {
      return sendJson(res, 409, { ok: false, code: 'FOLLOWUP_ALREADY_TODAY', error: 'Este follow-up já foi registrado hoje. Desfaça o registro ou confirme para registrar de novo.', followup: existing });
    }
    const record = {
      id: id(), userId: user.id, type, messageKind: pkg.messageKind, clientId: pkg.clientId, saleId: pkg.saleId,
      installmentN: pkg.installmentN, amountCents: pkg.amountCents, dueDate: pkg.dueDate,
      channel, date: today, createdAt: Date.now(),
    };
    db.followups.push(record);
    await saveDb();
    return sendJson(res, 201, { ok: true, followup: record });
  }
  const followupMatch = p.match(/^\/api\/followups\/([^/]+)$/);
  if (followupMatch && method === 'DELETE') {
    const record = db.followups.find((f) => f.id === followupMatch[1] && f.userId === user.id);
    if (!record) return fail(res, 404, 'Registro de follow-up não encontrado.');
    db.followups = db.followups.filter((f) => f.id !== record.id);
    await saveDb();
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/reports' && method === 'GET') {
    const from = parseDate(url.searchParams.get('from') || '2000-01-01') || '2000-01-01';
    const to = parseDate(url.searchParams.get('to') || '2999-12-31') || '2999-12-31';
    const payments = mine(db.payments).filter((pay) => !pay.voided && pay.date >= from && pay.date <= to);
    const sales = mine(db.sales).map((s) => enrichSale(s, today));
    const byClient = mine(db.clients).map((c) => {
      const cs = sales.filter((s) => s.clientId === c.id);
      return { clientId: c.id, name: c.name, neighborhood: c.neighborhood, debtCents: cs.reduce((a, s) => a + s.remainingCents, 0), overdueCents: cs.reduce((a, s) => a + s.overdueCents, 0) };
    }).filter((c) => c.debtCents > 0).sort((a, b) => b.overdueCents - a.overdueCents);
    return sendJson(res, 200, { ok: true, from, to, receivedCents: payments.reduce((a, pay) => a + pay.amountCents, 0), paymentsCount: payments.length, receivableCents: sales.reduce((a, s) => a + s.remainingCents, 0), overdueCents: sales.reduce((a, s) => a + s.overdueCents, 0), byClient });
  }
  if (p.startsWith('/api/export/') && method === 'GET') {
    const kind = p.split('/').pop().replace('.csv', '');
    const clientsById = new Map(mine(db.clients).map((c) => [c.id, c]));
    if (kind === 'clientes') {
      const rows = [['Nome', 'WhatsApp', 'Endereço', 'Número', 'Bairro', 'Referência', 'Onde trabalha', 'Observação']];
      for (const c of mine(db.clients)) rows.push([c.name, c.whatsapp, c.address, c.number, c.neighborhood, c.reference, c.workplace, c.note]);
      return sendCsv(res, 'prestanista-clientes.csv', rows);
    }
    if (kind === 'carnes') {
      const rows = [['Cliente', 'Objeto', 'Total', 'Entrada', 'Pago', 'Resta', 'Atrasado', 'Status', 'Frequência', 'Primeira parcela']];
      for (const s of mine(db.sales).map((x) => enrichSale(x, today))) rows.push([clientsById.get(s.clientId)?.name || '', s.item, brl(s.totalCents), brl(s.downPaymentCents), brl(s.paidCents), brl(s.remainingCents), brl(s.overdueCents), s.status, s.frequency, s.firstDueDate]);
      return sendCsv(res, 'prestanista-carnes.csv', rows);
    }
    if (kind === 'pagamentos') {
      const salesById = new Map(mine(db.sales).map((s) => [s.id, s]));
      const rows = [['Data', 'Cliente', 'Objeto', 'Valor', 'Forma', 'Observação', 'Estornado']];
      for (const pay of mine(db.payments).sort((a, b) => a.date.localeCompare(b.date))) {
        const s = salesById.get(pay.saleId);
        rows.push([pay.date, s ? (clientsById.get(s.clientId)?.name || '') : '', s?.item || '', brl(pay.amountCents), pay.method, pay.note, pay.voided ? 'sim' : 'não']);
      }
      return sendCsv(res, 'prestanista-pagamentos.csv', rows);
    }
    return fail(res, 404, 'Exportação não encontrada.');
  }

  return fail(res, 404, 'Rota não encontrada.');
}


// ---------- entrada serverless (Netlify Functions) ----------
// A mesma função api() acima atende o servidor local e a Netlify: nada de
// regra de negócio duplicada. Como o estado vive em variáveis do módulo,
// cada invocação serverless (1) entra numa fila local para não intercalar
// com outra invocação quente, (2) recarrega o estado do Neon, (3) executa a
// rota e (4) grava com a versão otimista. Se outra invocação gravou antes
// (conflito de versão), a requisição é reexecutada sobre o estado novo —
// a gravação é atômica e nenhuma resposta foi enviada ainda nesse ponto,
// então não há duplicação nem sobrescrita.
const { EventEmitter } = require('node:events');
let serverlessQueue = Promise.resolve();
let serverlessPool = null;
let serverlessPoolUrl = '';
function resetRuntimeState() {
  db = emptyDb();
  storage = null;
  storageReady = false;
  storageError = null;
  writeQueue = Promise.resolve();
  initPromise = null;
}
function captureResponse() {
  const chunks = [];
  const res = {
    statusCode: 200,
    headers: {},
    headersSent: false,
    ended: false,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headersSent = true;
      for (const [name, value] of Object.entries(headers)) this.headers[name] = value;
      return this;
    },
    end(chunk) {
      if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.ended = true;
    },
    result() {
      const headers = {};
      const multiValueHeaders = {};
      for (const [name, value] of Object.entries(this.headers)) {
        if (name.toLowerCase() === 'set-cookie') {
          multiValueHeaders['Set-Cookie'] = Array.isArray(value) ? value.map(String) : [String(value)];
        } else {
          headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
        }
      }
      return { statusCode: this.statusCode, headers, multiValueHeaders, body: Buffer.concat(chunks).toString('utf8') };
    },
  };
  return res;
}
function fakeRequest({ method, headers, body, ip }) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = headers;
  req.socket = { remoteAddress: ip || 'serverless' };
  req.destroy = () => {};
  req.sendBody = () => {
    const buf = body == null || body === '' ? null
      : Buffer.isBuffer(body) ? body
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    if (buf && buf.length) req.emit('data', buf);
    req.emit('end');
  };
  return req;
}
async function runServerlessOnce({ method, path: reqPath, query, headers, body, ip, pool, databaseUrl }) {
  const isHealth = reqPath === '/api/health';
  if (!pool && !databaseUrl) {
    // Na Netlify não existe disco: sem DATABASE_URL é erro de configuração,
    // nunca queda silenciosa para arquivo local.
    const payload = isHealth
      ? { ok: false, app: 'Prestanista', today: todayTZ(), database: { mode: 'postgres', status: 'error' }, error: 'DATABASE_URL não configurada na Netlify.' }
      : { ok: false, error: 'Banco de dados não configurado (DATABASE_URL ausente na Netlify).' };
    return { statusCode: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' }, multiValueHeaders: {}, body: JSON.stringify(payload) };
  }
  let poolToUse = pool;
  if (!poolToUse) {
    if (!serverlessPool || serverlessPoolUrl !== databaseUrl) {
      if (serverlessPool) { try { await serverlessPool.end(); } catch {} }
      // Serverless: 1 conexão, ociosa fecha rápido e não segura o processo.
      serverlessPool = createPostgresPool(databaseUrl, { max: 1, idleTimeoutMillis: 10000, allowExitOnIdle: true });
      serverlessPoolUrl = databaseUrl;
    }
    poolToUse = serverlessPool;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    resetRuntimeState();
    try {
      await initStorage({ pool: poolToUse, databaseUrl });
    } catch (e) {
      console.error('[erro] banco indisponível (serverless):', safeErrorMessage(e));
      const payload = isHealth
        ? { ok: false, app: 'Prestanista', today: todayTZ(), database: { mode: 'postgres', status: 'error' } }
        : { ok: false, error: 'Banco de dados indisponível no momento. Tente novamente em instantes.' };
      return { statusCode: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' }, multiValueHeaders: {}, body: JSON.stringify(payload) };
    }
    const url = new URL(reqPath + (query ? (query.startsWith('?') ? query : '?' + query) : ''), 'http://localhost');
    const req = fakeRequest({ method, headers, body, ip });
    const res = captureResponse();
    try {
      const pending = api(req, res, url);
      process.nextTick(() => req.sendBody());
      await pending;
      await writeQueue;
      return res.result();
    } catch (e) {
      if (e && e.code === 'PRESTANISTA_VERSION_CONFLICT' && !res.ended && attempt < 2) continue;
      if (e && e.code === 'PRESTANISTA_VERSION_CONFLICT') {
        return { statusCode: 409, headers: { 'Content-Type': 'application/json; charset=utf-8' }, multiValueHeaders: {}, body: JSON.stringify({ ok: false, error: 'Outra gravação aconteceu ao mesmo tempo. Tente novamente.' }) };
      }
      console.error('[erro] serverless:', safeErrorMessage(e));
      if (res.ended) return res.result();
      return { statusCode: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' }, multiValueHeaders: {}, body: JSON.stringify({ ok: false, error: 'Erro interno. Tente novamente.' }) };
    }
  }
  return { statusCode: 409, headers: { 'Content-Type': 'application/json; charset=utf-8' }, multiValueHeaders: {}, body: JSON.stringify({ ok: false, error: 'Outra gravação aconteceu ao mesmo tempo. Tente novamente.' }) };
}
function handleApiRequest(input = {}) {
  const normalized = {
    method: String(input.method || 'GET').toUpperCase(),
    path: String(input.path || '/api/health'),
    query: input.query || '',
    headers: Object.fromEntries(Object.entries(input.headers || {}).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)])),
    body: input.body,
    ip: input.ip,
    pool: input.pool || null,
    databaseUrl: input.databaseUrl != null ? String(input.databaseUrl).trim() : DATABASE_URL,
  };
  const run = () => runServerlessOnce(normalized);
  const result = serverlessQueue.then(run, run);
  serverlessQueue = result.catch(() => {});
  return result;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const allowed = ['/index.html', '/app.js', '/styles.css', '/manifest.webmanifest'];
  if (!allowed.includes(pathname)) { res.writeHead(404); return res.end('Não encontrado'); }
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Proibido'); }
  fs.readFile(file, (err, data) => {
    if (err) { // SPA fallback
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404); return res.end('Não encontrado'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(html);
      });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': pathname === '/index.html' ? 'no-cache' : 'public, max-age=3600' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'");
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end('Requisição inválida'); }
  try {
    if (!storageReady && url.pathname !== '/api/health') {
      // Só aceita tráfego depois de carregar o estado do banco.
      if (url.pathname.startsWith('/api/')) return fail(res, 503, 'Banco de dados indisponível no momento. Tente novamente em instantes.');
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' });
      return res.end('Prestanista iniciando. Tente novamente em instantes.');
    }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET') serveStatic(req, res, url);
    else { res.writeHead(405); res.end('Método não permitido'); }
  } catch (e) {
    console.error('[erro]', e);
    if (!res.headersSent) fail(res, 500, 'Erro interno. Tente novamente.');
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Prestanista escutando na porta ${PORT}; carregando banco (${DATABASE_URL ? 'Postgres/Neon' : 'arquivo JSON local'})...`));
  const start = () => initStorage()
    .then(({ mode, imported }) => console.log(`Prestanista pronto em http://localhost:${PORT} (banco: ${mode}${imported ? ', db.json local importado uma vez' : ''})`))
    .catch((e) => {
      console.error('[erro] banco indisponível, tentando de novo em 15s:', safeErrorMessage(e));
      setTimeout(start, 15000);
    });
  start();
}
module.exports = {
  server, todayTZ, dueDate, buildInstallments, moneyToCents,
  emptyDb, normalizeDb, normalizeDatabaseUrl, createPostgresStorage, createFileStorage, initStorage,
  createPostgresPool, handleApiRequest,
  TRIAL_DAYS, PLANS, newSubscription, ensureSubscription, subscriptionStatus, activateSubscription,
  FOLLOWUP_TYPES, FOLLOWUP_KINDS, followupTypeForDue, buildPixPayload, crc16Ccitt, pixQrSvg, normalizePixText,
};
