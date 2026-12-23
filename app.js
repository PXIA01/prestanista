'use strict';
const app = document.getElementById('app');
let state = null; // {user,today,clients,sales,payments}
let view = 'inicio';
let selectedSaleId = null;
let clientSearch = '', saleFilter = 'todos', chargeTab = null;
let clientScoreFilter = 'todos', clientScoreSort = 'nome', selectedClientId = null;
let followupData = null; // {leadDays, queues, followups}
let followupSel = null; // {type, saleId, clientId, clientName}
let followupPkg = null;
let followupForm = { kind: '', manualText: '', offer: '', validUntil: '', includePix: false, customAmount: '' };
let routeData = null;
let routeIncludeTomorrow = false;
let routeNeighborhood = '';
let routeSearch = '';
let authMode = 'login';
let checkoutState = { status: '', message: '', plan: '' };
let recoveryCodesOnce = null;
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (state) render();
});
window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; toast('Prestanista instalado! 🎉'); if (state) render(); });
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/service-worker.js').catch(() => {}));
}
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDate = (d) => d ? d.split('-').reverse().join('/') : '—';
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const digits = (v) => String(v || '').replace(/\D/g, '');
function waLink(phone, text) {
  let d = digits(phone);
  if (d && d.length <= 11) d = '55' + d;
  return 'https://wa.me/' + d + '?text=' + encodeURIComponent(text);
}
function toast(msg) {
  const t = document.getElementById('toast'); t.textContent = msg; t.className = 'show';
  setTimeout(() => { t.className = ''; }, 3200);
}
async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado. Tente novamente.');
  return data;
}
async function loadState() {
  state = await api('/api/state');
  try { followupData = await api('/api/followups'); } catch { followupData = null; }
  try { routeData = (await api('/api/route' + (routeIncludeTomorrow ? '?includeTomorrow=1' : ''))).route; } catch { routeData = null; }
  if (!chargeTab) chargeTab = state.user.settings.followupLeadDays === 1 ? '1dia' : '5dias';
}
const clientOf = (sale) => state.clients.find((c) => c.id === sale.clientId) || { name: 'Cliente removido', whatsapp: '' };
const saleOf = (id) => state.sales.find((s) => s.id === id);
const subscription = () => (state && (state.subscription || state.user.subscription)) || null;
const canWrite = () => { const sub = subscription(); return !sub || sub.status !== 'expired'; };
const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Boa_Vista' }) : '—';
const OWNER_WHATSAPP = '5592986001217';
function planWaLink(planLabel, priceLabel) {
  const email = state && state.user ? state.user.email : '';
  const text = `Olá, Deulen! Quero ativar o Prestanista no plano ${planLabel} (${priceLabel}). Meu e-mail de cadastro é ${email}. Como faço o pagamento?`;
  return 'https://wa.me/' + OWNER_WHATSAPP + '?text=' + encodeURIComponent(text);
}
function subscriptionBanner() {
  const sub = subscription(); if (!sub) return '';
  if (sub.status === 'trial') return `<section class="card" style="border-color:#86c79a;background:#f0fdf4"><strong>🎁 Teste gratuito:</strong> restam <strong>${sub.daysRemaining} dia(s)</strong> — uso completo até ${fmtDateTime(sub.trialEndsAt)}. Depois, R$ 19,90/mês ou R$ 149,90/ano. <button class="btn secondary smallbtn" type="button" data-go="planos">Ver planos</button></section>`;
  if (sub.status === 'active') return `<section class="card" style="border-color:#86c79a;background:#f0fdf4"><strong>✅ Plano ${esc(sub.plan || '')} ativo</strong> até ${fmtDateTime(sub.currentEndsAt)} (${sub.daysRemaining} dia(s) restantes). <button class="btn secondary smallbtn" type="button" data-go="planos">Ver planos</button></section>`;
  return `<section class="card" style="border-color:#fca5a5;background:#fef2f2"><strong>⏰ Teste gratuito encerrado.</strong> Seus clientes e carnês estão salvos: você pode consultar e exportar, mas cadastrar e registrar pagamentos só com plano ativo. <button class="btn smallbtn" type="button" data-go="planos">Ativar plano</button></section>`;
}

function chargeMessage(sale) {
  const c = clientOf(sale); const inst = sale.nextInstallment;
  const tpl = state.user.settings.messageTemplate || '';
  return tpl.replaceAll('{cliente}', c.name).replaceAll('{objeto}', sale.item)
    .replaceAll('{parcela}', inst ? String(inst.n) : '—')
    .replaceAll('{valor}', inst ? brl(inst.remainingCents) : brl(sale.remainingCents))
    .replaceAll('{vencimento}', inst ? fmtDate(inst.dueDate) : '—')
    .replaceAll('{saldo}', brl(sale.remainingCents))
    .replaceAll('{pix}', state.user.settings.pixKey || '(informe sua chave Pix nos Ajustes)');
}
function receiptText(sale, payment) {
  const c = clientOf(sale);
  return `RECIBO — ${state.user.settings.businessName}\nRecebi de ${c.name} o valor de ${brl(payment.amountCents)} (${payment.method}) em ${fmtDate(payment.date)}, referente a ${sale.item}.\nSaldo restante do carnê: ${brl(sale.remainingCents)}.\n${state.user.settings.ownerName}`;
}
function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = []; let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; }
    else line = test;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
  return y + lines.length * lineHeight;
}
async function receiptBlob(receipt) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 1350);
  grad.addColorStop(0, '#14532d'); grad.addColorStop(0.42, '#166534'); grad.addColorStop(0.43, '#ffffff'); grad.addColorStop(1, '#f4f7f4');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = '#bef264'; ctx.beginPath(); ctx.arc(930, 130, 170, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.font = '700 42px system-ui, Arial'; ctx.fillText('RECIBO DE PAGAMENTO', 70, 105);
  let y = 205; ctx.font = '800 72px system-ui, Arial';
  y = wrapCanvasText(ctx, receipt.businessName, 70, y, 900, 82, 2);
  ctx.font = '400 38px system-ui, Arial'; ctx.fillStyle = '#dcfce7';
  ctx.fillText('Responsável: ' + receipt.ownerName, 70, y + 25);
  ctx.fillStyle = '#17251b'; ctx.font = '400 40px system-ui, Arial';
  ctx.fillText('Recebi de', 70, 650);
  ctx.font = '800 58px system-ui, Arial';
  y = wrapCanvasText(ctx, receipt.clientName, 70, 725, 940, 68, 2);
  ctx.font = '400 40px system-ui, Arial'; ctx.fillStyle = '#46604d';
  y = wrapCanvasText(ctx, receipt.item, 70, y + 35, 940, 50, 2);
  ctx.fillStyle = '#14532d'; ctx.font = '800 104px system-ui, Arial';
  ctx.fillText(receipt.amountText, 70, y + 130);
  ctx.fillStyle = '#17251b'; ctx.font = '400 40px system-ui, Arial';
  let yy = y + 205;
  ctx.fillText(`${receipt.method} · ${receipt.dateText}`, 70, yy); yy += 78;
  ctx.strokeStyle = '#c8d8ca'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(70, yy - 38); ctx.lineTo(1010, yy - 38); ctx.stroke();
  const rows = [
    ['Total do carnê', receipt.totalText],
    ['Pago até agora', receipt.paidText],
    ['Saldo restante', receipt.remainingText],
    receipt.nextInstallment
      ? [`Próxima parcela ${receipt.nextInstallment.n}/${receipt.nextInstallment.count}`, `${receipt.nextInstallment.amountText} · ${receipt.nextInstallment.dueDateText}`]
      : ['Situação', 'Carnê quitado 🎉'],
  ];
  for (const [label, value] of rows) {
    ctx.fillStyle = '#5b6b5f'; ctx.font = '400 36px system-ui, Arial'; ctx.fillText(label, 70, yy);
    ctx.fillStyle = '#17251b'; ctx.font = '800 40px system-ui, Arial';
    const w = ctx.measureText(value).width; ctx.fillText(value, 1010 - w, yy);
    yy += 72;
  }
  ctx.fillStyle = '#5b6b5f'; ctx.font = '400 32px system-ui, Arial';
  ctx.fillText('Gerado pelo Prestanista · arante-softwere-prestanista-2.netlify.app', 70, 1285);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Não foi possível gerar o recibo.')), 'image/png'));
}
async function shareReceipt(paymentId) {
  try {
    const data = await api('/api/receipts/' + paymentId);
    const blob = await receiptBlob(data.receipt);
    const file = new File([blob], 'prestanista-recibo.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Recibo Prestanista', text: `Recibo de ${data.receipt.amountText} — ${data.receipt.businessName}` });
      toast('Recibo compartilhado!');
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'prestanista-recibo.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('Recibo baixado! Envie a imagem no WhatsApp.');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast(e.message || 'Não foi possível gerar o recibo.');
  }
}
function recoveryCodesBanner() {
  if (!recoveryCodesOnce || !recoveryCodesOnce.length) return '';
  return `<section class="card" style="border-color:#f59e0b;background:#fffbeb">
    <h2>🔐 Guarde seus códigos de recuperação</h2>
    <p>Estes códigos aparecem <strong>uma única vez</strong>. Guarde em lugar seguro (gerenciador de senhas ou papel guardado). Cada código funciona uma vez para criar nova senha se você esquecer a atual. Gerar novos códigos invalida estes.</p>
    <textarea id="recovery-codes-once" readonly style="min-height:170px;font-family:monospace">${esc(recoveryCodesOnce.join('\n'))}</textarea>
    <div class="row"><button class="btn" type="button" id="copy-recovery-codes">Copiar códigos</button>
    <button class="btn secondary" type="button" id="download-recovery-codes">Baixar arquivo</button>
    <button class="btn ghost" type="button" id="dismiss-recovery-codes">Já guardei</button></div>
  </section>`;
}
function installCard() {
  if (isStandalone()) return `<section class="card"><h2>📱 Aplicativo instalado</h2><p class="muted">Você já está usando o Prestanista como aplicativo neste aparelho.</p></section>`;
  const instructions = isIos()
    ? 'No iPhone/iPad: toque em <strong>Compartilhar</strong> no Safari e depois em <strong>Adicionar à Tela de Início</strong>.'
    : 'No Android: toque no menu <strong>⋮</strong> do Chrome e em <strong>Instalar aplicativo</strong> ou <strong>Adicionar à tela inicial</strong>.';
  return `<section class="card"><h2>📱 Instalar aplicativo</h2>
    <p>Instale o Prestanista na tela inicial para abrir rápido, em tela cheia, como aplicativo.</p>
    ${deferredInstallPrompt ? '<p><button class="btn" type="button" id="install-app">Instalar aplicativo</button></p>' : ''}
    <p class="small muted">${instructions}</p></section>`;
}
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg || 'Copiado!'); }
  catch { prompt('Copie o texto abaixo:', text); }
}

