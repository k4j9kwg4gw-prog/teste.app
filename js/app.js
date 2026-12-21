import * as C from './core.js';
import * as db from './db.js';
import * as I from './importers.js';
import { chart } from './charts.js';
import { glide, roll, ring, pickSlice, slider, bindSlider } from './ui.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const dlg = $('#sheet');
const S = { accounts: [], categories: [], tx: [], meta: [], tab: 'resumo', month: C.today().slice(0, 7), search: '', account: '', dash: 'mes', range: 6, day: 0, period: null, limit: 300, pass: '', slice: null, comp: true };

const byId = (list, id) => list.find((x) => x.id === id);
const account = (id) => byId(S.accounts, id);
const category = (id) => byId(S.categories, id);
const cards = () => S.accounts.filter((a) => a.type === 'cartao');
const investments = () => S.accounts.filter((a) => a.type === 'investimento');
const monthName = (k, o = { month: 'long', year: 'numeric' }) => new Date(`${k}-15T12:00`).toLocaleDateString('pt-BR', o);
const dayName = (d) => new Date(`${d}T12:00`).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short', ...(d.slice(0, 4) === C.today().slice(0, 4) ? {} : { year: 'numeric' }) });
const shortDate = (d) => d.split('-').reverse().join('/');
const sortTx = (l) => l.sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));

/** Valor em destaque: símbolo e centavos menores, para o olho ir direto ao número. */
const big = (v) => C.money(v).replace(/^(−?)R\$\s*([\d.]+)(,\d\d)$/, '$1<small>R$</small> $2<small>$3</small>');
const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const GEAR = icon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>');
const IMPORT = icon('<path d="M12 4v11M8 11l4 4 4-4M5 19h14"/>');

const DEFAULTS = {
  despesa: ['Mercado', 'Moradia', 'Transporte', 'Alimentação fora', 'Saúde', 'Educação', 'Lazer', 'Assinaturas', 'Compras', 'Impostos e taxas', 'Outros'],
  receita: ['Salário', 'Rendimentos', 'Outras receitas'],
};

const defaultCategories = () => Object.entries(DEFAULTS).flatMap(([kind, l]) => l.map((name) => ({ id: C.uid(), kind, name, budget: null })));

async function reload() {
  Object.assign(S, await db.loadAll());
  const name = (a, b) => a.name.localeCompare(b.name, 'pt-BR');
  const order = ['conta', 'cartao', 'investimento'];
  S.accounts.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || name(a, b));
  S.categories.sort(name);
  sortTx(S.tx);
  render();
}

let toastTimer;
const toastEl = $('#toast');
/** undo: função que reverte a ação; mostra o botão Desfazer por mais tempo. */
function toast(msg, undo) {
  // Com uma janela aberta, o aviso precisa estar dentro dela para não ficar escondido atrás.
  (dlg.open ? dlg : document.body).append(toastEl);
  const text = document.createElement('span');
  text.textContent = msg;
  toastEl.replaceChildren(text);
  const hide = () => toastEl.classList.remove('on');
  if (undo) {
    const b = document.createElement('button');
    b.textContent = 'Desfazer';
    b.onclick = async () => {
      b.disabled = true;
      try { await undo(); await reload(); toast('Desfeito'); } catch (x) { console.error(x); toast('Não foi possível desfazer.'); }
    };
    toastEl.append(b);
  }
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, undo ? 7000 : 3500);
}

// ---------- telas ----------

const TITLES = { resumo: 'Resumo', lancamentos: 'Lançamentos', orcamento: 'Orçamento', contas: 'Contas' };

function render() {
  const y = scrollY;
  $('#top').innerHTML = `<div class="bar"><h1>${TITLES[S.tab]}</h1><button class="round" data-act="settings" aria-label="Ajustes">${GEAR}</button></div>
    ${S.tab === 'contas' || (S.tab === 'resumo' && S.dash === 'cartoes') ? '' : periodBar()}`;
  $('#view').innerHTML = VIEWS[S.tab]();
  for (const b of document.querySelectorAll('#tabs [data-id]')) b.toggleAttribute('aria-current', b.dataset.id === S.tab);
  for (const box of document.querySelectorAll('#view .seg, #tabs')) glide(box);
  if ($('.ring')) showSlice(S.slice);
  scrollTo(0, y);
}

const CARET = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
const activePeriod = () => (S.tab === 'lancamentos' ? S.period : null);

function periodBar() {
  const p = activePeriod();
  const pick = `<button class="pick" data-act="period" aria-label="Escolher período: ${esc(p?.label ?? monthName(S.month))}"><b>${esc(p?.label ?? monthName(S.month))}</b>${CARET}</button>`;
  return p ? `<div class="month">${pick}<button data-act="period-clear" aria-label="Voltar ao mês">×</button></div>`
    : `<div class="month"><button data-act="month" data-id="-1" aria-label="Mês anterior">‹</button>${pick}<button data-act="month" data-id="1" aria-label="Próximo mês">›</button></div>`;
}

function setPeriod(p) {
  S.period = p;
  S.limit = 300;
  if (dlg.open) dlg.close();
  render();
  scrollTo(0, 0);
}

/** Escolha do período: mês em qualquer aba; atalhos e datas livres em Lançamentos. */
function periodSheet(year) {
  const y = Number(year) || Number(S.month.slice(0, 4)), now = C.today(), p = activePeriod();
  const free = S.tab === 'lancamentos';
  const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
  const [from, to] = p && p.id !== 'tudo' ? [p.from, p.to] : [`${S.month}-01`, C.addDays(`${C.addMonthKey(S.month, 1)}-01`, -1)];
  sheet(free ? 'Período' : 'Escolher mês', `
    ${free ? `<div class="chips">${C.periodPresets(now).map((x) => `<button type="button" data-act="preset" data-id="${x.id}" aria-pressed="${x.id === p?.id}">${x.label}</button>`).join('')}</div>` : ''}
    <div class="month"><button type="button" data-act="period" data-id="${y - 1}" aria-label="Ano anterior">‹</button><b>${y}</b><button type="button" data-act="period" data-id="${y + 1}" aria-label="Próximo ano">›</button></div>
    <div class="months">${months.map((k) => `<button type="button" data-act="pick-month" data-id="${k}" aria-pressed="${!p && k === S.month}" ${k === now.slice(0, 7) ? 'aria-current="date"' : ''} aria-label="${monthName(k)}">${monthName(k, { month: 'short' }).replace('.', '')}</button>`).join('')}</div>
    ${free ? `<h2 style="margin-top:20px">Datas livres</h2><div class="two">${field('De', `<input type="date" name="from" value="${from}">`)}${field('Até', `<input type="date" name="to" value="${to}">`)}</div>` : ''}`,
  free ? async (f) => {
    need(C.validDate(f.from) && C.validDate(f.to), 'Informe as duas datas.');
    need(f.from <= f.to, 'A data inicial deve ser anterior à final.');
    setPeriod({ id: 'livre', from: f.from, to: f.to, label: rangeLabel(f.from, f.to) });
  } : null, 'Aplicar datas');
}
const rangeLabel = (a, b) => (a === b ? shortDate(a) : `${shortDate(a)} a ${shortDate(b)}`);

function notices() {
  let out = '';
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (ios && !navigator.standalone) {
    out += '<div class="notice"><b>Instale antes de começar.</b> No Safari, toque em Compartilhar e em “Adicionar à Tela de Início”. Os dados do app instalado são separados dos do Safari.</div>';
  }
  const last = byId(S.meta, 'backup')?.value;
  if (S.tx.length >= 10 && (!last || Date.now() - last > 30 * 864e5)) {
    out += `<div class="notice">${last ? 'Seu último backup tem mais de 30 dias.' : 'Você ainda não fez backup.'} Os dados existem só neste aparelho. <br><button class="link" data-act="backup">Fazer backup agora</button></div>`;
  }
  return out;
}

const start = () => `<div class="card"><h2>Comece por uma conta</h2><p class="muted">Cadastre sua conta bancária e seus cartões. Depois lance manualmente ou importe o extrato e as faturas.</p><button class="primary" data-act="new-account">Criar conta ou cartão</button></div>`;

