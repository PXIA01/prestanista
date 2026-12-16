'use strict';
const app = document.getElementById('app');
let state = null; // {user,today,clients,sales,payments}
let view = 'inicio';
let selectedSaleId = null;
let clientSearch = '', saleFilter = 'todos', chargeTab = 'hoje';
let authMode = 'login';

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
async function loadState() { state = await api('/api/state'); }
const clientOf = (sale) => state.clients.find((c) => c.id === sale.clientId) || { name: 'Cliente removido', whatsapp: '' };
const saleOf = (id) => state.sales.find((s) => s.id === id);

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
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg || 'Copiado!'); }
  catch { prompt('Copie o texto abaixo:', text); }
}

// ---------------- telas ----------------
function renderAuth(error = '') {
  app.innerHTML = `<main class="auth"><section class="card">
    <h1>Prestanista</h1>
    <p class="muted">O carnê digital de quem vende no crediário. Clientes, parcelas, pagamentos e cobranças — sem cartão de papel e sem bagunça.</p>
    <div class="tabs">
      <button type="button" data-auth="login" class="${authMode === 'login' ? 'active' : ''}">Entrar</button>
      <button type="button" data-auth="register" class="${authMode === 'register' ? 'active' : ''}">Criar conta</button>
    </div>
    ${error ? `<div class="error">${esc(error)}</div>` : ''}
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
      <p><button class="btn" type="submit">${authMode === 'register' ? 'Criar minha conta grátis' : 'Entrar no Prestanista'}</button></p>
      <p class="small muted">Cada conta vê somente os próprios clientes e carnês. Guarde sua senha: nesta versão de teste ainda não há recuperação de senha por e-mail.</p>
    </form></section></main>`;
  app.querySelectorAll('[data-auth]').forEach((b) => b.onclick = () => { authMode = b.dataset.auth; renderAuth(); });
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = { email: document.getElementById('email').value, password: document.getElementById('password').value };
    if (authMode === 'register') {
      body.businessName = document.getElementById('businessName').value;
      body.ownerName = document.getElementById('ownerName').value;
    }
    try {
      await api('/api/auth/' + authMode, { method: 'POST', body: JSON.stringify(body) });
      await loadState(); view = 'inicio'; render();
      toast(authMode === 'register' ? 'Conta criada. Bem-vindo ao Prestanista!' : 'Bem-vindo de volta!');
    } catch (err) { renderAuth(err.message); }
  };
}