const FOLLOWUP_KIND_LABELS = { lembrete: '🔔 Lembrete', cobranca: '💰 Cobrança', promocao: '🎁 Promoção', manual: '✍️ Manual' };
function followupTypeForSale(sale) {
  if (!sale.nextInstallment) return 'retorno';
  const diff = Math.round((Date.parse(sale.nextInstallment.dueDate + 'T12:00:00Z') - Date.parse(state.today + 'T12:00:00Z')) / 86400e3);
  if (diff === 5) return '5dias';
  if (diff === 1) return '1dia';
  if (diff === 0) return 'hoje';
  if (diff < 0) return 'atraso';
  return 'geral';
}
function defaultKindFor(type) {
  return type === 'retorno' ? 'promocao' : (type === '5dias' || type === '1dia' || type === 'geral') ? 'lembrete' : 'cobranca';
}
async function generateFollowup() {
  const body = {
    type: followupSel.type, saleId: followupSel.saleId, clientId: followupSel.clientId,
    messageKind: followupForm.kind, manualText: followupForm.manualText,
    offer: followupForm.offer, validUntil: followupForm.validUntil,
    includePix: followupForm.includePix, customAmount: followupForm.customAmount,
  };
  const data = await api('/api/followups/generate', { method: 'POST', body: JSON.stringify(body) });
  followupPkg = data.followup;
  return followupPkg;
}
async function openFollowup(sel) {
  followupSel = sel;
  followupForm = { kind: defaultKindFor(sel.type), manualText: '', offer: '', validUntil: '', includePix: false, customAmount: '' };
  try { await generateFollowup(); render(); document.getElementById('followup-panel')?.scrollIntoView({ behavior: 'smooth' }); }
  catch (e) { toast(e.message); }
}
function followupPanel() {
  if (!followupSel || !followupPkg) return '';
  const pkg = followupPkg;
  const vars = ['cliente', 'objeto', 'parcela', 'valor', 'vencimento', 'saldo', 'pix', 'credor', 'responsavel', 'oferta', 'validade'];
  return `<section class="card" id="followup-panel" style="border-color:#16a34a">
    <h2>Follow-up — ${esc(pkg.clientName)}</h2>
    ${pkg.item ? `<p class="small muted">${esc(pkg.item)}${pkg.installmentN ? ' · parcela ' + pkg.installmentN : ''}${pkg.dueDate ? ' · vence ' + fmtDate(pkg.dueDate) : ''}${pkg.amountCents ? ' · ' + brl(pkg.amountCents) : ''}</p>` : ''}
    ${pkg.remindedToday ? '<p><span class="badge parcial">já lembrado hoje</span></p>' : ''}
    <label>Tipo de mensagem</label>
    <div class="tabs" style="grid-template-columns:repeat(4,1fr)">
      ${Object.entries(FOLLOWUP_KIND_LABELS).map(([k, label]) => `<button type="button" data-fu-kind="${k}" class="${followupForm.kind === k ? 'active' : ''}">${label}</button>`).join('')}
    </div>
    ${followupForm.kind === 'promocao' ? `
      <label>Oferta / novidade (opcional)</label>
      <input id="fu-offer" maxlength="300" placeholder="Ex.: chegou mercadoria nova, condições no crediário" value="${esc(followupForm.offer)}">
      <label>Válido até (opcional)</label>
      <input id="fu-valid" type="date" value="${esc(followupForm.validUntil)}">` : ''}
    ${followupForm.kind === 'manual' ? `
      <label>Seu texto (pode usar as variáveis)</label>
      <textarea id="fu-manual" maxlength="1500" placeholder="Olá, {cliente}! ...">${esc(followupForm.manualText)}</textarea>
      <div class="row" style="margin:6px 0">${vars.map((v) => `<button type="button" class="btn secondary smallbtn" data-fu-var="{${v}}">{${v}}</button>`).join('')}</div>` : ''}
    ${(followupForm.kind === 'promocao' || followupForm.kind === 'manual') ? `
      <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="fu-include-pix" style="width:auto;min-height:auto" ${followupForm.includePix ? 'checked' : ''}> Incluir Pix copia e cola + QR Code</label>
      <label>Valor do Pix (R$, se incluir)</label>
      <input id="fu-custom-amount" inputmode="decimal" placeholder="${pkg.amountCents ? (pkg.amountCents / 100).toFixed(2).replace('.', ',') : '0,00'}" value="${esc(followupForm.customAmount)}">` : ''}
    <p><button class="btn secondary" type="button" id="fu-regenerate">Gerar prévia</button></p>
    <label>Mensagem pronta (prévia final)</label>
    <textarea id="fu-message" readonly style="min-height:150px">${esc(pkg.message)}</textarea>
    ${pkg.missingPix ? `<div class="error">Sem chave Pix completa nos Ajustes (chave, responsável e cidade): a mensagem foi gerada sem QR Code. <button class="btn secondary smallbtn" type="button" data-go="ajustes">Preencher Ajustes</button></div>` : ''}
    ${pkg.qrSvg ? `<div class="qrbox">${pkg.qrSvg}<p class="small muted">QR Code Pix de ${brl(pkg.pixAmountCents)} — mostre, baixe ou envie junto com a mensagem.</p></div>` : ''}
    <div class="row">
      <button class="btn" type="button" id="fu-copy-message">Copiar mensagem completa</button>
      ${pkg.pixPayload ? '<button class="btn secondary" type="button" id="fu-copy-pix">Copiar Pix copia e cola</button>' : ''}
    </div>
    <div class="row" style="margin-top:10px">
      ${pkg.qrSvg ? '<button class="btn secondary" type="button" id="fu-download-qr">Baixar QR Code</button>' : ''}
      ${digits(pkg.clientWhatsapp) ? `<a class="btn" target="_blank" rel="noopener" id="fu-whatsapp" href="${esc(waLink(pkg.clientWhatsapp, pkg.message))}">Abrir WhatsApp</a>` : ''}
    </div>
    <div class="row" style="margin-top:10px">
      ${canWrite() && !pkg.remindedToday ? '<button class="btn ghost" type="button" id="fu-mark">Marcar como lembrado</button>' : ''}
      ${canWrite() && pkg.remindedToday && pkg.lastFollowupId ? `<button class="btn ghost" type="button" data-fu-undo="${pkg.lastFollowupId}">Desfazer registro de hoje</button>` : ''}
      <button class="btn ghost" type="button" id="fu-close">Fechar</button>
    </div>
    <p class="small muted">Nada é enviado automaticamente: você copia ou abre o WhatsApp e envia. A confirmação do Pix continua manual, ao registrar o pagamento.</p>
  </section>`;
}

// ---------------- telas ----------------
function renderAuth(error = '', notice = '') {
  if (authMode === 'forgot') {
    app.innerHTML = `<main class="auth"><section class="card">
      <h1>Prestanista</h1>
      <h2>Esqueci minha senha</h2>
      <p class="muted">Use um dos códigos de recuperação guardados ao criar a conta ou gerados nos Ajustes. Cada código funciona uma única vez.</p>
      ${error ? `<div class="error">${esc(error)}</div>` : ''}
      ${notice ? `<div class="card" style="background:#f0fdf4;border-color:#86c79a"><strong>${esc(notice)}</strong></div>` : ''}
      <form id="forgot-form">
        <label for="forgot-email">E-mail da conta</label>
        <input id="forgot-email" type="email" required maxlength="160" autocomplete="email" placeholder="voce@email.com">
        <label for="forgot-code">Código de recuperação</label>
        <input id="forgot-code" required maxlength="40" autocomplete="one-time-code" placeholder="XXXX-XXXX-XXXX" style="text-transform:uppercase">
        <label for="forgot-password">Nova senha</label>
        <input id="forgot-password" type="password" required minlength="8" autocomplete="new-password" placeholder="Mínimo de 8 caracteres">
        <p><button class="btn" type="submit">Redefinir senha</button></p>
      </form>
      <button class="btn ghost" type="button" data-auth="login">Voltar para entrar</button>
      <p class="small muted">Sem código guardado? Chame o suporte no WhatsApp (92) 98600-1217. Por segurança, a recuperação automática é só com código.</p>
    </section></main>`;
    app.querySelectorAll('[data-auth]').forEach((b) => b.onclick = () => { authMode = b.dataset.auth; renderAuth(); });
    document.getElementById('forgot-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const data = await api('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({
          email: document.getElementById('forgot-email').value,
          code: document.getElementById('forgot-code').value,
          newPassword: document.getElementById('forgot-password').value,
        }) });
        authMode = 'login'; renderAuth('', data.message || 'Senha redefinida. Faça login com a nova senha.');
      } catch (err) { renderAuth(err.message); }
    };
    return;
  }
  app.innerHTML = `<main class="auth"><section class="card">
    <h1>Prestanista</h1>
    <p class="muted">O carnê digital de quem vende no crediário. Clientes, parcelas, pagamentos e cobranças — sem cartão de papel e sem bagunça.</p>
    <p><span class="badge">7 dias grátis</span> <span class="small muted">uso completo, sem cartão. Depois: R$ 19,90/mês ou R$ 149,90/ano.</span></p>
    <div class="tabs">
      <button type="button" data-auth="login" class="${authMode === 'login' ? 'active' : ''}">Entrar</button>
      <button type="button" data-auth="register" class="${authMode === 'register' ? 'active' : ''}">Criar conta</button>
    </div>
    ${error ? `<div class="error">${esc(error)}</div>` : ''}
    ${notice ? `<div class="card" style="background:#f0fdf4;border-color:#86c79a"><strong>${esc(notice)}</strong></div>` : ''}
    <form id="auth-form">
      ${authMode === 'register' ? `
      <label for="businessName">Nome do crediário / negócio</label>
      <input id="businessName" required maxlength="120" placeholder="Ex.: Crediário Eduardo" autocomplete="organization">
      <label for="ownerName">Seu nome (responsável)</label>
      <input id="ownerName" required maxlength="120" placeholder="Seu nome completo" autocomplete="name">` : ''}
      <label for="email">E-mail</label>
      <input id="email" type="email" required maxlength="160" placeholder="voce@email.com" autocomplete="email">
      <label for="password">Senha</label>
      <input id="password" type="password" required minlength="8" placeholder="Mínimo de 8 caracteres" autocomplete="${authMode === 'register' ? 'new-password' : 'current-password'}">
      <p><button class="btn" type="submit">${authMode === 'register' ? 'Começar 7 dias grátis' : 'Entrar no Prestanista'}</button></p>
      <p class="small muted">Cada conta vê somente os próprios clientes e carnês. Ao criar a conta, você recebe códigos de recuperação para guardar em lugar seguro.</p>
    </form>
    ${authMode === 'login' ? '<button class="btn ghost" type="button" data-auth="forgot">Esqueci minha senha</button>' : ''}
    </section></main>`;
  app.querySelectorAll('[data-auth]').forEach((b) => b.onclick = () => { authMode = b.dataset.auth; renderAuth(); });
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = { email: document.getElementById('email').value, password: document.getElementById('password').value };
    if (authMode === 'register') {
      body.businessName = document.getElementById('businessName').value;
      body.ownerName = document.getElementById('ownerName').value;
    }
    try {
      const data = await api('/api/auth/' + authMode, { method: 'POST', body: JSON.stringify(body) });
      if (Array.isArray(data.recoveryCodes) && data.recoveryCodes.length) recoveryCodesOnce = data.recoveryCodes;
      await loadState(); view = 'inicio'; render();
      toast(authMode === 'register' ? 'Conta criada. Bem-vindo ao Prestanista!' : 'Bem-vindo de volta!');
    } catch (err) { renderAuth(err.message); }
  };
}