const VIEWS = {
  resumo() {
    if (!S.accounts.length) return notices() + start();
    const tabs = [['mes', 'Mês'], ['tendencias', 'Tendências'], ['cartoes', 'Cartões']];
    return `${notices()}<div class="seg dash" data-glide="dash" role="group" aria-label="Visão">${tabs.map(([id, l]) => `<button data-act="dash" data-id="${id}" aria-pressed="${id === S.dash}">${l}</button>`).join('')}</div>${DASH[S.dash]()}`;
  },

  lancamentos() {
    if (!S.accounts.length) return start();
    const q = C.normalize(S.search);
    const p = S.period;
    const list = S.tx.filter((t) => (p ? t.date >= p.from && t.date <= p.to : t.date.startsWith(S.month))
      && (!S.account || t.accountId === S.account || t.toAccountId === S.account)
      && (!q || C.normalize(`${t.desc} ${t.kind === 'transferencia' ? 'transferencia' : category(t.categoryId)?.name ?? 'sem categoria'}`).includes(q)));
    const shown = list.slice(0, S.limit), sum = C.monthSummary(list, '', S.categories);
    const span = statement();
    const days = Map.groupBy ? Map.groupBy(shown, (t) => t.date) : shown.reduce((m, t) => m.set(t.date, [...(m.get(t.date) ?? []), t]), new Map());
    return `<button class="action" data-act="import">${IMPORT}<span><b>Importar extrato ou fatura</b><small>OFX, CSV ou PDF</small></span></button>
      <div class="two" style="margin-top:12px"><input class="search" type="search" data-in="search" placeholder="Buscar" aria-label="Buscar" value="${esc(S.search)}">
      <select class="search" data-in="account" aria-label="Conta"><option value="">Todas as contas</option>${options(S.accounts, S.account)}</select></div>
      ${q ? '' : breakdown(span)}
      ${list.length ? `<section class="card totals"><h2>Lançamentos do período</h2><div class="tiles">${[['Receitas', sum.receitas], ['Despesas', sum.despesas], ['Resultado', sum.resultado]].map(([n, v]) => `<div><span class="muted">${n}</span><b class="num ${v < 0 ? 'bad' : ''}">${C.money(v)}</b></div>`).join('')}</div><p class="muted">${list.length} ${list.length === 1 ? 'lançamento' : 'lançamentos'}. Inclui compras no cartão; transferências não entram.</p></section>` : ''}
      ${[...days].map(([d, l]) => `<h3 class="day"><span>${dayName(d)}</span><span class="num">${q || !span.byDay.has(d) ? C.money(l.reduce((s, t) => s + (t.kind === 'transferencia' ? 0 : C.signed(t)), 0)) : `${span.card ? 'Devia' : 'Saldo'} ${C.money(span.byDay.get(d))}`}</span></h3><div class="group">${l.map(txRow).join('')}</div>`).join('') || '<div class="card muted">Nenhum lançamento encontrado neste período.</div>'}
      ${list.length > shown.length ? `<button class="primary" data-act="more">Mostrar mais ${Math.min(300, list.length - shown.length)}</button>` : ''}`;
  },

  orcamento() {
    const m = C.monthSummary(S.tx, S.month, S.categories);
    const list = S.categories.filter((c) => c.kind === 'despesa');
    const planned = list.filter((c) => c.budget);
    const limit = planned.reduce((s, c) => s + c.budget, 0);
    const spent = planned.reduce((s, c) => s + (m.byCategory.get(c.id) ?? 0), 0);
    const line = (c) => {
      const v = m.byCategory.get(c.id) ?? 0, over = v > c.budget;
      return `<button class="cat" data-act="edit-category" data-id="${esc(c.id)}"><span><span>${esc(c.name)}</span><span class="num">${C.money(v)} <span class="muted">de ${C.money(c.budget)}</span></span></span>
        <span class="meter ${over ? 'over' : ''}"><i style="width:${Math.max(0, Math.min(100, v / c.budget * 100))}%"></i></span><span class="muted ${over ? 'bad' : ''}">${over ? `Passou ${C.money(v - c.budget)}` : `Restam ${C.money(c.budget - v)}`}</span></button>`;
    };
    const plain = (c) => `<button class="row" data-act="edit-category" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="muted">${c.kind === 'despesa' ? 'Definir limite' : 'Editar'}</span></button>`;
    return `${planned.length ? `<section class="card"><span class="muted">${spent > limit ? 'Acima do orçamento' : 'Disponível no orçamento'}</span><div class="hero num ${spent > limit ? 'bad' : ''}">${big(Math.abs(limit - spent))}</div>${planned.map(line).join('')}</section>` : ''}
      <section class="card"><h2>Despesas sem limite</h2>${list.filter((c) => !c.budget).map(plain).join('') || '<p class="muted">Todas têm limite.</p>'}</section>
      <section class="card"><h2>Receitas</h2>${S.categories.filter((c) => c.kind === 'receita').map(plain).join('')}</section>
      <button class="primary" data-act="new-category">Nova categoria</button>`;
  },

  contas() {
    const t = C.today();
    if (!S.accounts.length) return start();
    const open = account(S.pass)?.id ?? S.accounts[0].id;
    const info = (a) => {
      if (a.type !== 'cartao') return { value: C.balance(a, S.tx, t), label: a.type === 'conta' ? 'Saldo hoje' : 'Investido, pelo valor aplicado', extra: '', more: '' };
      const key = C.invoiceKey(t, a.closeDay, a.dueDay);
      return { value: -C.invoiceItems(S.tx, a, key).reduce((s, x) => s + C.signed(x), 0), label: `Fatura atual, vence em ${shortDate(C.invoiceDue(key, a.dueDay))}`,
        extra: `<p>Total em aberto, com parcelas lançadas: <span class="num">${C.money(-C.balance(a, S.tx))}</span></p>`,
        more: `<button data-act="invoice" data-id="${esc(a.id)}" data-key="${key}">Ver faturas</button>` };
    };
    return `<div class="wallet">${S.accounts.map((a) => {
      const x = info(a), on = a.id === open;
      return `<section class="pass ${a.type}"><button class="strip" data-act="pass" data-id="${esc(a.id)}" aria-expanded="${on}"><span><small>${{ conta: 'Conta', cartao: 'Cartão', investimento: 'Investimento' }[a.type]}</small>${esc(a.name)}</span><b class="num">${C.money(x.value)}</b></button>
        <div class="fold" ${on ? '' : 'inert'}><div><div class="inside"><span class="soft">${x.label}</span><div class="hero num">${big(x.value)}</div>${x.extra}<div class="acts">${x.more}<button data-act="statement" data-id="${esc(a.id)}">Lançamentos</button><button data-act="edit-account" data-id="${esc(a.id)}">Editar</button></div></div></div></div></section>`;
    }).join('')}</div><button class="primary" data-act="new-account">Nova conta ou cartão</button>`;
  },
};

// ---------- saldo do período ----------

/** Período e contas em foco: a conta filtrada ou, sem filtro, todas as contas bancárias. */
function statement() {
  const t = C.today(), p = S.period, picked = account(S.account);
  const scope = picked ? [picked] : S.accounts.filter((a) => a.type === 'conta');
  const ids = new Set(scope.map((a) => a.id));
  const mine = S.tx.filter((x) => ids.has(x.accountId) || ids.has(x.toAccountId));
  let from = p?.from ?? `${S.month}-01`, to = p?.to ?? C.addDays(`${C.addMonthKey(S.month, 1)}-01`, -1);
  if (p?.id === 'tudo') from = [mine.at(-1)?.date ?? t, t].sort()[0];
  // Período que passa de hoje: vai só até hoje ou até o último lançamento futuro, se houver.
  if (to > t) {
    const lastDate = mine.find((x) => x.date <= to)?.date ?? t, end = lastDate > t ? lastDate : t;
    if (end >= from) to = end;
  }
  const card = picked?.type === 'cartao', sign = card ? -1 : 1;
  const days = scope.length ? C.dailyBalances(S.tx, scope, from, to).map((d) => ({ ...d, value: d.value * sign })) : [];
  return { scope, from, to, card, sign, days, byDay: new Map(days.map((d) => [d.date, d.value])), future: to > t };
}