function header() {
  return `<header class="top"><h1>Prestanista</h1><p>${esc(state.user.settings.businessName)} · ${esc(state.user.settings.ownerName)}</p></header>`;
}
function nav() {
  const items = [['inicio', '🏠', 'Início'], ['clientes', '👥', 'Clientes'], ['cobrancas', '📣', 'Cobranças'], ['relatorios', '📊', 'Relatórios'], ['ajustes', '⚙️', 'Ajustes']];
  return `<nav class="nav">${items.map(([v, icon, label]) => `<button type="button" data-view="${v}" class="${view === v ? 'active' : ''}"><span>${icon}</span>${label}</button>`).join('')}</nav>`;
}
function saleCard(sale) {
  const c = clientOf(sale);
  const pct = sale.totalCents ? Math.min(100, Math.round(((sale.downPaymentCents + sale.paidCents) / sale.totalCents) * 100)) : 0;
  return `<article class="item"><h3>${esc(c.name)} ${sale.example ? '<span class="badge">exemplo</span>' : ''}</h3>
    <div>${esc(sale.item)} · <span class="badge ${esc(sale.status.replace(' ', ''))}">${esc(sale.status)}</span></div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <div class="row"><span>Total<br><span class="money">${brl(sale.totalCents)}</span></span>
    <span>Pago<br><span class="money">${brl(sale.downPaymentCents + sale.paidCents)}</span></span>
    <span>Resta<br><span class="money">${brl(sale.remainingCents)}</span></span></div>
    ${sale.nextInstallment ? `<p class="small muted">Próxima parcela ${sale.nextInstallment.n}: ${brl(sale.nextInstallment.remainingCents)} · vence ${fmtDate(sale.nextInstallment.dueDate)}</p>` : '<p class="small muted">Carnê quitado 🎉</p>'}
    <button class="btn secondary" type="button" data-open-sale="${sale.id}">Abrir carnê</button></article>`;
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
    <p><button class="btn" type="button" data-go="clientes">Cadastrar cliente</button></p>
    <button class="btn ghost" type="button" id="load-examples">Carregar dados de exemplo</button></section>` : ''}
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
  const list = state.clients.filter((c) => !q || [c.name, c.whatsapp, c.neighborhood].join(' ').toLowerCase().includes(q));
  return `<section class="card"><h2>Clientes</h2>
    <input class="search" id="client-search" type="search" placeholder="Buscar por nome, telefone ou bairro" value="${esc(clientSearch)}">
    ${list.map((c) => `<article class="item"><h3>${esc(c.name)} ${c.example ? '<span class="badge">exemplo</span>' : ''}</h3>
      <div class="small muted">${esc(c.whatsapp || 'sem WhatsApp')} · ${esc(c.neighborhood || 'sem bairro')}</div>
      <div>Saldo devedor: <span class="money">${brl(c.debtCents)}</span>${c.overdueCents ? ` · <span style="color:#b91c1c">atrasado ${brl(c.overdueCents)}</span>` : ''}</div>
      <div class="row" style="margin-top:10px">
        <button class="btn smallbtn" type="button" data-new-sale="${c.id}">Nova venda</button>
        <button class="btn secondary smallbtn" type="button" data-edit-client="${c.id}">Editar</button>
        <button class="btn ghost smallbtn" type="button" data-del-client="${c.id}">Apagar</button>
      </div></article>`).join('') || '<p class="muted">Nenhum cliente encontrado.</p>'}
    </section>
    <section class="card"><h2 id="client-form-title">Novo cliente</h2><form id="client-form">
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

function viewNovaVenda(preselectedClientId) {
  return `<section class="card"><h2>Nova venda / carnê</h2><form id="sale-form">
    <label>Cliente *</label><select id="sf-client" required>
      <option value="">Escolha o cliente</option>
      ${state.clients.map((c) => `<option value="${c.id}" ${c.id === preselectedClientId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>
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
  return `<section class="card"><h2>${esc(c.name)}</h2>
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
  ${sale.remainingCents > 0 ? `<section class="card"><h2>Registrar pagamento</h2><form id="pay-form">
    <div class="row"><span><label>Valor recebido (R$) *</label>
      <input id="pf-amount" required inputmode="decimal" value="${sale.nextInstallment ? (sale.nextInstallment.remainingCents / 100).toFixed(2).replace('.', ',') : ''}"></span>
      <span><label>Data</label><input id="pf-date" type="date" value="${state.today}"></span></div>
    <label>Forma</label><select id="pf-method"><option>Pix</option><option>Dinheiro</option><option>Cartão</option><option>Transferência</option></select>
    <label>Observação</label><input id="pf-note" maxlength="300" placeholder="Opcional">
    <p class="small muted">Pode pagar parcial ou mais que a parcela: o valor abate as parcelas seguintes automaticamente.</p>
    <p><button class="btn" type="submit">Confirmar pagamento</button></p></form></section>
  <section class="card"><h2>Cobrar no WhatsApp</h2>
    <textarea id="charge-msg" readonly>${esc(msg)}</textarea>
    <p class="row"><button class="btn secondary" type="button" id="copy-charge">Copiar mensagem</button>
    ${digits(c.whatsapp) ? `<a class="btn" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp, msg))}">Abrir conversa</a>` : ''}</p>
    <p class="small muted">O Prestanista só monta a mensagem. Quem envia é você.</p></section>` : '<section class="card"><h2>Carnê quitado 🎉</h2><p class="muted">Nada mais a cobrar deste carnê.</p></section>'}
  <section class="card"><h2>Pagamentos</h2>
    ${sale.payments.length ? sale.payments.slice().reverse().map((p) => `<article class="item">
      <strong>${brl(p.amountCents)}</strong> · ${esc(p.method)} · ${fmtDate(p.date)} ${p.note ? '· ' + esc(p.note) : ''}
      <div class="row" style="margin-top:8px">
        <button class="btn secondary smallbtn" type="button" data-receipt="${p.id}">Copiar recibo</button>
        <button class="btn ghost smallbtn" type="button" data-void="${p.id}">Estornar</button>
      </div></article>`).join('') : '<p class="muted">Nenhum pagamento ainda.</p>'}
    ${state.payments.filter((p) => p.saleId === sale.id && p.voided).map((p) => `<p class="small muted"><s>${brl(p.amountCents)} · ${fmtDate(p.date)}</s> (estornado)</p>`).join('')}
  </section>
  <section class="card"><button class="btn ghost" type="button" data-go="inicio">Voltar</button>
  <p><button class="btn danger" type="button" id="del-sale">Apagar este carnê</button></p></section>`;
}

function viewCobrancas() {
  const today = state.today, tomorrow = addDays(today, 1);
  const groups = {
    hoje: dueSales((i) => i.dueDate === today),
    amanha: dueSales((i) => i.dueDate === tomorrow),
    atrasadas: state.sales.filter((s) => s.overdueCents > 0),
  };
  const list = groups[chargeTab] || [];
  return `<section class="card"><h2>Cobranças</h2>
    <div class="tabs" style="grid-template-columns:repeat(3,1fr)">
      ${[['hoje', 'Hoje'], ['amanha', 'Amanhã'], ['atrasadas', 'Atrasadas']].map(([k, label]) =>
        `<button type="button" data-charge="${k}" class="${chargeTab === k ? 'active' : ''}">${label} (${groups[k].length})</button>`).join('')}
    </div>
    ${list.map((sale) => { const c = clientOf(sale); const msg = chargeMessage(sale); return `<article class="item">
      <h3>${esc(c.name)}</h3><div>${esc(sale.item)}</div>
      <div class="small muted">Parcela ${sale.nextInstallment ? sale.nextInstallment.n : '—'} · ${sale.nextInstallment ? brl(sale.nextInstallment.remainingCents) : ''} · vence ${sale.nextInstallment ? fmtDate(sale.nextInstallment.dueDate) : '—'} · resta ${brl(sale.remainingCents)}</div>
      <div class="row" style="margin-top:10px">
        <button class="btn secondary smallbtn" type="button" data-copy-charge="${sale.id}">Copiar mensagem</button>
        ${digits(c.whatsapp) ? `<a class="btn smallbtn" target="_blank" rel="noopener" href="${esc(waLink(c.whatsapp, msg))}">WhatsApp</a>` : ''}
        <button class="btn ghost smallbtn" type="button" data-open-sale="${sale.id}">Carnê</button>
      </div></article>`; }).join('') || '<p class="muted">Nada aqui. 🎉</p>'}
  </section>`;
}

function viewRelatorios() {
  const month = state.today.slice(0, 7);
  return `<section class="card"><h2>Relatórios</h2><form id="report-form">
    <div class="row"><span><label>De</label><input id="rf-from" type="date" value="${month}-01"></span>
    <span><label>Até</label><input id="rf-to" type="date" value="${state.today}"></span></div>
    <p><button class="btn" type="submit">Ver período</button></p></form>
    <div id="report-out"><p class="muted">Escolha o período para ver recebido, a receber e atrasados por cliente.</p></div>
  </section>
  <section class="card"><h2>Exportar (CSV / Excel)</h2>
    <p class="row"><a class="btn secondary" href="/api/export/clientes.csv">Clientes</a>
    <a class="btn secondary" href="/api/export/carnes.csv">Carnês</a>
    <a class="btn secondary" href="/api/export/pagamentos.csv">Pagamentos</a></p>
    <p class="small muted">Baixe de tempos em tempos como cópia de segurança dos seus dados.</p></section>`;
}

function viewAjustes() {
  const s = state.user.settings;
  const hasExamples = state.clients.some((c) => c.example);
  return `<section class="card"><h2>Ajustes do crediário</h2><form id="settings-form">
    <label>Nome do crediário / negócio</label><input id="st-business" maxlength="120" value="${esc(s.businessName)}">
    <label>Responsável</label><input id="st-owner" maxlength="120" value="${esc(s.ownerName)}">
    <label>Seu WhatsApp</label><input id="st-whatsapp" maxlength="30" inputmode="tel" value="${esc(s.whatsapp)}" placeholder="(92) 9 9999-9999">
    <label>Chave Pix para cobrança</label><input id="st-pix" maxlength="160" value="${esc(s.pixKey)}" placeholder="CPF, telefone, e-mail ou chave aleatória">
    <label>Mensagem padrão de cobrança</label><textarea id="st-message" maxlength="600">${esc(s.messageTemplate)}</textarea>
    <p class="small muted">Use {cliente}, {objeto}, {parcela}, {valor}, {vencimento}, {saldo} e {pix} — o Prestanista troca pelos dados de cada carnê.</p>
    <p><button class="btn" type="submit">Salvar ajustes</button></p></form></section>
  <section class="card"><h2>Dados de exemplo</h2>
    ${hasExamples ? '<p>Os exemplos estão carregados (marcados como “exemplo”).</p><button class="btn danger" type="button" id="clear-examples">Apagar exemplos e começar do zero</button>'
      : '<p class="muted">Nenhum exemplo carregado. Sua conta está só com dados reais.</p><button class="btn secondary" type="button" id="load-examples">Carregar dados de exemplo</button>'}
  </section>
  <section class="card"><h2>Conta</h2>
    <p>${esc(state.user.email)}<br><span class="small muted">Versão de teste: ainda não há recuperação de senha por e-mail. Guarde sua senha.</span></p>
    <button class="btn ghost" type="button" id="logout">Sair da conta</button></section>`;
}

function render() {
  if (!state) return renderAuth();
  let body = '';
  if (selectedSaleId && saleOf(selectedSaleId)) body = viewCarne(saleOf(selectedSaleId));
  else if (view === 'inicio') body = viewInicio();
  else if (view === 'clientes') body = viewClientes();
  else if (view === 'nova-venda') body = viewNovaVenda(window._preselectedClient);
  else if (view === 'cobrancas') body = viewCobrancas();
  else if (view === 'relatorios') body = viewRelatorios();
  else if (view === 'ajustes') body = viewAjustes();
  app.innerHTML = header() + `<main class="wrap">${body}</main>` + nav();
  bind();
  window.scrollTo(0, 0);
}
async function refresh(msg) { await loadState(); render(); if (msg) toast(msg); }

function bind() {
  app.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { view = b.dataset.view; selectedSaleId = null; render(); });
  app.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => { view = b.dataset.go; selectedSaleId = null; render(); });
  app.querySelectorAll('[data-open-sale]').forEach((b) => b.onclick = () => { selectedSaleId = b.dataset.openSale; render(); });
  app.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { saleFilter = b.dataset.filter; render(); });
  app.querySelectorAll('[data-charge]').forEach((b) => b.onclick = () => { chargeTab = b.dataset.charge; render(); });
  app.querySelectorAll('[data-copy-charge]').forEach((b) => b.onclick = () => copyText(chargeMessage(saleOf(b.dataset.copyCharge)), 'Mensagem de cobrança copiada!'));

  const loadEx = document.getElementById('load-examples');
  if (loadEx) loadEx.onclick = async () => { try { await api('/api/examples', { method: 'POST', body: '{}' }); await refresh('Exemplos carregados.'); } catch (e) { toast(e.message); } };
  const clearEx = document.getElementById('clear-examples');
  if (clearEx) clearEx.onclick = async () => {
    if (!confirm('Apagar os dados de exemplo? Seus dados reais ficam.')) return;
    try { await api('/api/examples', { method: 'DELETE' }); await refresh('Exemplos apagados. Conta limpa!'); } catch (e) { toast(e.message); }
  };

  const search = document.getElementById('client-search');
  if (search) search.oninput = () => { clientSearch = search.value; const pos = search.selectionStart; render(); const s2 = document.getElementById('client-search'); s2.focus(); s2.setSelectionRange(pos, pos); };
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
  app.querySelectorAll('[data-new-sale]').forEach((b) => b.onclick = () => { window._preselectedClient = b.dataset.newSale; view = 'nova-venda'; selectedSaleId = null; render(); });

  const saleForm = document.getElementById('sale-form');
  if (saleForm) {
    const preview = () => {
      const total = parseMoney(v('sf-total')), down = parseMoney(v('sf-down')) || 0, count = Number(v('sf-count'));
      const el = document.getElementById('sf-preview');
      if (total > down && count > 0) el.textContent = `Saldo de ${brl(Math.round((total - down) * 100))} em ${count}x de aproximadamente ${brl(Math.round(((total - down) / count) * 100))}.`;
      else el.textContent = '';
    };
    ['sf-total', 'sf-down', 'sf-count'].forEach((i) => document.getElementById(i).oninput = preview); preview();
    saleForm.onsubmit = async (e) => {
      e.preventDefault();
      const body = { clientId: v('sf-client'), item: v('sf-item'), total: v('sf-total'), downPayment: v('sf-down'), installmentsCount: Number(v('sf-count')), installment: v('sf-installment'), frequency: v('sf-frequency'), firstDueDate: v('sf-first'), note: v('sf-note') };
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
      if (confirm('Pagamento registrado. Copiar o recibo para enviar ao cliente?')) {
        copyText(receiptText(saleOf(selectedSaleId), data.payment), 'Recibo copiado!');
      }
    } catch (err) { toast(err.message); }
  };
  const copyCharge = document.getElementById('copy-charge');
  if (copyCharge) copyCharge.onclick = () => copyText(document.getElementById('charge-msg').value, 'Mensagem copiada!');
  app.querySelectorAll('[data-receipt]').forEach((b) => b.onclick = () => {
    const sale = saleOf(selectedSaleId); const p = sale.payments.find((x) => x.id === b.dataset.receipt);
    if (p) copyText(receiptText(sale, p), 'Recibo copiado!');
  });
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
        ${r.byClient.map((c) => `<article class="item"><strong>${esc(c.name)}</strong> · ${esc(c.neighborhood || '')}<br>
          Deve <span class="money">${brl(c.debtCents)}</span>${c.overdueCents ? ` · <span style="color:#b91c1c">atrasado ${brl(c.overdueCents)}</span>` : ''}</article>`).join('') || '<p class="muted">Ninguém devendo. 🎉</p>'}`;
    } catch (err) { toast(err.message); }
  };

  const settingsForm = document.getElementById('settings-form');
  if (settingsForm) settingsForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ businessName: v('st-business'), ownerName: v('st-owner'), whatsapp: v('st-whatsapp'), pixKey: v('st-pix'), messageTemplate: v('st-message') }) });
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

(async () => {
  try { await loadState(); render(); } catch { renderAuth(); }
})();