function header() {
  return `<header class="top"><h1>Prestanista</h1><p>${esc(state.user.settings.businessName)} · ${esc(state.user.settings.ownerName)}</p></header>`;
}
function nav() {
  const items = [['inicio', '🏠', 'Início'], ['clientes', '👥', 'Clientes'], ['cobrancas', '📣', 'Cobranças'], ['rota', '🗺️', 'Rota'], ['relatorios', '📊', 'Relatórios'], ['planos', '💎', 'Planos'], ['ajustes', '⚙️', 'Ajustes']];
  return `<nav class="nav">${items.map(([v, icon, label]) => `<button type="button" data-view="${v}" class="${view === v ? 'active' : ''}"><span>${icon}</span>${label}</button>`).join('')}</nav>`;
}

const scoreClass = (score) => !score ? 'score-novo' : 'score-' + String(score.band || 'Novo').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function scoreBadge(score) {
  if (!score) return '<span class="badge score-novo">Novo, sem histórico</span>';
  const icon = { Excelente: '⭐', Bom: '✅', 'Atenção': '⚠️', Risco: '🔴', Novo: '🆕' }[score.band] || '•';
  return `<span class="badge ${scoreClass(score)}" title="${esc(score.summary || '')}">${icon} ${esc(score.label)}</span>`;
}
function scoreDetails(score) {
  if (!score) return '<p class="small muted">Novo, sem histórico nesta conta.</p>';
  const sug = score.suggestion || {};
  return `<div class="scorebox ${scoreClass(score)}">
    <div>${scoreBadge(score)} <strong>Score de bom pagador</strong></div>
    <ul>${(score.factors || []).map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
    <p class="small"><strong>Sugestão para nova venda:</strong> ${sug.suggestedLimitCents == null ? 'começar pequeno, sem limite calculado' : 'limite sugerido de ' + brl(sug.suggestedLimitCents)} · entrada sugerida de ${esc(sug.suggestedDownPaymentPercent)}%. ${esc(sug.text || '')}</p>
    <p class="small muted">${esc(sug.disclaimer || 'Sugestão pelo histórico nesta conta, não é análise de crédito oficial.')}</p>
  </div>`;
}
function scoreSuggestionFields(client) {
  const score = client && client.clientScore;
  if (!score) return '<p class="small muted" id="sf-score">Escolha o cliente para ver o score e a sugestão de limite/entrada.</p>';
  const sug = score.suggestion || {};
  return `<div id="sf-score">${scoreDetails(score)}
    <div class="row"><span><label>Limite sugerido (R$, editável)</label><input id="sf-suggested-limit" inputmode="decimal" value="${sug.suggestedLimitCents == null ? '' : (sug.suggestedLimitCents / 100).toFixed(2).replace('.', ',')}" placeholder="opcional"></span>
    <span><label>Entrada sugerida (%, editável)</label><input id="sf-suggested-down-percent" type="number" min="0" max="100" value="${esc(sug.suggestedDownPaymentPercent)}"></span></div>
    <p class="small muted">É só sugestão pelo histórico: você pode editar, ignorar e vender mesmo assim. Nada é bloqueado automaticamente.</p></div>`;
}

function saleCard(sale) {
  const c = clientOf(sale);
  const pct = sale.totalCents ? Math.min(100, Math.round(((sale.downPaymentCents + sale.paidCents) / sale.totalCents) * 100)) : 0;
  return `<article class="item"><h3>${esc(c.name)} ${scoreBadge(c.clientScore)} ${sale.example ? '<span class="badge">exemplo</span>' : ''}</h3>
    <div>${esc(sale.item)} · <span class="badge ${esc(sale.status.replace(' ', ''))}">${esc(sale.status)}</span></div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <div class="row"><span>Total<br><span class="money">${brl(sale.totalCents)}</span></span>
    <span>Pago<br><span class="money">${brl(sale.downPaymentCents + sale.paidCents)}</span></span>
    <span>Resta<br><span class="money">${brl(sale.remainingCents)}</span></span></div>
    ${sale.nextInstallment ? `<p class="small muted">Próxima parcela ${sale.nextInstallment.n}: ${brl(sale.nextInstallment.remainingCents)} · vence ${fmtDate(sale.nextInstallment.dueDate)}</p>` : '<p class="small muted">Carnê quitado 🎉</p>'}
    <div class="row"><button class="btn secondary" type="button" data-open-sale="${sale.id}">Abrir carnê</button>
    ${sale.remainingCents > 0 ? `<button class="btn" type="button" data-followup-sale="${sale.id}">Follow-up</button>` : ''}</div></article>`;
}
function dueSales(filterFn) {
  return state.sales.filter((s) => s.remainingCents > 0 && s.nextInstallment && filterFn(s.nextInstallment));
}

function viewInicio() {
  const today = state.today;
  const month = today.slice(0, 7);
  const receivedToday = state.payments.filter((p) => !p.voided && p.date === today).reduce((a, p) => a + p.amountCents, 0);
  const receivedMonth = state.payments.filter((p) => !p.voided && p.date.startsWith(month)).reduce((a, p) => a + p.amountCents, 0);
  const receivable = state.sales.reduce((a, s) => a + s.remainingCents, 0);
  const overdue = state.sales.reduce((a, s) => a + s.overdueCents, 0);
  const dueToday = dueSales((i) => i.dueDate === today);
  const upcoming = dueSales((i) => i.dueDate > today && i.dueDate <= addDays(today, 7))
    .sort((a, b) => a.nextInstallment.dueDate.localeCompare(b.nextInstallment.dueDate));
  const empty = state.clients.length === 0;
  return `<div class="grid">
    <section class="card"><div class="label">Recebido hoje</div><div class="big">${brl(receivedToday)}</div></section>
    <section class="card"><div class="label">Recebido no mês</div><div class="big">${brl(receivedMonth)}</div></section>
    <section class="card"><div class="label">A receber</div><div class="big">${brl(receivable)}</div></section>
    <section class="card"><div class="label">Atrasado</div><div class="big" style="color:${overdue ? '#b91c1c' : 'inherit'}">${brl(overdue)}</div></section>
  </div>
  ${empty ? `<section class="card empty"><h2>Comece por aqui</h2>
    <p>Cadastre seu primeiro cliente e a primeira venda, ou carregue dados de exemplo para conhecer o Prestanista.</p>
    ${canWrite() ? `<p><button class="btn" type="button" data-go="clientes">Cadastrar cliente</button></p>
    <button class="btn ghost" type="button" id="load-examples">Carregar dados de exemplo</button>` : '<p>Ative um plano para começar a cadastrar.</p><button class="btn" type="button" data-go="planos">Ver planos</button>'}</section>` : ''}
  <section class="card"><h2>Cobranças de hoje (${fmtDate(today)})</h2>
    ${dueToday.length ? dueToday.map(saleCard).join('') : '<p class="muted">Nenhuma parcela vencendo hoje.</p>'}</section>
  <section class="card"><h2>Próximos 7 dias</h2>
    ${upcoming.length ? upcoming.map(saleCard).join('') : '<p class="muted">Nada vencendo nos próximos 7 dias.</p>'}</section>
  <section class="card"><h2>Todos os carnês</h2>
    <div class="row" style="margin-bottom:8px">${['todos', 'em dia', 'atrasado', 'quitado'].map((f) => `<button type="button" class="btn ${saleFilter === f ? '' : 'secondary'} smallbtn" data-filter="${f}">${f}</button>`).join('')}</div>
    ${state.sales.filter((s) => saleFilter === 'todos' || s.status === saleFilter).map(saleCard).join('') || '<p class="muted">Nenhum carnê neste filtro.</p>'}
  </section>`;
}

function viewClientes() {
  const q = clientSearch.toLowerCase();
  let list = state.clients.filter((c) => (!q || [c.name, c.whatsapp, c.neighborhood].join(' ').toLowerCase().includes(q))
    && (clientScoreFilter === 'todos' || (c.clientScore && c.clientScore.band === clientScoreFilter)));
  list = list.slice().sort((a, b) => {
    const sa = a.clientScore && a.clientScore.score, sb = b.clientScore && b.clientScore.score;
    if (clientScoreSort === 'maior') return (sb == null ? -1 : sb) - (sa == null ? -1 : sa) || a.name.localeCompare(b.name, 'pt-BR');
    if (clientScoreSort === 'menor') return (sa == null ? 101 : sa) - (sb == null ? 101 : sb) || a.name.localeCompare(b.name, 'pt-BR');
    return a.name.localeCompare(b.name, 'pt-BR');
  });
  return `<section class="card"><h2>Clientes</h2>
    <p class="small muted">Score de bom pagador calculado só do histórico nesta conta. Cliente novo aparece como “Novo, sem histórico”, sem nota inventada.</p>
    <input class="search" id="client-search" type="search" placeholder="Buscar por nome, telefone ou bairro" value="${esc(clientSearch)}">
    <div class="row"><span><label>Filtrar por score</label><select id="client-score-filter">
      ${['todos', 'Excelente', 'Bom', 'Atenção', 'Risco', 'Novo'].map((f) => `<option value="${f}" ${clientScoreFilter === f ? 'selected' : ''}>${f === 'todos' ? 'Todas as faixas' : f}</option>`).join('')}
    </select></span><span><label>Ordenar</label><select id="client-score-sort">
      <option value="nome" ${clientScoreSort === 'nome' ? 'selected' : ''}>Nome</option>
      <option value="maior" ${clientScoreSort === 'maior' ? 'selected' : ''}>Maior score</option>
      <option value="menor" ${clientScoreSort === 'menor' ? 'selected' : ''}>Menor score</option>
    </select></span></div>
    ${list.map((c) => `<article class="item"><h3>${esc(c.name)} ${scoreBadge(c.clientScore)} ${c.example ? '<span class="badge">exemplo</span>' : ''}</h3>
      <div class="small muted">${esc(c.clientScore ? c.clientScore.summary : '')}</div>
      <div class="small muted">${esc(c.whatsapp || 'sem WhatsApp')} · ${esc(c.neighborhood || 'sem bairro')}</div>
      <div>Saldo devedor: <span class="money">${brl(c.debtCents)}</span>${c.overdueCents ? ` · <span style="color:#b91c1c">atrasado ${brl(c.overdueCents)}</span>` : ''}</div>
      <div class="row" style="margin-top:10px"><button class="btn secondary smallbtn" type="button" data-open-client="${c.id}">Ver ficha e score</button></div>
      ${canWrite() ? `<div class="row" style="margin-top:10px">
        <button class="btn smallbtn" type="button" data-new-sale="${c.id}">Nova venda</button>
        <button class="btn secondary smallbtn" type="button" data-edit-client="${c.id}">Editar</button>
        <button class="btn ghost smallbtn" type="button" data-del-client="${c.id}">Apagar</button>
      </div>` : ''}</article>`).join('') || '<p class="muted">Nenhum cliente encontrado.</p>'}
    </section>
    ${canWrite() ? `<section class="card"><h2 id="client-form-title">Novo cliente</h2>` : `<section class="card"><h2>Modo leitura</h2><p class="muted">Teste encerrado: consulta liberada, cadastro bloqueado até ativar um plano.</p><button class="btn" type="button" data-go="planos">Ver planos</button></section><section class="card" hidden><h2 id="client-form-title">Novo cliente</h2>`}<form id="client-form">
      <input type="hidden" id="cf-id">
      <label>Nome *</label><input id="cf-name" required maxlength="120" placeholder="Nome do cliente">
      <label>WhatsApp</label><input id="cf-whatsapp" maxlength="30" inputmode="tel" placeholder="(92) 9 9999-9999">
      <div class="row"><span><label>Rua / endereço</label><input id="cf-address" maxlength="160"></span>
      <span style="flex:.45"><label>Número</label><input id="cf-number" maxlength="20"></span></div>
      <label>Bairro</label><input id="cf-neighborhood" maxlength="80">
      <label>Ponto de referência</label><input id="cf-reference" maxlength="160">
      <label>Onde trabalha</label><input id="cf-workplace" maxlength="120">
      <label>Observação</label><textarea id="cf-note" maxlength="500"></textarea>
      <p><button class="btn" type="submit">Salvar cliente</button></p>
    </form></section>`;
}