function breakdown({ scope, from, to, card, sign, days, future }) {
  if (!scope.length) return '';
  const r = C.balanceBreakdown(S.tx, S.accounts, scope, from, to);
  const names = card ? { entradas: 'Estornos e créditos', saidas: 'Compras', conta: 'Pagamentos', cartao: 'Outros cartões', investimento: 'Investimentos' }
    : { entradas: 'Entradas', saidas: 'Saídas', cartao: 'Pagamento de cartão', investimento: r.investimento > 0 ? 'Resgates, menos aplicações' : 'Aplicações, menos resgates', conta: 'Outras contas' };
  const lines = [['entradas', r.entradas], ['saidas', -r.saidas], ['cartao', r.cartao], ['investimento', r.investimento], ['conta', r.conta]]
    .filter(([k, v]) => v || k === 'entradas' || k === 'saidas').map(([k, v]) => [names[k], v * sign]);
  const who = scope.length === 1 ? scope[0].name : 'Todas as contas bancárias';
  const word = card ? 'Dívida' : 'Saldo', closing = r.closing * sign;
  const step = Math.max(1, Math.ceil(days.length / 370)), pts = days.filter((_, i) => (days.length - 1 - i) % step === 0);
  const marks = new Set([0, Math.round((pts.length - 1) / 2), pts.length - 1]);
  return `<details class="card comp" ${S.comp ? 'open' : ''}><summary><span><span class="muted">${esc(who)} · ${future ? 'previsto para' : `${word.toLowerCase()} em`} ${shortDate(to)}</span><span class="hero num ${!card && closing < 0 ? 'bad' : ''}">${big(closing)}</span></span>${CARET}</summary>
    <dl><div><dt>${word} antes de ${shortDate(from)}</dt><dd class="num">${C.money(r.opening * sign)}</dd></div>
      ${lines.map(([n, v]) => `<div><dt>${n}</dt><dd class="num">${v > 0 ? '+' : ''}${C.money(v)}</dd></div>`).join('')}
      <div class="sum"><dt>${word} em ${shortDate(to)}</dt><dd class="num">${C.money(closing)}</dd></div></dl>
    ${pts.length > 1 ? chart('extrato', { type: 'line', at: pts.length - 1, width: chartWidth(), height: 160, money: C.money, label: `${word} por dia`, labels: pts.map((d, i) => (marks.has(i) ? shortDate(d.date).slice(0, 5) : '')), titles: pts.map((d) => dayName(d.date)),
      series: [{ name: `${word} no fim do dia`, color: 's1', area: true, values: pts.map((d) => d.value) }] }) : ''}
    ${scope.length === 1 && !card ? `<button class="link" data-act="fix-balance" data-id="${esc(scope[0].id)}" data-date="${future ? C.today() : to}">O saldo do banco é outro? Corrigir</button>` : ''}</details>`;
}

/** Recalcula o saldo inicial a partir de um saldo conhecido em uma data. */
function fixBalance(id, el) {
  const a = account(id), date = el.dataset.date, now = C.balance(a, S.tx, date);
  sheet('Corrigir saldo', `<p class="muted">Informe o saldo que o banco mostra no fim de um dia. O app ajusta o saldo inicial de ${esc(a.name)}, e todos os dias, antes e depois, passam a bater com ele. Nenhum lançamento é alterado.</p>
    ${field('Data', `<input type="date" name="date" value="${date}" max="${C.today()}">`)}${moneyField('Saldo no banco nesse dia', 'value', now, 'big')}
    <label class="check"><input type="checkbox" name="neg" ${now < 0 ? 'checked' : ''}>Saldo negativo</label>`,
  async (f) => {
    need(C.validDate(f.date), 'Informe uma data válida.');
    need(f.value !== '', 'Informe o saldo.');
    const known = readMoney(f.value) * (f.neg ? -1 : 1), diff = known - C.balance(a, S.tx, f.date);
    await db.put('accounts', { ...a, initial: a.initial + diff });
    await done(diff ? `Saldo ajustado em ${C.money(diff)}` : 'O saldo já estava certo', diff ? () => db.put('accounts', a) : undefined);
  });
}

// ---------- painel ----------

const chartWidth = (inset = 72) => Math.min(document.documentElement.clientWidth, 640) - inset;
const shortMonth = (k) => monthName(k, { month: 'short' }).replace('.', '');
const lastMonths = (n) => Array.from({ length: n }, (_, i) => C.addMonthKey(S.month, i - n + 1));
const table = (head, rows) => `<details><summary>Ver em tabela</summary><table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((l) => `<tr>${l.map((v) => `<td class="num">${v}</td>`).join('')}</tr>`).join('')}</table></details>`;
const merchants = (list) => list.map((g) => `<button class="row" data-act="find" data-id="${esc(g.name)}"><span>${esc(g.name)}<small>${g.count} ${g.count === 1 ? 'lançamento' : 'lançamentos'}</small></span><span class="num">${C.money(g.total)}</span></button>`).join('');

const DASH = {
  mes() {
    const t = C.today();
    const total = S.accounts.filter((a) => a.type === 'conta').reduce((s, a) => s + C.balance(a, S.tx, t), 0);
    const m = C.monthSummary(S.tx, S.month, S.categories);
    const cats = [...m.byCategory].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const max = cats[0]?.[1] ?? 1;
    const top = C.topMerchants(S.tx.filter((x) => x.date.startsWith(S.month)), S.categories);
    return `<section class="card feature"><span class="muted">Saldo em contas hoje</span><div class="hero num ${total < 0 ? 'bad' : ''}">${big(total)}</div>
        <div class="tiles">${[['Receitas', m.receitas], ['Despesas', m.despesas], ['Resultado', m.resultado]].map(([n, v]) => `<div><span class="muted">${n}</span><b class="num ${v < 0 ? 'bad' : ''}">${C.money(v)}</b></div>`).join('')}</div></section>
      ${pace()}
      <section class="card"><h2>Despesas por categoria</h2>${ringCard(cats)}${cats.map(([id, v]) => `<button class="cat" data-act="cat-detail" data-id="${esc(id)}"><span><span><i class="spot ${color(id)}"></i>${esc(category(id)?.name ?? 'Sem categoria')}</span><span class="num">${C.money(v)} <span class="muted">${Math.round(v / m.despesas * 100)}%</span></span></span><span class="meter"><i class="${color(id)}" style="width:${v / max * 100}%"></i></span></button>`).join('') || '<p class="muted">Nenhuma despesa neste mês.</p>'}
        ${loose().length ? '<button class="link" data-act="organize">Organizar os sem categoria</button>' : ''}</section>
      ${calendar()}
      ${top.length ? `<section class="card"><h2>Onde mais gastei</h2>${merchants(top)}</section>` : ''}`;
  },

  tendencias() {
    const keys = lastMonths(S.range), t = C.today();
    const data = keys.map((k) => ({ k, ...C.monthSummary(S.tx, k, S.categories) }));
    const active = data.filter((d) => d.receitas || d.despesas);
    const head = `<div class="seg range" data-glide="range" role="group" aria-label="Período">${[6, 12].map((n) => `<button data-act="range" data-id="${n}" aria-pressed="${n === S.range}">${n} meses</button>`).join('')}</div>`;
    if (!active.length) return `${head}<div class="card muted">Nenhum movimento neste período.</div>`;
    const sum = (f) => active.reduce((s, d) => s + d[f], 0);
    const rate = sum('receitas') > 0 ? Math.round(sum('resultado') / sum('receitas') * 100) : null;
    const labels = keys.map((k, i) => (S.range === 6 || (keys.length - 1 - i) % 2 === 0 ? shortMonth(k) : ''));
    const titles = keys.map((k) => monthName(k)), at = keys.length - 1;
    const first = S.tx.at(-1)?.date.slice(0, 7) ?? S.month;
    const evolution = (type) => keys.map((k) => (k < first || k > t.slice(0, 7) ? null
      : S.accounts.filter((a) => a.type === type).reduce((s, a) => s + C.balance(a, S.tx, k === t.slice(0, 7) ? t : `${k}-31`), 0)));
    const saldo = [{ name: 'Contas', color: 's1', area: true, values: evolution('conta') }];
    if (investments().length) saldo.push({ name: 'Investimentos', color: 's3', values: evolution('investimento') });
    const cmp = C.compareToAverage(S.tx, S.month, S.categories);
    return `${head}
      <section class="card feature"><div class="tiles pair"><div><span class="muted">Despesa média mensal</span><b class="num">${C.money(Math.round(sum('despesas') / active.length))}</b></div><div><span class="muted">${rate !== null && rate < 0 ? 'Gastei além da receita' : 'Sobrou da receita'}</span><b class="num ${rate < 0 ? 'bad' : ''}">${rate === null ? '–' : `${Math.abs(rate)}%`}</b></div></div></section>
      <section class="card"><h2>Receitas e despesas</h2>${chart('fluxo', { type: 'group', labels, titles, at, width: chartWidth(), money: C.money, label: 'Receitas e despesas por mês',
        series: [{ name: 'Receitas', color: 's1', values: data.map((d) => d.receitas) }, { name: 'Despesas', color: 's2', values: data.map((d) => d.despesas) }],
        note: (i) => (data[i].receitas || data[i].despesas ? `${data[i].resultado < 0 ? 'Faltou' : 'Sobrou'} ${C.money(Math.abs(data[i].resultado))}` : 'Sem movimento') })}
        ${table(['Mês', 'Receitas', 'Despesas'], data.map((d) => [shortMonth(d.k), C.money(d.receitas), C.money(d.despesas)]))}</section>
      ${saldo[0].values.some((v) => v !== null) ? `<section class="card"><h2>Evolução do saldo</h2>${chart('saldo', { type: 'line', labels, titles, at: Math.max(0, keys.findLastIndex((k) => k <= t.slice(0, 7))), width: chartWidth(), money: C.money, label: 'Saldo no fim de cada mês', series: saldo, note: (i) => (keys[i] === t.slice(0, 7) ? 'Posição de hoje' : 'No fim do mês') })}
        ${table(['Mês', ...saldo.map((x) => x.name)], keys.map((k, i) => [shortMonth(k), ...saldo.map((x) => (x.values[i] === null ? '–' : C.money(x.values[i])))]))}</section>` : ''}
      <section class="card"><h2>Este mês contra a média</h2><p class="muted">${cmp.months ? `Gastos de ${monthName(S.month)}${S.month === t.slice(0, 7) ? ', ainda em andamento,' : ''} comparados à média ${cmp.months === 1 ? 'do mês anterior' : `dos ${cmp.months} meses anteriores com movimento`}.` : 'É preciso ter pelo menos um mês anterior com movimento.'}</p>
        ${cmp.rows.slice(0, 8).map((x) => `<button class="row" data-act="cat-detail" data-id="${esc(x.id)}"><span>${esc(category(x.id)?.name ?? 'Sem categoria')}<small>${C.money(x.value)} · média ${C.money(x.average)}</small></span><span class="num ${x.diff > 0 ? 'bad' : 'good'}">${x.diff > 0 ? '▲' : '▼'} ${C.money(Math.abs(x.diff))}<small>${x.diff > 0 ? 'acima' : 'abaixo'}</small></span></button>`).join('')}</section>`;
  },

  cartoes() {
    if (!cards().length) return '<div class="card"><h2>Nenhum cartão cadastrado</h2><p class="muted">Cadastre um cartão para ver as próximas faturas e as parcelas.</p><button class="primary" data-act="new-account">Criar cartão</button></div>';
    const key = cards().map((a) => C.invoiceKey(C.today(), a.closeDay, a.dueDay)).sort()[0];
    const next = C.upcomingInvoices(S.tx, cards(), key);
    const pending = cards().flatMap((a) => C.pendingInstallments(S.tx, a)).filter((p) => p.end >= key);
    // Conta só as parcelas que ainda não venceram, mesmo que a última fatura importada seja antiga.
    const months = (p) => next.length && Array.from({ length: p.left }, (_, i) => C.addMonthKey(p.from, i + 1)).filter((k) => k >= key).length;
    const total = pending.reduce((s, p) => s + p.amount * months(p), 0);
    const open = cards().reduce((s, a) => s - C.balance(a, S.tx), 0);
    return `<section class="card feature"><div class="tiles pair"><div><span class="muted">Já lançado em aberto</span><b class="num">${C.money(open)}</b></div><div><span class="muted">Parcelas previstas</span><b class="num">${C.money(total)}</b></div></div></section>
      <section class="card"><h2>Próximas faturas</h2>${chart('faturas', { type: 'stack', labels: next.map((m) => shortMonth(m.key)), titles: next.map((m) => `Vence em ${monthName(m.key)}`), at: 0, width: chartWidth(), money: C.money, label: 'Valor das próximas faturas',
        series: [{ name: 'Lançado', color: 's1', values: next.map((m) => m.booked) }, { name: 'Parcelas previstas', color: 's2', values: next.map((m) => m.planned) }], note: (i) => `Total: ${C.money(next[i].booked + next[i].planned)}` })}
        <p class="muted">As parcelas previstas são calculadas pela última fatura importada. Novas compras não estão incluídas.</p>
        ${table(['Vencimento', 'Lançado', 'Previsto'], next.map((m) => [shortMonth(m.key), C.money(m.booked), C.money(m.planned)]))}</section>
      ${pending.length ? `<section class="card"><h2>Parcelas em andamento</h2>${pending.map((p) => { const left = months(p); return `<button class="row" data-act="find" data-id="${esc(p.name)}"><span>${esc(p.name)}<small>${left === 1 ? 'Falta 1 parcela' : `Faltam ${left} parcelas`} de ${C.money(p.amount)} · até ${monthName(p.end, { month: 'short', year: 'numeric' })}</small><span class="meter"><i style="width:${(p.of - left) / p.of * 100}%"></i></span></span><span class="num">${C.money(p.amount * left)}</span></button>`; }).join('')}</section>` : ''}`;
  },
};