function viewCliente(client) {
  const sales = state.sales.filter((sale) => sale.clientId === client.id);
  return `<section class="card"><h2>${esc(client.name)} ${scoreBadge(client.clientScore)}</h2>
    <p class="small muted">${esc(client.whatsapp || 'sem WhatsApp')} · ${esc([client.address, client.number, client.neighborhood].filter(Boolean).join(', ') || 'sem endereço')}</p>
    ${scoreDetails(client.clientScore)}
    <p>Saldo devedor: <span class="money">${brl(client.debtCents)}</span>${client.overdueCents ? ` · <span style="color:#b91c1c">atrasado ${brl(client.overdueCents)}</span>` : ''}</p>
    <div class="row"><button class="btn ghost" type="button" data-go="clientes">Voltar aos clientes</button>
    ${canWrite() ? `<button class="btn" type="button" data-new-sale="${client.id}">Nova venda para este cliente</button>` : ''}</div>
  </section>
  <section class="card"><h2>Carnês deste cliente</h2>
    ${sales.map(saleCard).join('') || '<p class="muted">Nenhum carnê ainda.</p>'}
  </section>`;
}

function viewNovaVenda(preselectedClientId) {
  return `<section class="card"><h2>Nova venda / carnê</h2><form id="sale-form">
    <label>Cliente *</label><select id="sf-client" required>
      <option value="">Escolha o cliente</option>
      ${state.clients.map((c) => `<option value="${c.id}" ${c.id === preselectedClientId ? 'selected' : ''}>${esc(c.name)} — ${esc(c.clientScore ? c.clientScore.label : 'Novo, sem histórico')}</option>`).join('')}
    </select>
    <div id="sf-score-wrap">${scoreSuggestionFields(state.clients.find((c) => c.id === preselectedClientId))}</div>
    <label>Objeto vendido *</label><input id="sf-item" required maxlength="160" placeholder="Ex.: 1 espelho, geladeira, sofá">
    <div class="row"><span><label>Valor total (R$) *</label><input id="sf-total" required inputmode="decimal" placeholder="550,00"></span>
    <span><label>Entrada (R$)</label><input id="sf-down" inputmode="decimal" placeholder="0,00"></span></div>
    <div class="row"><span><label>Nº de parcelas *</label><input id="sf-count" type="number" min="1" max="120" value="5" required></span>
    <span><label>Parcela (R$, opcional)</label><input id="sf-installment" inputmode="decimal" placeholder="calcula sozinho"></span></div>
    <label>Frequência</label><select id="sf-frequency">
      <option value="semanal">Semanal (a cada 7 dias)</option>
      <option value="quinzenal">Quinzenal (a cada 15 dias)</option>
      <option value="mensal" selected>Mensal (todo mês)</option></select>
    <label>Data da primeira parcela *</label><input id="sf-first" type="date" required value="${addDays(state.today, 30)}">
    <label>Observação</label><textarea id="sf-note" maxlength="500"></textarea>
    <p class="small muted" id="sf-preview"></p>
    <p><button class="btn" type="submit">Criar carnê</button></p>
    <button class="btn ghost" type="button" data-go="inicio">Voltar</button>
  </form></section>`;
}

function viewCarne(sale) {
  const c = clientOf(sale);
  const pct = sale.totalCents ? Math.min(100, Math.round(((sale.downPaymentCents + sale.paidCents) / sale.totalCents) * 100)) : 0;
  const msg = chargeMessage(sale);
  return `<section class="card"><h2>${esc(c.name)} ${scoreBadge(c.clientScore)}</h2>${scoreDetails(c.clientScore)}
    <p>${esc(sale.item)} · ${esc(sale.frequency)} · <span class="badge ${esc(sale.status.replace(' ', ''))}">${esc(sale.status)}</span> ${sale.example ? '<span class="badge">exemplo</span>' : ''}</p>
    <p class="small muted">${esc(c.whatsapp || '')} ${c.address ? '· ' + esc(c.address) + ', ' + esc(c.number) : ''} ${c.neighborhood ? '· ' + esc(c.neighborhood) : ''}</p>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <table><tr><th>Total</th><th>Entrada</th><th>Pago</th><th>Resta</th></tr>
    <tr><td class="money">${brl(sale.totalCents)}</td><td class="money">${brl(sale.downPaymentCents)}</td>
    <td class="money">${brl(sale.paidCents)}</td><td class="money">${brl(sale.remainingCents)}</td></tr></table>
    ${sale.note ? `<p class="small muted">${esc(sale.note)}</p>` : ''}
  </section>
  <section class="card"><h2>Parcelas</h2><table>
    <tr><th>Nº</th><th>Vencimento</th><th>Valor</th><th>Pago</th><th>Resta</th><th>Status</th></tr>
    ${sale.installments.map((i) => `<tr><td>${i.n}</td><td>${fmtDate(i.dueDate)}</td><td class="money">${brl(i.amountCents)}</td>
      <td class="money">${brl(i.paidCents)}</td><td class="money">${brl(i.remainingCents)}</td>
      <td><span class="badge ${esc(i.status)}">${esc(i.status)}</span></td></tr>`).join('')}
  </table></section>
  ${sale.remainingCents > 0 && canWrite() ? `<section class="card"><h2>Registrar pagamento</h2><form id="pay-form">
    <div class="row"><span><label>Valor recebido (R$) *</label>
      <input id="pf-amount" required inputmode="decimal" value="${sale.nextInstallment ? (sale.nextInstallment.remainingCents / 100).toFixed(2).replace('.', ',') : ''}"></span>
      <span><label>Data</label><input id="pf-date" type="date" value="${state.today}"></span></div>
    <label>Forma</label><select id="pf-method"><option>Pix</option><option>Dinheiro</option><option>Cartão</option><option>Transferência</option></select>
    <label>Observação</label><input id="pf-note" maxlength="300" placeholder="Opcional">
    <p class="small muted">Pode pagar parcial ou mais que a parcela: o valor abate as parcelas seguintes automaticamente.</p>
    <p><button class="btn" type="submit">Confirmar pagamento</button></p></form></section>
  <section class="card"><h2>Cobrar no WhatsApp</h2><p><button class="btn" type="button" data-followup-sale="${sale.id}">Follow-up com Pix + QR Code</button></p>
    <textarea id="charge-msg" readonly>${esc(msg)}</textarea>
    <p class="row"><button class="btn secondary" type="button" id="copy-charge">Copiar mensagem</button>
    ${digits(c.whatsapp) ? `<a class="btn" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp, msg))}">Abrir conversa</a>` : ''}</p>
    <p class="small muted">O Prestanista só monta a mensagem. Quem envia é você.</p></section>` : sale.remainingCents > 0 ? `<section class="card"><h2>Modo leitura</h2><p class="muted">Teste encerrado: registrar pagamento só com plano ativo. Você pode copiar a cobrança e exportar seus dados.</p><p><button class="btn" type="button" data-go="planos">Ativar plano</button></p><textarea id="charge-msg" readonly>${esc(msg)}</textarea><p class="row"><button class="btn secondary" type="button" id="copy-charge">Copiar mensagem</button>${digits(c.whatsapp) ? `<a class="btn" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp, msg))}">Abrir conversa</a>` : ''}</p></section>` : '<section class="card"><h2>Carnê quitado 🎉</h2><p class="muted">Nada mais a cobrar deste carnê.</p></section>'}
  <section class="card"><h2>Pagamentos</h2>
    ${sale.payments.length ? sale.payments.slice().reverse().map((p) => `<article class="item">
      <strong>${brl(p.amountCents)}</strong> · ${esc(p.method)} · ${fmtDate(p.date)} ${p.note ? '· ' + esc(p.note) : ''}
      <div class="row" style="margin-top:8px">
        <button class="btn smallbtn" type="button" data-receipt-image="${p.id}">Recibo imagem</button>
        <button class="btn secondary smallbtn" type="button" data-receipt="${p.id}">Copiar texto</button>
        ${canWrite() ? `<button class="btn ghost smallbtn" type="button" data-void="${p.id}">Estornar</button>` : ''}
      </div></article>`).join('') : '<p class="muted">Nenhum pagamento ainda.</p>'}
    ${state.payments.filter((p) => p.saleId === sale.id && p.voided).map((p) => `<p class="small muted"><s>${brl(p.amountCents)} · ${fmtDate(p.date)}</s> (estornado)</p>`).join('')}
  </section>
  <section class="card"><button class="btn ghost" type="button" data-go="inicio">Voltar</button>
  ${canWrite() ? '<p><button class="btn danger" type="button" id="del-sale">Apagar este carnê</button></p>' : ''}</section>`;
}

function viewCobrancas() {
  const queues = followupData ? followupData.queues : { '5dias': [], '1dia': [], hoje: [], atraso: [], retorno: [] };
  const tabs = [['5dias', 'Em 5 dias'], ['1dia', 'Amanhã'], ['hoje', 'Hoje'], ['atraso', 'Atrasados'], ['retorno', 'Clientes antigos']];
  if (!tabs.some(([k]) => k === chargeTab)) chargeTab = '5dias';
  const list = queues[chargeTab] || [];
  const lead = state.user.settings.followupLeadDays;
  return `${followupPanel()}<section class="card"><h2>Follow-up e cobranças</h2>
    <p class="small muted">Lembrete padrão: <strong>${lead === 1 ? '1 dia antes' : '5 dias antes'}</strong> do vencimento (mude nos Ajustes). Toque em <strong>Follow-up</strong> para gerar mensagem, Pix copia e cola e QR Code prontos para copiar.</p>
    <div class="tabs" style="grid-template-columns:repeat(3,1fr)">
      ${tabs.map(([k, label]) => `<button type="button" data-charge="${k}" class="${chargeTab === k ? 'active' : ''}">${label} (${(queues[k] || []).length})</button>`).join('')}
    </div>
    ${list.map((item) => `<article class="item">
      <h3>${esc(item.clientName)} ${scoreBadge(item.clientScore)} ${item.remindedToday ? '<span class="badge parcial">já lembrado hoje</span>' : ''}</h3>
      <div class="small muted">${esc(item.clientScore ? item.clientScore.summary : '')}</div>
      ${item.type === 'retorno'
        ? `<div class="small muted">Sem saldo devedor · último movimento ${fmtDate(item.lastActivityDate)} (${item.idleDays} dias)${item.item ? ' · último objeto: ' + esc(item.item) : ''}</div>`
        : `<div>${esc(item.item || '')}</div>
           <div class="small muted">Parcela ${item.installmentN} de ${item.installmentsCount} · <strong>${brl(item.amountCents)}</strong> · vence ${fmtDate(item.dueDate)} · resta ${brl(item.remainingCents)}</div>`}
      ${item.lastFollowupAt && !item.remindedToday ? `<div class="small muted">Último follow-up: ${new Date(item.lastFollowupAt).toLocaleString('pt-BR', { timeZone: 'America/Boa_Vista' })}</div>` : ''}
      <div class="row" style="margin-top:10px">
        <button class="btn smallbtn" type="button" data-followup-item="${esc(item.type)}|${esc(item.saleId || '')}|${esc(item.clientId)}">Follow-up</button>
        ${item.saleId ? `<button class="btn ghost smallbtn" type="button" data-open-sale="${item.saleId}">Carnê</button>` : ''}
        ${canWrite() && item.remindedToday && item.lastFollowupId ? `<button class="btn ghost smallbtn" type="button" data-fu-undo="${item.lastFollowupId}">Desfazer</button>` : ''}
      </div></article>`).join('') || '<p class="muted">Nada nesta fila. 🎉</p>'}
  </section>`;
}


function routeStopCard(stop, groupKey, index, total) {
  const sale = saleOf(stop.saleId);
  const addr = [stop.address, stop.number].filter(Boolean).join(', ');
  const statusLabel = stop.status === 'atrasado' ? `atrasado ${stop.daysLate} dia(s)` : stop.status === 'amanha' ? 'vence amanhã' : 'vence hoje';
  const visitLabel = stop.visit ? ({ visitado: '✅ visitado', nao_estava: '🚪 não estava', prometeu: '🤝 prometeu pagar' }[stop.visit.status] || stop.visit.status) : '';
  const fuType = stop.status === 'atrasado' ? 'atraso' : stop.status === 'amanha' ? '1dia' : 'hoje';
  return `<article class="item" style="${stop.done ? 'opacity:.82;border-color:#86c79a' : ''}">
    <h3>${index + 1}. ${esc(stop.clientName)} ${scoreBadge(stop.clientScore)} ${stop.visit ? `<span class="badge parcial">${esc(visitLabel)}${stop.visit.promiseDate ? ' ' + fmtDate(stop.visit.promiseDate) : ''}</span>` : ''}</h3>
    <div>${esc(stop.item)} · parcela ${stop.installmentN}/${stop.installmentsCount}</div>
    <div class="small muted">${esc(stop.clientScore ? stop.clientScore.summary : '')}</div>
    <div class="small muted">${addr ? esc(addr) + ' · ' : ''}${esc(stop.neighborhood || 'sem bairro')}${stop.reference ? ' · ' + esc(stop.reference) : ''}</div>
    <div><span class="money">${brl(stop.amountCents)}</span> · ${statusLabel} · vence ${fmtDate(stop.dueDate)} · resta ${brl(stop.remainingCents)}</div>
    ${stop.visit && stop.visit.note ? `<div class="small muted">Obs.: ${esc(stop.visit.note)}</div>` : ''}
    <div class="row" style="margin-top:10px">
      ${stop.mapUrl ? `<a class="btn secondary smallbtn" target="_blank" rel="noopener" href="${esc(stop.mapUrl)}">🗺️ Mapa</a>` : ''}
      ${digits(stop.clientWhatsapp) && sale ? `<a class="btn secondary smallbtn" target="_blank" rel="noopener" href="${esc(waLink(stop.clientWhatsapp, chargeMessage(sale)))}">WhatsApp</a>` : ''}
      <button class="btn smallbtn" type="button" data-followup-item="${fuType}|${stop.saleId}|${stop.clientId}">Follow-up</button>
      <button class="btn ghost smallbtn" type="button" data-open-sale="${stop.saleId}">Carnê</button>
    </div>
    ${canWrite() ? `<div class="row" style="margin-top:8px">
      <button class="btn smallbtn" type="button" data-route-pay="${stop.saleId}" data-amount="${stop.amountCents}">💰 Receber</button>
      <button class="btn secondary smallbtn" type="button" data-route-visit="${stop.saleId}|visitado">Visitado</button>
      <button class="btn secondary smallbtn" type="button" data-route-visit="${stop.saleId}|nao_estava">Não estava</button>
      <button class="btn secondary smallbtn" type="button" data-route-visit="${stop.saleId}|prometeu">Prometeu</button>
      ${stop.visit ? `<button class="btn ghost smallbtn" type="button" data-route-undo="${stop.visit.id}">Desfazer visita</button>` : ''}
    </div>
    <div class="row" style="margin-top:8px">
      <button class="btn ghost smallbtn" type="button" data-route-move-stop="${esc(groupKey)}|${stop.saleId}|-1" ${index === 0 ? 'disabled' : ''}>↑ Subir parada</button>
      <button class="btn ghost smallbtn" type="button" data-route-move-stop="${esc(groupKey)}|${stop.saleId}|1" ${index === total - 1 ? 'disabled' : ''}>↓ Descer parada</button>
    </div>` : '<p class="small muted">Modo leitura: consultar, mapa, WhatsApp e exportar liberados; visita e pagamento só com plano ativo.</p>'}
  </article>`;
}
function viewRota() {
  const route = routeData;
  if (!route) return `<section class="card"><h2>🗺️ Rota do dia</h2><p class="muted">Não foi possível carregar a rota agora.</p><button class="btn" type="button" id="route-reload">Tentar de novo</button></section>`;
  const q = routeSearch.toLowerCase();
  const groups = route.groups
    .filter((g) => !routeNeighborhood || g.key === routeNeighborhood)
    .map((g) => ({ ...g, stops: g.stops.filter((s) => !q || [s.clientName, s.item, s.address, g.label].join(' ').toLowerCase().includes(q)) }))
    .filter((g) => g.stops.length);
  const pct = route.totals.sales ? Math.round((route.totals.done / route.totals.sales) * 100) : 0;
  const exportQs = routeIncludeTomorrow ? '?includeTomorrow=1' : '';
  return `${followupPanel()}<section class="card"><h2>🗺️ Rota do dia — ${fmtDate(route.date)}</h2>
    <p class="small muted">Hoje + atrasados${routeIncludeTomorrow ? ' + amanhã' : ''}, agrupados por bairro. Nada é enviado automaticamente: mapa, WhatsApp e follow-up abrem para você conferir.</p>
    <div class="grid">
      <div><div class="label">Paradas</div><div class="big">${route.totals.done}/${route.totals.sales}</div><div class="small muted">${route.totals.remaining} restante(s)</div></div>
      <div><div class="label">A receber na rota</div><div class="big">${brl(route.totals.totalCents)}</div><div class="small muted">${route.totals.clients} cliente(s)</div></div>
      <div><div class="label">Atrasado</div><div class="big" style="color:${route.totals.overdueCents ? '#b91c1c' : 'inherit'}">${brl(route.totals.overdueCents)}</div></div>
      <div><div class="label">Recebido na rota hoje</div><div class="big">${brl(route.totals.receivedTodayCents)}</div></div>
    </div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="route-tomorrow" style="width:auto;min-height:auto" ${routeIncludeTomorrow ? 'checked' : ''}> Incluir vencimentos de amanhã</label>
    <div class="row" style="margin-top:10px">
      <span><label>Bairro</label><select id="route-neighborhood"><option value="">Todos os bairros</option>
      ${route.groups.map((g) => `<option value="${esc(g.key)}" ${routeNeighborhood === g.key ? 'selected' : ''}>${esc(g.label)} (${g.sales})</option>`).join('')}</select></span>
      <span><label>Buscar na rota</label><input id="route-search" type="search" placeholder="Cliente, objeto ou rua" value="${esc(routeSearch)}"></span>
    </div>
    <p class="row" style="margin-top:12px">
      <a class="btn secondary" href="/api/route/export.txt${exportQs}">Baixar rota em texto</a>
      <a class="btn secondary" href="/api/route/export.pdf${exportQs}">Baixar rota em PDF</a>
      <button class="btn ghost" type="button" onclick="window.print()">Imprimir</button>
    </p>
    <p class="small muted">A rota exportada contém endereço e valores dos clientes: compartilhe só com quem trabalha com você.</p>
  </section>
  ${groups.map((g, gi) => `<section class="card"><h2>${esc(g.label)}</h2>
    <p class="small muted">${g.clients} cliente(s) · ${g.sales} carnê(s) · a receber <strong>${brl(g.totalCents)}</strong>${g.overdueCents ? ` · atrasado <strong style="color:#b91c1c">${brl(g.overdueCents)}</strong>` : ''} · ${g.done} feita(s)</p>
    ${canWrite() ? `<div class="row"><button class="btn ghost smallbtn" type="button" data-route-move-hood="${esc(g.key)}|-1" ${gi === 0 ? 'disabled' : ''}>↑ Subir bairro</button>
    <button class="btn ghost smallbtn" type="button" data-route-move-hood="${esc(g.key)}|1" ${gi === groups.length - 1 ? 'disabled' : ''}>↓ Descer bairro</button></div>` : ''}
    ${g.stops.map((s, i) => routeStopCard(s, g.key, i, g.stops.length)).join('')}
  </section>`).join('') || '<section class="card empty"><h2>Nenhuma parada na rota 🎉</h2><p>Nada vencendo hoje ou atrasado neste filtro.</p></section>'}`;
}
async function saveRouteOrder(neighborhoodOrder, stopOrder) {
  const data = await api('/api/route/order', { method: 'PUT', body: JSON.stringify({ neighborhoodOrder, stopOrder, includeTomorrow: routeIncludeTomorrow }) });
  routeData = data.route;
}
function currentRouteOrder() {
  return {
    neighborhoodOrder: routeData.groups.map((g) => g.key),
    stopOrder: Object.fromEntries(routeData.groups.map((g) => [g.key, g.stops.map((s) => s.saleId)])),
  };
}