/**
 * Cor de cada categoria: as 7 de maior gasto em todo o histórico têm cor própria e as demais ficam em
 * cinza. Assim a cor é a mesma em qualquer mês.
 */
let palette = { tx: null, map: new Map() };
function color(id) {
  if (palette.tx !== S.tx) {
    const all = [...C.monthSummary(S.tx, '', S.categories).byCategory].filter(([k, v]) => k && v > 0).sort((a, b) => b[1] - a[1]);
    palette = { tx: S.tx, map: new Map(all.slice(0, 7).map(([k], i) => [k, `s${i + 1}`])) };
  }
  return palette.map.get(id) ?? 's0';
}

let slices = [];
function ringCard(cats) {
  if (!cats.length) return '';
  const own = cats.filter(([id]) => color(id) !== 's0').sort((a, b) => color(a[0]).localeCompare(color(b[0])));
  const rest = cats.filter(([id]) => color(id) === 's0'), total = cats.reduce((s, [, v]) => s + v, 0);
  slices = own.map(([id, value]) => ({ id, value, color: color(id), name: category(id)?.name ?? 'Sem categoria' }));
  if (rest.length) slices.push({ id: rest.length === 1 ? rest[0][0] : '*', value: rest.reduce((s, [, v]) => s + v, 0), color: 's0', name: rest.length === 1 ? category(rest[0][0])?.name ?? 'Sem categoria' : `Outras ${rest.length}` });
  slices.total = total;
  return `<div class="ringbox">${ring(slices.map((x) => ({ id: esc(x.id), color: x.color, value: x.value, label: esc(`${x.name}: ${C.money(x.value)}`) })))}
    <div class="center" aria-live="polite"><span class="muted"></span><b class="num"></b><button class="link" data-act="slice-detail"></button></div></div>`;
}

function showSlice(id) {
  const x = slices.find((s) => s.id === id), box = $('.ringbox');
  S.slice = x ? id : null;
  pickSlice($('.ring', box), S.slice);
  $('.center span', box).textContent = x ? x.name : 'Total';
  roll($('.center b', box), C.money(x ? x.value : slices.total));
  const b = $('.center button', box);
  b.textContent = x ? `${Math.round(x.value / slices.total * 100)}%${x.id === '*' ? '' : ' · detalhes'}` : 'Toque em uma cor';
  b.disabled = !x || x.id === '*';
}

/** Gasto acumulado dia a dia contra o mês anterior. */
function pace() {
  const t = C.today(), prevKey = C.addMonthKey(S.month, -1), current = S.month === t.slice(0, 7);
  const day = C.dailySpend(S.tx, S.month, S.categories), before = C.dailySpend(S.tx, prevKey, S.categories);
  if (!day.some(Boolean) && !before.some(Boolean)) return '';
  const n = Math.max(day.length, before.length), last = current ? Number(t.slice(8)) : day.length;
  const fit = (l, end) => { const c = C.cumulative(l); return Array.from({ length: n }, (_, i) => (i < end ? c[i] : null)); };
  const a = fit(day, last), b = fit(before, before.length), name = monthName(prevKey, { month: 'long' });
  const note = (i) => {
    if (a[i] === null) return current && i < day.length ? 'Dia ainda não chegou' : '';
    const d = a[i] - (b[i] ?? b[before.length - 1]);
    return d ? `${C.money(Math.abs(d))} ${d > 0 ? 'a mais' : 'a menos'} que em ${name}` : `Igual a ${name}`;
  };
  return `<section class="card"><h2>Ritmo de gastos</h2>${chart('ritmo', { type: 'line', at: last - 1, width: chartWidth(), money: C.money, label: 'Gasto acumulado por dia', note,
    labels: Array.from({ length: n }, (_, i) => ([1, 10, 20, n].includes(i + 1) ? i + 1 : '')), titles: Array.from({ length: n }, (_, i) => `Até o dia ${i + 1}`),
    series: [{ name: monthName(S.month, { month: 'long' }), color: 's1', area: true, values: a }, { name, color: 's0', values: b }] })}
    ${table(['Até o dia', monthName(S.month, { month: 'short' }), monthName(prevKey, { month: 'short' })], [5, 10, 15, 20, 25, n].map((d) => [d, a[d - 1] === null ? '–' : C.money(a[d - 1]), b[d - 1] === null ? '–' : C.money(b[d - 1])]))}</section>`;
}