function viewRelatorios() {
  const month = state.today.slice(0, 7);
  const scored = state.clients.filter((c) => c.clientScore && c.clientScore.score != null);
  const best = scored.slice().sort((a, b) => b.clientScore.score - a.clientScore.score).slice(0, 10);
  const risk = scored.filter((c) => ['Risco', 'Atenção'].includes(c.clientScore.band)).sort((a, b) => a.clientScore.score - b.clientScore.score).slice(0, 10);
  const rankingCard = `<section class="card"><h2>⭐ Score de bom pagador</h2>
    <p class="small muted">Ranking só do histórico nesta conta, sem dado externo. Não bloqueia venda: ajuda você a decidir limite e entrada.</p>
    <h3>Melhores pagadores</h3>
    ${best.map((c, i) => `<article class="item"><strong>${i + 1}. ${esc(c.name)}</strong> ${scoreBadge(c.clientScore)}<div class="small muted">${esc(c.clientScore.summary)}</div></article>`).join('') || '<p class="muted">Ainda sem cliente com histórico avaliado.</p>'}
    <h3>Clientes em risco/atenção</h3>
    ${risk.map((c, i) => `<article class="item"><strong>${i + 1}. ${esc(c.name)}</strong> ${scoreBadge(c.clientScore)}<div class="small muted">${esc(c.clientScore.summary)}</div></article>`).join('') || '<p class="muted">Nenhum cliente em risco/atenção. 🎉</p>'}
  </section>`;
  return `<section class="card"><h2>Relatórios</h2><form id="report-form">
    <div class="row"><span><label>De</label><input id="rf-from" type="date" value="${month}-01"></span>
    <span><label>Até</label><input id="rf-to" type="date" value="${state.today}"></span></div>
    <p><button class="btn" type="submit">Ver período</button></p></form>
    <div id="report-out"><p class="muted">Escolha o período para ver recebido, a receber e atrasados por cliente.</p></div>
  </section>
  ${rankingCard}
  <section class="card"><h2>Exportar e backup</h2>
    <p><a class="btn" href="/api/export/completo.xlsx">Baixar Excel completo (.xlsx)</a></p>
    <p class="row"><a class="btn secondary" href="/api/export/completo.pdf">PDF completo</a>
    <a class="btn secondary" href="/api/export/backup.json">Backup JSON</a></p>
    <p class="row"><a class="btn ghost" href="/api/export/clientes.csv">Clientes CSV</a>
    <a class="btn ghost" href="/api/export/carnes.csv">Carnês CSV</a></p>
    <p class="row"><a class="btn ghost" href="/api/export/parcelas.csv">Parcelas CSV</a>
    <a class="btn ghost" href="/api/export/pagamentos.csv">Pagamentos CSV</a>
    <a class="btn ghost" href="/api/export/resumo.csv">Resumo CSV</a></p>
    <p class="small muted">O Excel/PDF traz resumo, clientes com score/faixa/fatores, carnês, parcelas, pagamentos e rankings de melhores pagadores e risco. O backup JSON é a cópia completa da conta para restauração futura: guarde em lugar seguro, pois contém dados dos seus clientes. Exportar continua liberado mesmo com teste/plano vencido.</p></section>`;
}

function viewAjustes() {
  const s = state.user.settings;
  const hasExamples = state.clients.some((c) => c.example);
  return `<section class="card"><h2>Ajustes do crediário</h2><form id="settings-form">
    <label>Nome do crediário / negócio</label><input id="st-business" maxlength="120" value="${esc(s.businessName)}">
    <label>Responsável</label><input id="st-owner" maxlength="120" value="${esc(s.ownerName)}">
    <label>Seu WhatsApp</label><input id="st-whatsapp" maxlength="30" inputmode="tel" value="${esc(s.whatsapp)}" placeholder="(92) 9 9999-9999">
    <label>Chave Pix para cobrança</label><input id="st-pix" maxlength="160" value="${esc(s.pixKey)}" placeholder="CPF, telefone, e-mail ou chave aleatória">
    <label>Cidade do recebedor Pix (para o QR Code)</label><input id="st-pix-city" maxlength="60" value="${esc(s.pixCity || 'Manaus')}" placeholder="Manaus">
    <label>Cidade da rota do dia (para abrir o mapa)</label><input id="st-route-city" maxlength="60" value="${esc(s.routeCity || s.pixCity || 'Manaus')}" placeholder="Manaus">
    <label>Lembrete de follow-up padrão</label><select id="st-lead">
      <option value="5" ${Number(s.followupLeadDays) === 5 ? 'selected' : ''}>5 dias antes do vencimento</option>
      <option value="1" ${Number(s.followupLeadDays) === 1 ? 'selected' : ''}>1 dia antes do vencimento</option></select>
    <label>Mensagem padrão de cobrança</label><textarea id="st-message" maxlength="600">${esc(s.messageTemplate)}</textarea>
    <label>Follow-up: lembrete (antes do vencimento)</label><textarea id="st-fu-reminder" maxlength="800">${esc(s.followupReminderTemplate || '')}</textarea>
    <label>Follow-up: cobrança (hoje/atraso)</label><textarea id="st-fu-charge" maxlength="800">${esc(s.followupChargeTemplate || '')}</textarea>
    <label>Follow-up: promoção (clientes antigos/atuais)</label><textarea id="st-fu-promo" maxlength="800">${esc(s.followupPromoTemplate || '')}</textarea>
    <p class="small muted">Use {cliente}, {objeto}, {parcela}, {valor}, {vencimento}, {saldo}, {pix}, {credor}, {responsavel}, {oferta} e {validade} — o Prestanista troca pelos dados de cada carnê. Na mensagem manual você também pode digitar seu próprio texto com essas variáveis.</p>
    ${canWrite() ? '<p><button class="btn" type="submit">Salvar ajustes</button></p>' : '<p class="muted">Modo leitura: salvar ajustes só com plano ativo.</p>'}</form></section>
  ${subscriptionBanner()}
  ${installCard()}
  <section class="card"><h2>🔐 Códigos de recuperação de senha</h2>
    <p>Você tem <strong>${state.user.recoveryCodesRemaining ?? 0}</strong> código(s) válido(s)${state.user.recoveryCodesGeneratedAt ? ' · gerados em ' + fmtDateTime(state.user.recoveryCodesGeneratedAt) : ''}.</p>
    <p class="small muted">Se esquecer a senha, use um código na tela “Esqueci minha senha”. Gerar novos códigos mostra a lista uma única vez e invalida todos os antigos. Guarde em gerenciador de senhas ou papel em lugar seguro — nunca envie para clientes.</p>
    <form id="recovery-form">
      <label>Senha atual para gerar novos códigos</label>
      <input id="recovery-current-password" type="password" required autocomplete="current-password" placeholder="Sua senha atual">
      <p><button class="btn secondary" type="submit">Gerar novos códigos</button></p>
    </form>
  </section>
  <section class="card"><h2>Dados de exemplo</h2>
    ${hasExamples ? '<p>Os exemplos estão carregados (marcados como “exemplo”).</p><button class="btn danger" type="button" id="clear-examples">Apagar exemplos e começar do zero</button>'
      : '<p class="muted">Nenhum exemplo carregado. Sua conta está só com dados reais.</p><button class="btn secondary" type="button" id="load-examples">Carregar dados de exemplo</button>'}
  </section>
  <section class="card"><h2>Conta</h2>
    <p>${esc(state.user.email)}<br><span class="small muted">Recuperação de senha por códigos de uso único guardados por você. Não prometemos recuperação por e-mail nesta versão.</span></p>
    <button class="btn ghost" type="button" id="logout">Sair da conta</button></section>`;
}

function viewPlanos() {
  const sub = subscription();
  const statusText = !sub ? ''
    : sub.status === 'trial' ? `Você está no <strong>teste gratuito</strong>: restam <strong>${sub.daysRemaining} dia(s)</strong>, uso completo até <strong>${fmtDateTime(sub.trialEndsAt)}</strong>.`
    : sub.status === 'active' ? `Seu plano <strong>${esc(sub.plan || '')}</strong> está ativo até <strong>${fmtDateTime(sub.currentEndsAt)}</strong> (${sub.daysRemaining} dia(s) restantes). Renovar antes soma os dias, você não perde nada.`
    : 'Seu <strong>teste gratuito terminou</strong>. Seus dados estão salvos em modo leitura (consultar e exportar). Ative um plano para voltar a cadastrar clientes, vendas e pagamentos.';
  const checkoutMsg = checkoutState.message ? `<p class="card" style="border-color:${checkoutState.status === 'confirmed' ? '#86c79a' : checkoutState.status === 'error' ? '#fca5a5' : '#fcd34d'};background:${checkoutState.status === 'confirmed' ? '#f0fdf4' : checkoutState.status === 'error' ? '#fef2f2' : '#fffbeb'}"><strong>${esc(checkoutState.message)}</strong></p>` : '';
  return `<section class="card"><h2>Planos do Prestanista</h2>
    <p>${statusText}</p>
    ${checkoutMsg}
    <p class="small muted">Conta: ${esc(state.user.email)} · Teste iniciado em ${sub ? fmtDateTime(sub.trialStartedAt) : '—'} · fim do teste: ${sub ? fmtDateTime(sub.trialEndsAt) : '—'}</p>
  </section>
  <section class="card"><h2>🎁 Teste gratuito</h2>
    <div class="big">7 dias grátis</div>
    <p>Uso completo a partir do cadastro, sem cartão. Conheça o carnê digital com seus clientes de verdade.</p>
  </section>
  <section class="card"><h2>Mensal</h2>
    <div class="big">R$ 19,90<span class="small muted">/mês</span></div>
    <p>30 dias de uso completo. Ideal para começar sem compromisso longo.</p>
    <button class="btn" type="button" data-checkout="mensal" ${checkoutState.status === 'loading' ? 'disabled' : ''}>${checkoutState.status === 'loading' && checkoutState.plan === 'mensal' ? 'Abrindo checkout…' : 'Assinar mensal — R$ 19,90'}</button>
    <p class="small"><a target="_blank" rel="noopener" href="${esc(planWaLink('Mensal', 'R$ 19,90/mês'))}">Prefere ajuda? Chamar no WhatsApp</a></p>
  </section>
  <section class="card" style="border-color:#16a34a"><span class="badge">mais vantajoso</span><h2>Anual</h2>
    <div class="big">R$ 149,90<span class="small muted">/ano</span></div>
    <p>365 dias de uso completo: sai por <strong>R$ 12,49/mês</strong> e você economiza <strong>R$ 88,90</strong> no ano (12 × R$ 19,90 = R$ 238,80).</p>
    <button class="btn" type="button" data-checkout="anual" ${checkoutState.status === 'loading' ? 'disabled' : ''}>${checkoutState.status === 'loading' && checkoutState.plan === 'anual' ? 'Abrindo checkout…' : 'Assinar anual — R$ 149,90'}</button>
    <p class="small"><a target="_blank" rel="noopener" href="${esc(planWaLink('Anual', 'R$ 149,90/ano'))}">Prefere ajuda? Chamar no WhatsApp</a></p>
  </section>
  <section class="card"><h2>Como ativa?</h2>
    <p>Toque em <strong>Assinar</strong> para abrir o checkout seguro da <strong>InfinitePay</strong>. Pagamento confirmado ativa seu plano automaticamente nesta conta, e os dias somam ao que você ainda tiver de teste ou plano — nada se perde. Sem renovação automática escondida: venceu, você escolhe se renova.</p>
    <p class="small muted">Algum problema no checkout? Chame o Deulen no WhatsApp <strong>(92) 98600-1217</strong> como reserva.</p>
    <p class="small muted">Mesmo sem plano ativo, seus dados nunca são apagados: você continua podendo entrar, consultar e exportar em CSV.</p>
  </section>`;
}

function render() {
  if (!state) return renderAuth();
  let body = '';
  if (selectedSaleId && saleOf(selectedSaleId)) body = viewCarne(saleOf(selectedSaleId));
  else if (selectedClientId && state.clients.some((c) => c.id === selectedClientId)) body = viewCliente(state.clients.find((c) => c.id === selectedClientId));
  else if (view === 'inicio') body = viewInicio();
  else if (view === 'clientes') body = viewClientes();
  else if (view === 'nova-venda') body = canWrite() ? viewNovaVenda(window._preselectedClient) : viewPlanos();
  else if (view === 'cobrancas') body = viewCobrancas();
  else if (view === 'rota') body = viewRota();
  else if (view === 'relatorios') body = viewRelatorios();
  else if (view === 'planos') body = viewPlanos();
  else if (view === 'ajustes') body = viewAjustes();
  app.innerHTML = header() + `<main class="wrap">${recoveryCodesBanner()}${view === 'planos' ? '' : subscriptionBanner()}${body}</main>` + nav();
  bind();
  window.scrollTo(0, 0);
}
async function refresh(msg) { await loadState(); render(); if (msg) toast(msg); }

function bind() {
  app.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { view = b.dataset.view; selectedSaleId = null; selectedClientId = null; render(); });
  app.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => { view = b.dataset.go; selectedSaleId = null; selectedClientId = null; render(); });
  
  const routeTomorrow = document.getElementById('route-tomorrow');
  if (routeTomorrow) routeTomorrow.onchange = async () => {
    routeIncludeTomorrow = routeTomorrow.checked;
    try { routeData = (await api('/api/route' + (routeIncludeTomorrow ? '?includeTomorrow=1' : ''))).route; } catch (e) { toast(e.message); }
    render();
  };
  const routeHood = document.getElementById('route-neighborhood');
  if (routeHood) routeHood.onchange = () => { routeNeighborhood = routeHood.value; render(); };
  const routeSearchInput = document.getElementById('route-search');
  if (routeSearchInput) routeSearchInput.oninput = () => {
    routeSearch = routeSearchInput.value;
    const pos = routeSearchInput.selectionStart;
    render();
    const again = document.getElementById('route-search');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  };
  const routeReload = document.getElementById('route-reload');
  if (routeReload) routeReload.onclick = () => refresh('Rota atualizada!');
  app.querySelectorAll('[data-route-visit]').forEach((b) => b.onclick = async () => {
    const [saleId, status] = b.dataset.routeVisit.split('|');
    let promiseDate = null;
    if (status === 'prometeu') {
      promiseDate = prompt('Prometeu pagar em qual data? Use AAAA-MM-DD', addDays(state.today, 1));
      if (!promiseDate) return;
    }
    const note = prompt('Observação da visita (opcional):', '') || '';
    try {
      const data = await api('/api/route/visits', { method: 'POST', body: JSON.stringify({ saleId, status, promiseDate, note, includeTomorrow: routeIncludeTomorrow }) });
      routeData = data.route; render(); toast('Visita registrada na rota!');
    } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-route-undo]').forEach((b) => b.onclick = async () => {
    try {
      const data = await api('/api/route/visits/' + b.dataset.routeUndo + (routeIncludeTomorrow ? '?includeTomorrow=1' : ''), { method: 'DELETE' });
      routeData = data.route; render(); toast('Visita desfeita.');
    } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-route-pay]').forEach((b) => b.onclick = async () => {
    const suggested = (Number(b.dataset.amount) / 100).toFixed(2).replace('.', ',');
    const amount = prompt('Valor recebido agora (R$):', suggested);
    if (!amount) return;
    const method = prompt('Forma: Pix, Dinheiro, Cartão ou Transferência', 'Pix') || 'Pix';
    try {
      await api('/api/sales/' + b.dataset.routePay + '/payments', { method: 'POST', body: JSON.stringify({ amount, date: state.today, method, note: 'Recebido na rota do dia' }) });
      await loadState(); render(); toast('Pagamento registrado! Recibo no carnê.');
    } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-route-move-hood]').forEach((b) => b.onclick = async () => {
    const [key, dirRaw] = b.dataset.routeMoveHood.split('|'); const dir = Number(dirRaw);
    const order = currentRouteOrder(); const i = order.neighborhoodOrder.indexOf(key); const j = i + dir;
    if (i < 0 || j < 0 || j >= order.neighborhoodOrder.length) return;
    [order.neighborhoodOrder[i], order.neighborhoodOrder[j]] = [order.neighborhoodOrder[j], order.neighborhoodOrder[i]];
    try { await saveRouteOrder(order.neighborhoodOrder, order.stopOrder); render(); } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-route-move-stop]').forEach((b) => b.onclick = async () => {
    const [key, saleId, dirRaw] = b.dataset.routeMoveStop.split('|'); const dir = Number(dirRaw);
    const order = currentRouteOrder(); const list = order.stopOrder[key] || [];
    const i = list.indexOf(saleId); const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    try { await saveRouteOrder(order.neighborhoodOrder, order.stopOrder); render(); } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-checkout]').forEach((b) => b.onclick = async () => {
    const plan = b.dataset.checkout;
    checkoutState = { status: 'loading', message: 'Abrindo checkout seguro da InfinitePay…', plan };
    render();
    try {
      const data = await api('/api/checkout', { method: 'POST', body: JSON.stringify({ plan }) });
      if (!/^https:\/\//.test(data.checkoutUrl || '')) throw new Error('Checkout inválido. Tente de novo ou chame no WhatsApp.');
      window.location.href = data.checkoutUrl;
    } catch (e) {
      checkoutState = { status: 'error', message: e.message, plan };
      render(); toast(e.message);
    }
  });
  app.querySelectorAll('[data-open-sale]').forEach((b) => b.onclick = () => { selectedSaleId = b.dataset.openSale; selectedClientId = null; render(); });
  app.querySelectorAll('[data-open-client]').forEach((b) => b.onclick = () => { selectedClientId = b.dataset.openClient; selectedSaleId = null; view = 'clientes'; render(); });
  app.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { saleFilter = b.dataset.filter; render(); });
  app.querySelectorAll('[data-charge]').forEach((b) => b.onclick = () => { chargeTab = b.dataset.charge; render(); });
  app.querySelectorAll('[data-copy-charge]').forEach((b) => b.onclick = () => copyText(chargeMessage(saleOf(b.dataset.copyCharge)), 'Mensagem de cobrança copiada!'));

  app.querySelectorAll('[data-followup-sale]').forEach((b) => b.onclick = () => {
    const sale = saleOf(b.dataset.followupSale); if (!sale) return;
    view = 'cobrancas'; selectedSaleId = null;
    openFollowup({ type: followupTypeForSale(sale), saleId: sale.id, clientId: sale.clientId });
  });
  app.querySelectorAll('[data-followup-item]').forEach((b) => b.onclick = () => {
    const [type, saleId, clientId] = b.dataset.followupItem.split('|');
    openFollowup({ type, saleId: saleId || null, clientId });
  });
  app.querySelectorAll('[data-fu-kind]').forEach((b) => b.onclick = async () => {
    followupForm.kind = b.dataset.fuKind;
    if (followupForm.kind === 'manual' && !followupForm.manualText && followupPkg) {
      followupForm.manualText = followupPkg.message.split('\n\nPix copia e cola')[0];
    }
    try { await generateFollowup(); } catch (e) { if (followupForm.kind !== 'manual') toast(e.message); }
    render(); document.getElementById('followup-panel')?.scrollIntoView({ behavior: 'smooth' });
  });
  app.querySelectorAll('[data-fu-var]').forEach((b) => b.onclick = () => {
    const ta = document.getElementById('fu-manual'); if (!ta) return;
    const start = ta.selectionStart || ta.value.length;
    ta.value = ta.value.slice(0, start) + b.dataset.fuVar + ta.value.slice(ta.selectionEnd || start);
    followupForm.manualText = ta.value; ta.focus();
  });
  const fuRegenerate = document.getElementById('fu-regenerate');
  if (fuRegenerate) fuRegenerate.onclick = async () => {
    followupForm.offer = document.getElementById('fu-offer')?.value || followupForm.offer;
    followupForm.validUntil = document.getElementById('fu-valid')?.value || '';
    followupForm.manualText = document.getElementById('fu-manual')?.value || followupForm.manualText;
    followupForm.includePix = Boolean(document.getElementById('fu-include-pix')?.checked);
    followupForm.customAmount = document.getElementById('fu-custom-amount')?.value || '';
    try { await generateFollowup(); render(); toast('Prévia atualizada!'); document.getElementById('followup-panel')?.scrollIntoView({ behavior: 'smooth' }); }
    catch (e) { toast(e.message); }
  };
  const fuCopyMessage = document.getElementById('fu-copy-message');
  if (fuCopyMessage) fuCopyMessage.onclick = () => copyText(followupPkg.message, 'Mensagem completa copiada!');
  const fuCopyPix = document.getElementById('fu-copy-pix');
  if (fuCopyPix) fuCopyPix.onclick = () => copyText(followupPkg.pixPayload, 'Pix copia e cola copiado!');
  const fuDownloadQr = document.getElementById('fu-download-qr');
  if (fuDownloadQr) fuDownloadQr.onclick = () => {
    const blob = new Blob([followupPkg.qrSvg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'prestanista-pix-qr.svg';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('QR Code baixado!');
  };
  const fuMark = document.getElementById('fu-mark');
  if (fuMark) fuMark.onclick = async () => {
    try {
      await api('/api/followups', { method: 'POST', body: JSON.stringify({
        type: followupSel.type, saleId: followupSel.saleId, clientId: followupSel.clientId,
        messageKind: followupForm.kind, manualText: followupForm.manualText,
        offer: followupForm.offer, validUntil: followupForm.validUntil,
        includePix: followupForm.includePix, customAmount: followupForm.customAmount, channel: 'whatsapp',
      }) });
      await loadState(); await generateFollowup(); render(); toast('Follow-up registrado!');
    } catch (e) { toast(e.message); }
  };
  app.querySelectorAll('[data-fu-undo]').forEach((b) => b.onclick = async () => {
    try {
      await api('/api/followups/' + b.dataset.fuUndo, { method: 'DELETE' });
      await loadState(); if (followupSel) await generateFollowup().catch(() => {});
      render(); toast('Registro de follow-up desfeito.');
    } catch (e) { toast(e.message); }
  });
  const fuClose = document.getElementById('fu-close');
  if (fuClose) fuClose.onclick = () => { followupSel = null; followupPkg = null; render(); };

  const loadEx = document.getElementById('load-examples');
  if (loadEx) loadEx.onclick = async () => { try { await api('/api/examples', { method: 'POST', body: '{}' }); await refresh('Exemplos carregados.'); } catch (e) { toast(e.message); } };
  const clearEx = document.getElementById('clear-examples');
  if (clearEx) clearEx.onclick = async () => {
    if (!confirm('Apagar os dados de exemplo? Seus dados reais ficam.')) return;
    try { await api('/api/examples', { method: 'DELETE' }); await refresh('Exemplos apagados. Conta limpa!'); } catch (e) { toast(e.message); }
  };

  const search = document.getElementById('client-search');
  if (search) search.oninput = () => { clientSearch = search.value; const pos = search.selectionStart; render(); const s2 = document.getElementById('client-search'); s2.focus(); s2.setSelectionRange(pos, pos); };
  const scoreFilter = document.getElementById('client-score-filter');
  if (scoreFilter) scoreFilter.onchange = () => { clientScoreFilter = scoreFilter.value; render(); };
  const scoreSort = document.getElementById('client-score-sort');
  if (scoreSort) scoreSort.onchange = () => { clientScoreSort = scoreSort.value; render(); };
  const clientForm = document.getElementById('client-form');
  if (clientForm) clientForm.onsubmit = async (e) => {
    e.preventDefault();
    const body = { name: v('cf-name'), whatsapp: v('cf-whatsapp'), address: v('cf-address'), number: v('cf-number'), neighborhood: v('cf-neighborhood'), reference: v('cf-reference'), workplace: v('cf-workplace'), note: v('cf-note') };
    const editingId = document.getElementById('cf-id').value;
    try {
      await api(editingId ? '/api/clients/' + editingId : '/api/clients', { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(body) });
      await refresh(editingId ? 'Cliente atualizado!' : 'Cliente cadastrado!');
    } catch (err) { toast(err.message); }
  };
  app.querySelectorAll('[data-edit-client]').forEach((b) => b.onclick = () => {
    const c = state.clients.find((x) => x.id === b.dataset.editClient); if (!c) return;
    document.getElementById('client-form-title').textContent = 'Editar cliente';
    setV('cf-id', c.id); setV('cf-name', c.name); setV('cf-whatsapp', c.whatsapp); setV('cf-address', c.address);
    setV('cf-number', c.number); setV('cf-neighborhood', c.neighborhood); setV('cf-reference', c.reference);
    setV('cf-workplace', c.workplace); setV('cf-note', c.note);
    document.getElementById('client-form').scrollIntoView({ behavior: 'smooth' });
  });
  app.querySelectorAll('[data-del-client]').forEach((b) => b.onclick = async () => {
    if (!confirm('Apagar este cliente?')) return;
    try { await api('/api/clients/' + b.dataset.delClient, { method: 'DELETE' }); await refresh('Cliente apagado.'); } catch (e) { toast(e.message); }
  });
  app.querySelectorAll('[data-new-sale]').forEach((b) => b.onclick = () => { window._preselectedClient = b.dataset.newSale; view = 'nova-venda'; selectedSaleId = null; selectedClientId = null; render(); });

  const saleForm = document.getElementById('sale-form');
  if (saleForm) {
    const preview = () => {
      const total = parseMoney(v('sf-total')), down = parseMoney(v('sf-down')) || 0, count = Number(v('sf-count'));
      const el = document.getElementById('sf-preview');
      if (total > down && count > 0) el.textContent = `Saldo de ${brl(Math.round((total - down) * 100))} em ${count}x de aproximadamente ${brl(Math.round(((total - down) / count) * 100))}.`;
      else el.textContent = '';
    };
    ['sf-total', 'sf-down', 'sf-count'].forEach((i) => document.getElementById(i).oninput = preview); preview();
    const clientSelect = document.getElementById('sf-client');
    if (clientSelect) clientSelect.onchange = () => {
      const client = state.clients.find((c) => c.id === clientSelect.value);
      document.getElementById('sf-score-wrap').innerHTML = scoreSuggestionFields(client);
      const sug = client && client.clientScore && client.clientScore.suggestion;
      const downEl = document.getElementById('sf-down');
      if (sug && sug.suggestedDownPaymentPercent > 0 && !downEl.value) {
        const total = parseMoney(v('sf-total'));
        if (total > 0) downEl.value = (total * sug.suggestedDownPaymentPercent / 100).toFixed(2).replace('.', ',');
      }
      preview();
    };
    saleForm.onsubmit = async (e) => {
      e.preventDefault();
      const body = { clientId: v('sf-client'), item: v('sf-item'), total: v('sf-total'), downPayment: v('sf-down'), installmentsCount: Number(v('sf-count')), installment: v('sf-installment'), frequency: v('sf-frequency'), firstDueDate: v('sf-first'), note: v('sf-note'), suggestedLimit: document.getElementById('sf-suggested-limit')?.value || '', suggestedDownPaymentPercent: document.getElementById('sf-suggested-down-percent')?.value ?? '' };
      try {
        const data = await api('/api/sales', { method: 'POST', body: JSON.stringify(body) });
        await loadState(); selectedSaleId = data.sale.id; render(); toast('Carnê criado!');
      } catch (err) { toast(err.message); }
    };
  }

  const payForm = document.getElementById('pay-form');
  if (payForm) payForm.onsubmit = async (e) => {
    e.preventDefault();
    const body = { amount: v('pf-amount'), date: v('pf-date'), method: v('pf-method'), note: v('pf-note') };
    try {
      const data = await api(`/api/sales/${selectedSaleId}/payments`, { method: 'POST', body: JSON.stringify(body) });
      await loadState(); render();
      toast('Pagamento registrado! Resta ' + brl(data.sale.remainingCents) + '.');
      if (confirm('Pagamento registrado. Gerar o recibo em imagem para enviar ao cliente no WhatsApp?')) {
        shareReceipt(data.payment.id);
      }
    } catch (err) { toast(err.message); }
  };
  const copyCharge = document.getElementById('copy-charge');
  if (copyCharge) copyCharge.onclick = () => copyText(document.getElementById('charge-msg').value, 'Mensagem copiada!');
  app.querySelectorAll('[data-receipt]').forEach((b) => b.onclick = () => {
    const sale = saleOf(selectedSaleId); const p = sale.payments.find((x) => x.id === b.dataset.receipt);
    if (p) copyText(receiptText(sale, p), 'Recibo copiado!');
  });
  app.querySelectorAll('[data-receipt-image]').forEach((b) => b.onclick = () => shareReceipt(b.dataset.receiptImage));
  const copyRecovery = document.getElementById('copy-recovery-codes');
  if (copyRecovery) copyRecovery.onclick = () => copyText(recoveryCodesOnce.join('\n'), 'Códigos copiados! Guarde em lugar seguro.');
  const downloadRecovery = document.getElementById('download-recovery-codes');
  if (downloadRecovery) downloadRecovery.onclick = () => {
    const blob = new Blob(['Prestanista — códigos de recuperação de senha\nConta: ' + state.user.email + '\nGuarde em lugar seguro. Cada código funciona uma vez.\n\n' + recoveryCodesOnce.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'prestanista-codigos-recuperacao.txt'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000); toast('Arquivo de códigos baixado!');
  };
  const dismissRecovery = document.getElementById('dismiss-recovery-codes');
  if (dismissRecovery) dismissRecovery.onclick = () => { recoveryCodesOnce = null; render(); };
  const installBtn = document.getElementById('install-app');
  if (installBtn) installBtn.onclick = async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') deferredInstallPrompt = null;
    render();
  };
  const recoveryForm = document.getElementById('recovery-form');
  if (recoveryForm) recoveryForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!confirm('Gerar novos códigos invalida os antigos. Continuar?')) return;
    try {
      const data = await api('/api/auth/recovery-codes', { method: 'POST', body: JSON.stringify({ currentPassword: document.getElementById('recovery-current-password').value }) });
      recoveryCodesOnce = data.recoveryCodes;
      await loadState(); render(); window.scrollTo(0, 0); toast('Novos códigos gerados. Guarde agora!');
    } catch (err) { toast(err.message); }
  };
  app.querySelectorAll('[data-void]').forEach((b) => b.onclick = async () => {
    if (!confirm('Estornar este pagamento? O saldo do carnê volta a subir.')) return;
    try { await api('/api/payments/' + b.dataset.void + '/void', { method: 'POST', body: '{}' }); await refresh('Pagamento estornado.'); } catch (e) { toast(e.message); }
  });
  const delSale = document.getElementById('del-sale');
  if (delSale) delSale.onclick = async () => {
    if (!confirm('Apagar este carnê e todos os pagamentos dele? Não tem volta.')) return;
    try { await api('/api/sales/' + selectedSaleId, { method: 'DELETE' }); selectedSaleId = null; view = 'inicio'; await refresh('Carnê apagado.'); } catch (e) { toast(e.message); }
  };

  const reportForm = document.getElementById('report-form');
  if (reportForm) reportForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/reports?from=${v('rf-from')}&to=${v('rf-to')}`);
      document.getElementById('report-out').innerHTML = `
        <div class="grid" style="grid-template-columns:1fr 1fr">
          <section class="card"><div class="label">Recebido no período</div><div class="big">${brl(r.receivedCents)}</div><div class="small muted">${r.paymentsCount} pagamento(s)</div></section>
          <section class="card"><div class="label">A receber (total)</div><div class="big">${brl(r.receivableCents)}</div></section>
          <section class="card"><div class="label">Atrasado (total)</div><div class="big" style="color:${r.overdueCents ? '#b91c1c' : 'inherit'}">${brl(r.overdueCents)}</div></section>
        </div>
        <h3 style="margin-top:16px">Saldo por cliente</h3>
        ${r.byClient.map((c) => `<article class="item"><strong>${esc(c.name)}</strong> ${scoreBadge(c.clientScore)} · ${esc(c.neighborhood || '')}<br>
          Deve <span class="money">${brl(c.debtCents)}</span>${c.overdueCents ? ` · <span style="color:#b91c1c">atrasado ${brl(c.overdueCents)}</span>` : ''}</article>`).join('') || '<p class="muted">Ninguém devendo. 🎉</p>'}`;
    } catch (err) { toast(err.message); }
  };

  const settingsForm = document.getElementById('settings-form');
  if (settingsForm) settingsForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ businessName: v('st-business'), ownerName: v('st-owner'), whatsapp: v('st-whatsapp'), pixKey: v('st-pix'), pixCity: v('st-pix-city'), routeCity: v('st-route-city'), followupLeadDays: Number(v('st-lead')), messageTemplate: v('st-message'), followupReminderTemplate: v('st-fu-reminder'), followupChargeTemplate: v('st-fu-charge'), followupPromoTemplate: v('st-fu-promo') }) });
      await refresh('Ajustes salvos!');
    } catch (err) { toast(err.message); }
  };
  const logout = document.getElementById('logout');
  if (logout) logout.onclick = async () => {
    await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    state = null; selectedSaleId = null; renderAuth(); toast('Você saiu da conta.');
  };
}
const v = (id) => document.getElementById(id).value.trim();
const setV = (id, value) => { document.getElementById(id).value = value || ''; };
function parseMoney(s) { if (!s) return 0; return Number(String(s).replace(/\./g, '').replace(',', '.')) || 0; }

async function handleCheckoutReturn() {
  if (!location.pathname.startsWith('/pagamento/retorno')) return false;
  const params = new URLSearchParams(location.search);
  const body = {
    order_nsu: params.get('order_nsu'),
    transaction_nsu: params.get('transaction_nsu'),
    slug: params.get('slug') || params.get('invoice_slug'),
  };
  view = 'planos'; selectedSaleId = null;
  if (!body.order_nsu) {
    checkoutState = { status: 'checking', message: 'Retorno recebido. Se o pagamento foi confirmado, seu plano já estará ativo nesta conta.', plan: '' };
    return true;
  }
  checkoutState = { status: 'checking', message: 'Conferindo seu pagamento na InfinitePay…', plan: '' };
  render();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const data = await api('/api/checkout/confirm', { method: 'POST', body: JSON.stringify(body) });
      if (data.paid) {
        checkoutState = { status: 'confirmed', message: 'Pagamento confirmado! Plano VIP ativado automaticamente. 🎉', plan: data.order.plan };
        await loadState(); view = 'planos'; render();
        history.replaceState({}, '', '/');
        return true;
      }
    } catch (e) {
      if (/não encontrado|Faça login/.test(e.message)) {
        checkoutState = { status: 'error', message: 'Entre na mesma conta usada na compra para confirmar o pagamento.', plan: '' };
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (checkoutState.status === 'checking') {
    checkoutState = { status: 'checking', message: 'Pagamento ainda não confirmado. Se você já pagou, aguarde um minuto e atualize: a confirmação automática também chega pelo servidor.', plan: '' };
  }
  await loadState().catch(() => {});
  view = 'planos'; render();
  history.replaceState({}, '', '/');
  return true;
}

(async () => {
  try {
    await loadState();
    if (!(await handleCheckoutReturn())) render();
  } catch { renderAuth(); }
})();