/** Calendário: quanto mais forte a cor, maior o gasto do dia. */
function calendar() {
  const days = C.dailySpend(S.tx, S.month, S.categories), max = Math.max(...days);
  if (max <= 0) return '';
  const t = C.today();
  const sel = S.day && S.day <= days.length ? S.day : (S.month === t.slice(0, 7) ? days.slice(0, Number(t.slice(8))) : days).findLastIndex((v) => v > 0) + 1 || days.indexOf(max) + 1;
  const date = `${S.month}-${String(sel).padStart(2, '0')}`, list = S.tx.filter((x) => x.date === date);
  const blank = new Date(`${S.month}-01T12:00`).getDay();
  // Raiz quadrada: um dia muito caro não apaga a diferença entre os demais.
  const level = (v) => (v > 0 ? Math.max(1, Math.ceil(Math.sqrt(v / max) * 5)) : 0);
  return `<section class="card"><h2>Gastos por dia</h2><div class="cal" aria-hidden="true">${['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d) => `<span class="muted">${d}</span>`).join('')}</div>
    <div class="cal">${'<span></span>'.repeat(blank)}${days.map((v, i) => `<button class="h${level(v)}" data-act="day" data-id="${i + 1}" aria-pressed="${i + 1 === sel}" aria-label="Dia ${i + 1}: ${C.money(v)}">${i + 1}</button>`).join('')}</div>
    <div class="scale muted" aria-hidden="true">Menos ${[1, 2, 3, 4, 5].map((n) => `<i class="h${n}"></i>`).join('')} Mais</div>
    <div class="bar daysum"><b>${dayName(date)}</b><b class="num">${C.money(days[sel - 1])}</b></div>${list.map(txRow).join('') || '<p class="muted">Nenhum lançamento neste dia.</p>'}</section>`;
}

function categoryDetail(id) {
  const keys = lastMonths(6), values = keys.map((k) => C.monthSummary(S.tx, k, S.categories).byCategory.get(id) ?? 0);
  const name = category(id)?.name ?? 'Sem categoria', budget = category(id)?.budget;
  const top = C.topMerchants(S.tx.filter((t) => t.date.startsWith(S.month) && (t.categoryId ?? '') === id), S.categories);
  sheet(name, `${chart('categoria', { type: 'group', labels: keys.map(shortMonth), titles: keys.map((k) => monthName(k)), at: 5, width: chartWidth(40), money: C.money, label: `${name} por mês`,
    series: [{ name: 'Gasto', color: 's1', values }], note: (i) => (budget ? (values[i] > budget ? `Passou ${C.money(values[i] - budget)} do limite atual` : `Dentro do limite atual de ${C.money(budget)}`) : '') })}
    <h2 style="margin-top:20px">Em ${monthName(S.month)}</h2>${merchants(top) || '<p class="muted">Nenhum gasto neste mês.</p>'}
    <button type="button" class="primary" data-act="find" data-id="${esc(name)}">Ver lançamentos</button>`);
}

const loose = () => S.tx.filter((t) => !t.categoryId && t.kind !== 'transferencia');

/** Categoriza de uma vez os lançamentos do mesmo estabelecimento. */
function organize() {
  const groups = new Map();
  let anonymous = 0;
  for (const t of loose()) {
    const k = C.learnKey(C.baseDesc(t.desc));
    if (!k) { anonymous++; continue; }
    const g = groups.get(t.kind + k) ?? { name: C.baseDesc(t.desc), kind: t.kind, total: 0, items: [] };
    g.total += t.amount;
    g.items.push(t);
    groups.set(t.kind + k, g);
  }
  const list = [...groups.values()].sort((a, b) => b.total - a.total);
  sheet('Organizar categorias', `<p class="muted">Confira as sugestões e complete o que faltar.${anonymous ? ` ${anonymous} ${anonymous === 1 ? 'lançamento sem identificação, como Pix enviado, precisa' : 'lançamentos sem identificação, como Pix enviado, precisam'} ser editados um a um em Lançamentos.` : ''}</p>
    ${list.map((g, i) => { const sel = C.suggestCategory(g.name, S.categories, g.kind === 'receita'); return `<div class="org"><span>${esc(g.name)}<small>${g.items.length} ${g.items.length === 1 ? 'lançamento' : 'lançamentos'} · ${C.money(g.total)}</small></span><select name="g${i}" aria-label="Categoria de ${esc(g.name)}"><option value="">Sem categoria</option>${options(S.categories.filter((c) => c.kind === g.kind), sel)}</select></div>`; }).join('')}`,
  list.length ? async (f) => {
    const changed = list.flatMap((g, i) => (f[`g${i}`] ? g.items.map((t) => ({ ...t, categoryId: f[`g${i}`] })) : []));
    need(changed.length, 'Escolha pelo menos uma categoria.');
    await db.put('tx', ...changed);
    await done(`${changed.length} ${changed.length === 1 ? 'lançamento organizado' : 'lançamentos organizados'}`);
  } : null);
}

function txRow(t) {
  const transfer = t.kind === 'transferencia';
  const where = transfer ? `${account(t.accountId)?.name} → ${account(t.toAccountId)?.name}` : `${category(t.categoryId)?.name ?? 'Sem categoria'} · ${account(t.accountId)?.name}`;
  return `<button class="row" data-act="edit-tx" data-id="${esc(t.id)}"><i class="badge" aria-hidden="true">${transfer ? '⇄' : esc(category(t.categoryId)?.name[0] ?? '?')}</i><span>${esc(t.desc || 'Sem descrição')}${t.of && !/\d\s*(\/|de)\s*\d/.test(t.desc) ? ` <span class="muted">${t.n}/${t.of}</span>` : ''}<small>${esc(where)}</small></span><span class="num ${t.kind === 'receita' ? 'good' : ''}">${transfer ? '' : t.kind === 'receita' ? '+' : '−'}${C.money(t.amount)}</span></button>`;
}

const options = (list, sel) => list.map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

// ---------- janelas ----------

let onClose = null;
function sheet(title, body, submit, label = 'Salvar') {
  onClose = null;
  delete dlg.dataset.dirty;
  dlg.innerHTML = `<form novalidate><div class="bar head"><h1>${esc(title)}</h1><button type="button" class="round" data-act="close" aria-label="Fechar">${icon('<path d="M7 7l10 10M17 7L7 17"/>')}</button></div><div class="body">${body}</div><div class="foot"><p class="bad" id="err" role="alert"></p>${submit ? `<button class="primary">${esc(label)}</button>` : ''}</div></form>`;
  const form = $('form', dlg);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = $('.primary:not([type])', form);
    if (!b || b.disabled) return;
    b.disabled = true;
    try { await submit(Object.fromEntries(new FormData(form)), form); }
    catch (x) {
      console.error(x);
      const msg = x.message || 'Não foi possível concluir.', err = $('#err', dlg);
      if (dlg.open && err) err.textContent = msg; else { dlg.close(); toast(msg); }
    }
    b.disabled = false;
  };
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
  dlg.querySelectorAll('.seg').forEach((box) => glide(box, true));
}
dlg.addEventListener('close', () => { const f = onClose; onClose = null; f?.(); });
// Tocar fora fecha, desde que nada tenha sido preenchido.
dlg.addEventListener('click', (e) => { if (e.target === dlg && !dlg.dataset.dirty) dlg.close(); });
// No iPhone o teclado cobre a parte de baixo da tela: sobe a janela para o botão continuar visível.
const vv = window.visualViewport;
vv?.addEventListener('resize', () => {
  const kb = Math.max(0, innerHeight - vv.height);
  dlg.style.setProperty('--kb', `${kb > 100 ? kb : 0}px`);
});
const done = async (msg, undo) => { dlg.close(); await reload(); toast(msg, undo); };
const need = (ok, msg) => { if (!ok) throw new Error(msg); };

const field = (label, input) => `<label class="f">${label}${input}</label>`;
const moneyField = (label, name, v, big = '') => field(label, `<input name="${name}" class="${big}" inputmode="numeric" autocomplete="off" data-money value="${v ? C.money(Math.abs(v)) : ''}" placeholder="R$ 0,00">`);
const readMoney = (s) => Number(String(s).replace(/\D/g, '') || 0);
const seg = (name, opts, sel) => `<div class="seg" data-glide="form">${opts.map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${v === sel ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;

function txSheet(t) {
  if (!S.accounts.length) return accountSheet();
  const isNew = !t;
  const last = S.tx.reduce((a, b) => ((b.at ?? 0) > (a?.at ?? 0) ? b : a), null);
  t ??= { kind: 'despesa', date: C.today(), accountId: last?.accountId ?? S.accounts[0].id, desc: '', amount: 0 };
  sheet(isNew ? 'Novo lançamento' : 'Editar lançamento', `
    ${seg('kind', [['despesa', 'Despesa'], ['receita', 'Receita'], ['transferencia', 'Transferência']], t.kind)}
    ${moneyField('Valor', 'amount', t.amount, 'big')}
    ${field('Descrição', `<input name="desc" maxlength="200" autocomplete="off" value="${esc(t.desc)}">`)}
    <div class="two">${field('Data', `<input type="date" name="date" value="${t.date}">`)}${field('<span id="from">Conta</span>', `<select name="accountId">${options(S.accounts, t.accountId)}</select>`)}</div>
    <div id="cat">${field('Categoria', '<select name="categoryId"></select>')}</div>
    <div id="to">${field('Para', `<select name="toAccountId">${options(S.accounts, t.toAccountId ?? S.accounts.find((a) => a.id !== t.accountId)?.id)}</select>`)}</div>
    ${isNew ? `<div class="two">${field('Repetição', '<select name="mode"><option value="unico">Uma vez</option><option value="parcelado">Dividir em parcelas</option><option value="mensal">Repetir todo mês</option></select>')}<div id="count">${field('Quantidade', '<input name="count" type="number" inputmode="numeric" min="2" max="120" value="2">')}</div></div>` : ''}
    ${isNew ? '' : `<button type="button" class="danger" data-act="del-tx" data-id="${esc(t.id)}">Excluir</button>`}
    ${t.groupId ? `<button type="button" class="danger" data-act="del-group" data-id="${esc(t.id)}">Excluir este e os próximos da série</button>` : ''}`,
  async (f) => {
    const transfer = f.kind === 'transferencia';
    const amount = readMoney(f.amount), count = Number(f.count);
    need(amount > 0, 'Informe o valor.');
    need(C.validDate(f.date), 'Informe uma data válida.');
    need(!transfer || f.accountId !== f.toAccountId, 'Escolha duas contas diferentes.');
    const multi = isNew && f.mode !== 'unico';
    need(!multi || (Number.isInteger(count) && count >= 2 && count <= 120), 'A quantidade deve ser de 2 a 120.');
    need(!multi || f.mode !== 'parcelado' || amount >= count, 'Valor pequeno demais para essa quantidade de parcelas.');
    const next = { ...t, kind: f.kind, amount, desc: f.desc.trim(), date: f.date, accountId: f.accountId, at: t.at ?? Date.now(),
      categoryId: transfer ? '' : f.categoryId, toAccountId: transfer ? f.toAccountId : undefined };
    // Mudou a data ou o cartão: a fatura volta a ser calculada.
    if (next.date !== t.date || next.accountId !== t.accountId) delete next.invoice;
    await db.put('tx', ...C.expandTx(next, isNew ? f.mode : 'unico', count));
    S.month = f.date.slice(0, 7);
    if (S.period && (f.date < S.period.from || f.date > S.period.to)) S.period = null;
    await done('Lançamento salvo');
  });
  const form = $('form', dlg);
  const sync = () => {
    const kind = form.kind.value;
    $('#cat', form).hidden = kind === 'transferencia';
    $('#to', form).hidden = kind !== 'transferencia';
    $('#from', form).textContent = kind === 'transferencia' ? 'De' : 'Conta';
    if (isNew) $('#count', form).hidden = form.mode.value === 'unico';
    if (form.dataset.kind !== kind) {
      form.dataset.kind = kind;
      // Receita também aceita categoria de despesa: é o estorno, que abate o gasto.
      form.categoryId.innerHTML = '<option value="">Sem categoria</option>' + (kind === 'receita'
        ? `${options(S.categories.filter((c) => c.kind === 'receita'), t.categoryId)}<optgroup label="Estorno de">${options(S.categories.filter((c) => c.kind === 'despesa'), t.categoryId)}</optgroup>`
        : options(S.categories.filter((c) => c.kind === 'despesa'), t.categoryId));
    }
  };
  form.onchange = sync;
  sync();
  if (isNew) form.amount.focus();
}

function accountSheet(a) {
  const isNew = !a;
  a ??= { type: 'conta', name: '', initial: 0, closeDay: 1, dueDay: 10 };
  const dayInput = (n, v) => `<input name="${n}" type="number" inputmode="numeric" min="1" max="31" value="${v ?? ''}">`;
  sheet(isNew ? 'Nova conta' : 'Editar conta', `
    ${isNew ? seg('type', [['conta', 'Conta'], ['cartao', 'Cartão'], ['investimento', 'Investimento']], a.type) : ''}
    ${field('Nome', `<input name="name" maxlength="60" autocomplete="off" value="${esc(a.name)}">`)}
    <div data-for="conta">${moneyField('Saldo inicial, antes do primeiro lançamento', 'balance', a.initial)}<label class="check"><input type="checkbox" name="neg" ${a.initial < 0 ? 'checked' : ''}>Saldo negativo</label></div>
    <div data-for="cartao"><div class="two">${field('Dia do fechamento', dayInput('closeDay', a.closeDay))}${field('Dia do vencimento', dayInput('dueDay', a.dueDay))}</div>
    ${moneyField('Dívida anterior ao primeiro lançamento', 'debt', a.initial)}</div>
    ${isNew ? '' : `<button type="button" class="danger" data-act="del-account" data-id="${esc(a.id)}">Excluir</button>`}`,
  async (f) => {
    const type = f.type ?? a.type, card = type === 'cartao';
    need(f.name.trim(), 'Informe o nome.');
    const closeDay = Number(f.closeDay), dueDay = Number(f.dueDay);
    const ok = (d) => Number.isInteger(d) && d >= 1 && d <= 31;
    need(!card || (ok(closeDay) && ok(dueDay)), 'Os dias devem ser de 1 a 31.');
    const v = readMoney(card ? f.debt : f.balance);
    await db.put('accounts', { id: a.id ?? C.uid(), type, name: f.name.trim(), initial: (card || f.neg) && v ? -v : v, ...(card ? { closeDay, dueDay } : {}) });
    await done('Conta salva');
  });
  const form = $('form', dlg);
  const sync = () => dlg.querySelectorAll('[data-for]').forEach((e) => { e.hidden = (e.dataset.for === 'cartao') !== ((isNew ? form.type.value : a.type) === 'cartao'); });
  form.onchange = sync;
  sync();
}

function categorySheet(c) {
  const isNew = !c;
  c ??= { kind: 'despesa', name: '' };
  sheet(isNew ? 'Nova categoria' : 'Editar categoria', `
    ${isNew ? seg('kind', [['despesa', 'Despesa'], ['receita', 'Receita']], c.kind) : ''}
    ${field('Nome', `<input name="name" maxlength="60" autocomplete="off" value="${esc(c.name)}">`)}
    <div id="limit">${moneyField('Limite por mês (opcional)', 'budget', c.budget)}</div>
    ${isNew ? '' : `<button type="button" class="danger" data-act="del-category" data-id="${esc(c.id)}">Excluir</button>`}`,
  async (f) => {
    need(f.name.trim(), 'Informe o nome.');
    const kind = f.kind ?? c.kind;
    await db.put('categories', { id: c.id ?? C.uid(), kind, name: f.name.trim(), budget: (kind === 'despesa' && readMoney(f.budget)) || null });
    await done('Categoria salva');
  });
  const form = $('form', dlg);
  const sync = () => { $('#limit', form).hidden = (isNew ? form.kind.value : c.kind) !== 'despesa'; };
  form.onchange = sync;
  sync();
}

function invoiceSheet(a, key) {
  const items = C.invoiceItems(S.tx, a, key);
  const total = -items.reduce((s, x) => s + C.signed(x), 0);
  const nav = (n, l, s) => `<button type="button" data-act="invoice" data-id="${esc(a.id)}" data-key="${C.addMonthKey(key, n)}" aria-label="${l}">${s}</button>`;
  sheet(a.name, `<div class="month">${nav(-1, 'Fatura anterior', '‹')}<b>Vence em ${shortDate(C.invoiceDue(key, a.dueDay))}</b>${nav(1, 'Próxima fatura', '›')}</div>
    <div class="hero num">${big(total)}</div><p class="muted">Para registrar o pagamento, lance uma transferência da conta para o cartão.</p>${items.map(txRow).join('') || '<p class="muted">Nenhuma compra nesta fatura.</p>'}`);
}

// ---------- importação ----------

let imp = null;

function importSheet() {
  if (!S.accounts.length) return accountSheet();
  sheet('Importar arquivo', `
    ${field('Conta ou cartão do arquivo', `<select name="accountId">${options(S.accounts, S.account)}</select>`)}
    ${field('Arquivo', '<input type="file" name="file" class="file">')}
    <p class="muted">Extrato em OFX ou CSV e fatura em PDF. O arquivo é lido no próprio aparelho e não é enviado a lugar nenhum. Você confere tudo antes de salvar.</p>`,
  async (f) => {
    const file = f.file, acc = account(f.accountId);
    need(file?.size, 'Escolha o arquivo.');
    need(file.size < 30e6, 'Arquivo grande demais (máximo de 30 MB).');
    const buffer = await file.arrayBuffer();
    const head = I.decodeText(buffer.slice(0, 1024));
    imp = { acc, flip: false, lines: null, due: null, total: null, advance: 0 };
    if (head.includes('%PDF-')) {
      const lines = await I.readPDF(buffer, askPassword);
      if (!lines) return;
      need(lines.length, 'Este PDF não tem texto (parece ser uma imagem digitalizada).');
      Object.assign(imp, { lines, ...I.readInvoiceHeader(lines) });
    } else {
      const text = I.decodeText(buffer);
      const r = /<STMTTRN>|<OFX>/i.test(text) ? I.parseOFX(text) : I.parseCSV(text);
      need(r.rows.length, 'Nenhum lançamento encontrado no arquivo.');
      Object.assign(imp, r);
      // Fatura de cartão em CSV costuma trazer compras com valor positivo.
      imp.flip = acc.type === 'cartao' && r.rows.filter((x) => x.amount > 0).length > r.rows.length / 2;
    }
    prepare();
    review();
  }, 'Continuar');
}

function askPassword(wrong) {
  return new Promise((resolve) => {
    sheet('PDF com senha', `${wrong ? '<p class="bad">Senha incorreta.</p>' : ''}${field('Senha do arquivo', '<input type="password" name="pw" autocomplete="off">')}<p class="muted">Geralmente são os primeiros dígitos do CPF. A senha não é guardada.</p>`,
      async (f) => { need(f.pw, 'Informe a senha.'); onClose = null; resolve(f.pw); $('.body', dlg).innerHTML = '<p>Lendo o arquivo…</p>'; }, 'Abrir');
    onClose = () => resolve(null);
  });
}

/** Monta as linhas da conferência com sugestões de categoria e marcação de repetidos. */
function prepare() {
  const { acc } = imp;
  if (imp.lines) {
    const r = imp.due ? I.parseInvoiceLines(imp.lines, { due: imp.due, card: acc.type === 'cartao' ? acc : null }) : { rows: [], skipped: 0 };
    if (acc.type !== 'cartao') r.rows.forEach((x) => { delete x.invoice; });
    Object.assign(imp, r);
  }
  const known = new Map();
  for (const t of S.tx) {
    const k = C.learnKey(t.desc);
    if (k && !known.has(k) && (t.categoryId || t.kind === 'transferencia')) known.set(k, t);
  }
  const isCard = acc.type === 'cartao';
  const rows = imp.rows.map((r) => ({ ...r, amount: imp.flip ? -r.amount : r.amount }));
  imp.items = I.markDuplicates(rows, S.tx, acc.id).map((r) => {
    const n = C.normalize(r.desc);
    const payment = isCard ? r.amount > 0 && I.PAYMENT.test(n)
      : r.amount < 0 && (/fatura (de |do )?cartao/.test(n) || (I.PAYMENT.test(n) && /fatura|cartao/.test(n)));
    const invest = !isCard && !payment && I.INVEST.test(n);
    const prev = known.get(C.learnKey(r.desc));
    const other = prev?.kind === 'transferencia' && (prev.accountId === acc.id ? prev.toAccountId : prev.accountId);
    let cat = other ? (other === acc.id ? '' : `T:${other}`) : prev?.categoryId ?? '';
    if (payment && !isCard && !cat && cards().length === 1) cat = `T:${cards()[0].id}`;
    if (!cat && !payment && !invest) cat = C.suggestCategory(r.desc, S.categories, r.amount > 0);
    if (invest && !cat && investments().length === 1) cat = `T:${investments()[0].id}`;
    return { ...r, cat, payment, invest, on: !r.imported && !r.similar && !(payment && isCard) };
  });
}

function review() {
  const { acc, items } = imp;
  const isCard = acc.type === 'cartao';
  const sum = -items.filter((r) => !(r.payment && isCard)).reduce((s, r) => s + r.amount, 0);
  const pick = (r) => {
    const opts = (l) => l.map((c) => `<option value="${esc(c.id)}" ${c.id === r.cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const kind = (k) => S.categories.filter((c) => c.kind === k);
    return `<option value="">Sem categoria</option>${r.amount > 0 ? `${opts(kind('receita'))}<optgroup label="Estorno de">${opts(kind('despesa'))}</optgroup>` : opts(kind('despesa'))}
      <optgroup label="Transferência ${r.amount > 0 ? 'de' : 'para'}">${S.accounts.filter((a) => a.id !== acc.id).map((a) => `<option value="T:${esc(a.id)}" ${r.cat === `T:${a.id}` ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</optgroup>`;
  };
  const why = (r) => (r.imported ? 'Já importado' : r.similar ? 'Parecido com um lançamento existente' : r.payment && isCard ? 'Pagamento da fatura: entra pelo extrato da conta'
    : r.payment && !cards().length ? 'Cadastre o cartão antes, para não contar como despesa'
      : r.invest && !investments().length ? 'Cadastre uma conta de investimento antes, para não contar como receita ou despesa' : '');
  let check = '';
  if (imp.lines && isCard && imp.due) {
    check = imp.total == null ? '<div class="notice">Não encontrei o total impresso na fatura. Confira a soma com o PDF.</div>'
      : imp.total + imp.advance === sum ? `<p class="good"><b>✓ A soma confere com o total da fatura.</b>${imp.advance ? `<br><span class="muted">${C.money(sum)} em compras − ${C.money(imp.advance)} pagos antes do fechamento = ${C.money(imp.total)}</span>` : ''}</p>`
        : `<div class="notice"><b>A soma não confere.</b> Fatura: ${C.money(imp.total + imp.advance)}. Lido: ${C.money(sum)}. Diferença: ${C.money(imp.total + imp.advance - sum)}. Pode faltar compra ou haver saldo anterior, juros ou valores que não são compras.</div>`;
  }
  sheet('Conferir importação', `
    <p>${esc(acc.name)}: ${items.length} ${items.length === 1 ? 'item encontrado' : 'itens encontrados'}${imp.skipped ? `, ${imp.skipped} ${imp.skipped === 1 ? 'linha ignorada' : 'linhas ignoradas'}` : ''}. ${isCard ? 'Total de compras' : 'Saídas menos entradas'}: <b class="num">${C.money(sum)}</b></p>
    ${imp.lines ? field(isCard ? 'Vencimento da fatura' : 'Data final do extrato', `<input type="date" data-in="due" value="${imp.due ?? ''}">`) : ''}
    ${imp.lines && !imp.due ? '<p class="bad">Informe a data acima para ler os lançamentos.</p>' : check}
    ${imp.lines && imp.due && !items.length ? '<p class="bad">Não reconheci o formato deste PDF. Nenhum lançamento será gravado.</p>' : ''}
    ${items.length ? '<p class="muted">Ao escolher uma categoria, os itens iguais ainda sem categoria recebem a mesma.</p>' : ''}<label class="check"><input type="checkbox" data-in="flip" ${imp.flip ? 'checked' : ''}>Inverter entradas e saídas</label>
    ${items.map((r, i) => `<div class="imp ${r.on ? '' : 'off'}"><label><input type="checkbox" data-in="on" data-i="${i}" ${r.on ? 'checked' : ''}><span>${esc(r.desc)}<small>${shortDate(r.date)}${why(r) ? ` · ${why(r)}` : ''}</small></span><span class="num ${r.amount > 0 ? 'good' : ''}">${r.amount > 0 ? '+' : '−'}${C.money(Math.abs(r.amount))}</span></label><select data-in="cat" data-i="${i}" aria-label="Categoria">${pick(r)}</select></div>`).join('')}`,
  async () => {
    const list = items.filter((r) => r.on);
    need(list.length, 'Nenhum item selecionado.');
    const at = Date.now();
    await db.put('tx', ...list.map((r) => {
      const base = { id: C.uid(), date: r.date, desc: r.desc.slice(0, 200), amount: Math.abs(r.amount), importKey: r.importKey, at,
        ...(r.of ? { n: r.n, of: r.of } : {}) };
      if (r.cat.startsWith('T:')) {
        const other = r.cat.slice(2);
        return { ...base, kind: 'transferencia', categoryId: '', accountId: r.amount < 0 ? acc.id : other, toAccountId: r.amount < 0 ? other : acc.id };
      }
      return { ...base, kind: r.amount < 0 ? 'despesa' : 'receita', accountId: acc.id, categoryId: r.cat, ...(r.invoice ? { invoice: r.invoice } : {}) };
    }));
    const dates = list.map((r) => r.date).sort(), from = dates[0], to = dates.at(-1);
    S.month = to.slice(0, 7);
    // Arquivo que passa de um mês para outro: mostra tudo o que acabou de entrar.
    S.period = from.slice(0, 7) === S.month ? null : { id: 'livre', from, to, label: rangeLabel(from, to) };
    S.tab = 'lancamentos';
    await done(`${list.length} ${list.length === 1 ? 'lançamento importado' : 'lançamentos importados'}`);
  }, 'Importar selecionados');
}

// ---------- backup ----------

async function backup() {
  const data = { app: 'controle-financeiro', version: 1, exportedAt: new Date().toISOString(), accounts: S.accounts, categories: S.categories, tx: S.tx };
  const file = new File([JSON.stringify(data)], `backup-financeiro-${C.today()}.json`, { type: 'application/json' });
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); }
    catch (e) { if (e.name === 'AbortError') return; throw e; }
  } else {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  await db.put('meta', { id: 'backup', value: Date.now() });
  await reload();
  toast('Backup gerado');
}

function settings() {
  const last = byId(S.meta, 'backup')?.value;
  sheet('Ajustes', `
    <h2 style="margin-top:12px">Backup</h2><p class="muted">Os dados ficam só neste aparelho. Remover o app da Tela de Início apaga tudo. Último backup: ${last ? new Date(last).toLocaleDateString('pt-BR') : 'nunca'}.</p>
    <button type="button" class="primary" data-act="backup">Fazer backup</button>
    ${field('Restaurar um backup', '<input type="file" name="file" class="file">')}
    <p class="muted">Restaurar substitui todos os dados atuais. O arquivo de backup não é criptografado: guarde em local seguro.</p>
    <button type="button" class="danger" data-act="wipe">Apagar todos os dados</button>`,
  async (f) => {
    need(f.file?.size, 'Escolha o arquivo de backup.');
    let json;
    try { json = JSON.parse(await f.file.text()); } catch { throw new Error('Este arquivo não é um backup do app.'); }
    const data = C.validateBackup(json);
    if (!confirm(`Substituir os ${S.tx.length} lançamentos atuais pelos ${data.tx.length} do backup? Não dá para desfazer.`)) return;
    await db.replaceAll(data);
    await done('Backup restaurado');
  }, 'Restaurar');
}

function wipe() {
  sheet('Apagar todos os dados', `
    <p>Serão apagados deste aparelho ${S.tx.length} ${S.tx.length === 1 ? 'lançamento' : 'lançamentos'}, ${S.accounts.length} ${S.accounts.length === 1 ? 'conta' : 'contas'}, os limites e as categorias que você criou. O app volta a ficar como recém-instalado.</p>
    <p class="muted">Não dá para desfazer. Os extratos, faturas e backups salvos no app Arquivos não são apagados.</p>
    <button type="button" class="link" data-act="backup">Fazer backup antes</button>`,
  null);
  $('.foot', dlg).insertAdjacentHTML('beforeend', slider('Deslize para apagar tudo'));
  bindSlider($('.slide', dlg), () => confirm('Apagar todos os dados do app? Não dá para desfazer.'), async () => {
    await db.reset(defaultCategories());
    imp = null;
    Object.assign(S, { tab: 'resumo', month: C.today().slice(0, 7), search: '', account: '', dash: 'mes', range: 6, day: 0, period: null, pass: '', slice: null });
    await done('Todos os dados foram apagados');
    scrollTo(0, 0);
  });
}

// ---------- eventos ----------

const ACTIONS = {
  close: () => dlg.close(),
  tab: (id) => { S.tab = id; S.search = ''; S.account = ''; render(); scrollTo(0, 0); },
  month: (n) => { S.month = C.addMonthKey(S.month, Number(n)); S.day = 0; render(); },
  period: periodSheet,
  'period-clear': () => setPeriod(null),
  preset: (id) => setPeriod(C.periodPresets(C.today()).find((p) => p.id === id)),
  'pick-month': (k) => { S.month = k; S.day = 0; setPeriod(null); },
  more: () => { S.limit += 300; render(); },
  dash: (id) => { S.dash = id; render(); },
  range: (n) => { S.range = Number(n); render(); },
  slice: (id) => showSlice(S.slice === id ? null : id),
  'slice-detail': () => categoryDetail(S.slice),
  pass: (id) => {
    const same = $(`.strip[data-id="${CSS.escape(id)}"]`).getAttribute('aria-expanded') === 'true';
    if (same) return;
    S.pass = id;
    for (const b of document.querySelectorAll('.strip')) {
      b.setAttribute('aria-expanded', b.dataset.id === id);
      b.nextElementSibling.inert = b.dataset.id !== id;
    }
  },
  'fix-balance': fixBalance,
  statement: (id) => { S.tab = 'lancamentos'; S.account = id; S.search = ''; render(); scrollTo(0, 0); },
  day: (n) => { S.day = Number(n); render(); },
  'cat-detail': categoryDetail,
  organize,
find: (name) => { if (dlg.open) dlg.close(); S.period = S.tab === 'resumo' && S.dash === 'cartoes' ? C.periodPresets(C.today()).at(-1) : null; S.limit = 300; S.tab = 'lancamentos'; S.search = name; S.account = ''; render(); scrollTo(0, 0); },
  'new-tx': () => txSheet(),
  'edit-tx': (id) => txSheet(byId(S.tx, id)),
  'new-account': () => accountSheet(),
  'edit-account': (id) => accountSheet(account(id)),
  'new-category': () => categorySheet(),
  'edit-category': (id) => categorySheet(category(id)),
  invoice: (id, el) => invoiceSheet(account(id), el.dataset.key),
  import: importSheet,
  settings,
  wipe,
  backup,
  'del-tx': async (id) => {
    const t = byId(S.tx, id);
    await db.remove('tx', id);
    await done('Lançamento excluído', () => db.put('tx', t));
  },
  'del-group': async (id) => {
    const t = byId(S.tx, id);
    const list = S.tx.filter((x) => x.groupId === t.groupId && x.date >= t.date);
    await db.remove('tx', ...list.map((x) => x.id));
    await done(`${list.length} ${list.length === 1 ? 'lançamento excluído' : 'lançamentos excluídos'}`, () => db.put('tx', ...list));
  },
  'del-account': async (id) => {
    need(!S.tx.some((t) => t.accountId === id || t.toAccountId === id), 'Esta conta tem lançamentos. Exclua-os antes.');
    if (confirm('Excluir esta conta?')) { await db.remove('accounts', id); await done('Conta excluída'); }
  },
  'del-category': async (id) => {
    const used = S.tx.filter((t) => t.categoryId === id);
    if (!confirm(`Excluir esta categoria?${used.length ? ` ${used.length} lançamentos ficarão sem categoria.` : ''}`)) return;
    if (used.length) await db.put('tx', ...used.map((t) => ({ ...t, categoryId: '' })));
    await db.remove('categories', id);
    await done('Categoria excluída');
  },
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  try { await ACTIONS[el.dataset.act](el.dataset.id, el); }
  catch (x) {
    console.error(x);
    const err = dlg.open && $('#err', dlg);
    if (err) err.textContent = x.message; else toast(x.message || 'Não foi possível concluir.');
  }
});

document.addEventListener('toggle', (e) => { if (e.target.matches?.('.comp')) S.comp = e.target.open; }, true);

// Fatias do anel são SVG: Enter e espaço precisam ser tratados.
document.addEventListener('keydown', (e) => {
  if (!e.target.matches?.('.hit') || !['Enter', ' '].includes(e.key)) return;
  e.preventDefault();
  ACTIONS.slice(e.target.dataset.id);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (dlg.contains(el)) dlg.dataset.dirty = '1';
  if ('money' in el.dataset) {
    const v = Number(el.value.replace(/\D/g, '').slice(0, 13));
    el.value = v ? C.money(v) : '';
  } else if (el.dataset.in === 'search') {
    S.search = el.value;
    render();
    const n = $('[data-in=search]');
    n.focus();
    n.setSelectionRange(n.value.length, n.value.length);
  }
});

document.addEventListener('change', (e) => {
  const el = e.target, row = imp?.items?.[el.dataset.i];
  const seg = el.closest('dialog .seg');
  if (seg) glide(seg);
  switch (el.dataset.in) {
    case 'account': S.account = el.value; render(); break;
    case 'on': row.on = el.checked; el.closest('.imp').classList.toggle('off', !row.on); break;
    case 'cat': {
      row.cat = el.value;
      const key = C.learnKey(row.desc);
      if (!key) break;
      imp.items.forEach((r, i) => {
        if (r.cat || Math.sign(r.amount) !== Math.sign(row.amount) || C.learnKey(r.desc) !== key) return;
        r.cat = row.cat;
        $(`select[data-i="${i}"]`, dlg).value = r.cat;
      });
      break;
    }
    case 'flip': imp.flip = el.checked; prepare(); review(); break;
    case 'due': if (C.validDate(el.value)) { imp.due = el.value; prepare(); review(); } break;
  }
});

// Girar o aparelho ou mudar a largura refaz os gráficos no tamanho certo.
let width = innerWidth, resizeTimer;
addEventListener('resize', () => {
  if (innerWidth === width) return;
  width = innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(render, 150);
});

// ---------- início ----------

(async () => {
  try {
    const { categories, meta } = await db.loadAll();
    if (!categories.length && !byId(meta, 'seed')) {
      await db.reset(defaultCategories());
    }
    await reload();
    navigator.storage?.persist?.();
  } catch (e) {
    console.error(e);
    $('#view').innerHTML = '<div class="card"><h2>Não foi possível abrir os dados</h2><p>Feche e abra o app. Se estiver em navegação privada, use uma aba normal.</p></div>';
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
})();
