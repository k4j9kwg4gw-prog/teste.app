// Regras de negócio puras (sem DOM nem banco). Valores sempre em centavos inteiros.

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);

const pad = (n) => String(n).padStart(2, '0');
export const daysInMonth = (y, m) => new Date(y, m, 0).getDate();
export const isoDate = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export const today = () => {
  const d = new Date();
  return isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

export function validDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  if (!m) return false;
  const [y, mo, d] = m.slice(1).map(Number);
  return y >= 1970 && y <= 2200 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function addMonthKey(key, n) {
  const [y, m] = key.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}

/** Soma meses preservando o dia, limitado ao último dia do mês de destino. */
export function addMonths(date, n) {
  const key = addMonthKey(date.slice(0, 7), n);
  const [y, m] = key.split('-').map(Number);
  return `${key}-${pad(Math.min(Number(date.slice(8)), daysInMonth(y, m)))}`;
}

export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Atalhos de período da lista de lançamentos (datas inclusivas). */
export const periodPresets = (now) => [
  { id: '7', label: 'Últimos 7 dias', from: addDays(now, -6), to: now },
  { id: '30', label: 'Últimos 30 dias', from: addDays(now, -29), to: now },
  { id: '90', label: 'Últimos 90 dias', from: addDays(now, -89), to: now },
  { id: 'ano', label: 'Este ano', from: `${now.slice(0, 4)}-01-01`, to: `${now.slice(0, 4)}-12-31` },
  { id: 'tudo', label: 'Tudo', from: '1970-01-01', to: '2200-12-31' },
];

/** Lê valor monetário e devolve centavos. dotDecimal: ponto sozinho é sempre decimal (OFX). */
export function parseAmount(text, dotDecimal = false) {
  let s = String(text ?? '').replace(/R\$|\s|\u00a0/g, '').replace(/[−–]/g, '-');
  const negative = /^-|-$|^\(.*\)$|D$/i.test(s);
  s = s.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.');
  let decimal = '';
  if (comma >= 0 && dot >= 0) decimal = comma > dot ? ',' : '.';
  else if (comma >= 0) decimal = ',';
  else if (dot >= 0) {
    const thousands = s.indexOf('.') !== dot || s.length - dot - 1 === 3;
    decimal = thousands && !dotDecimal ? '' : '.';
  }
  const at = decimal ? s.lastIndexOf(decimal) : s.length;
  const int = s.slice(0, at).replace(/\D/g, '') || '0';
  const frac = s.slice(at).replace(/\D/g, '');
  const cents = Math.round(Number(`${int}.${frac || 0}`) * 100);
  return Number.isSafeInteger(cents) ? (negative ? -cents : cents) : null;
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const money = (cents) => brl.format((cents || 0) / 100).replace('-R$', '−R$');

/** Divide o total em n parcelas; os centavos que sobram vão para as primeiras. */
export function splitInstallments(total, n) {
  const base = Math.floor(total / n), rest = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

/** Gera os lançamentos de um formulário: único, parcelado ou repetido mensalmente. */
export function expandTx(tx, mode, count) {
  if (mode === 'unico' || count < 2) return [{ ...tx, id: tx.id ?? uid() }];
  const groupId = uid();
  const values = mode === 'parcelado' ? splitInstallments(tx.amount, count) : Array(count).fill(tx.amount);
  return values.map((amount, i) => ({
    ...tx, id: uid(), amount, groupId, date: addMonths(tx.date, i),
    ...(mode === 'parcelado' ? { n: i + 1, of: count } : {}),
  }));
}

/** Mês (AAAA-MM) de vencimento da fatura em que cai uma compra. Compra no dia do fechamento já vai para a próxima. */
export function invoiceKey(date, closeDay, dueDay) {
  const [y, m, d] = date.split('-').map(Number);
  const close = Math.min(closeDay, daysInMonth(y, m));
  const closing = d >= close ? addMonthKey(date.slice(0, 7), 1) : date.slice(0, 7);
  return dueDay > closeDay ? closing : addMonthKey(closing, 1);
}

export function invoiceDue(key, dueDay) {
  const [y, m] = key.split('-').map(Number);
  return isoDate(y, m, Math.min(dueDay, daysInMonth(y, m)));
}

/** Primeiro dia fora da fatura que vence em `key`. */
export function invoiceClosing(key, closeDay, dueDay) {
  return invoiceDue(dueDay > closeDay ? key : addMonthKey(key, -1), closeDay);
}

/** A fatura informada no PDF prevalece sobre a calculada pela data. */
export const txInvoice = (tx, card) => tx.invoice || invoiceKey(tx.date, card.closeDay, card.dueDay);

export function invoiceItems(txs, card, key) {
  return txs.filter((t) => t.accountId === card.id && t.kind !== 'transferencia' && txInvoice(t, card) === key);
}

/** Efeito do lançamento no saldo de uma conta. */
export function effect(tx, accountId) {
  if (tx.kind === 'transferencia') {
    return (tx.toAccountId === accountId ? tx.amount : 0) - (tx.accountId === accountId ? tx.amount : 0);
  }
  if (tx.accountId !== accountId) return 0;
  return tx.kind === 'receita' ? tx.amount : -tx.amount;
}

/** Saldo até a data (inclusive); sem data, considera tudo. */
export function balance(account, txs, until) {
  return txs.reduce((s, t) => (until && t.date > until ? s : s + effect(t, account.id)), account.initial || 0);
}

/**
 * Como o saldo do conjunto de contas foi de `opening` (véspera de `from`) a `closing` (fim de `to`).
 * Transferência entre contas do próprio conjunto se anula; as demais são separadas pelo tipo da outra conta.
 */
export function balanceBreakdown(txs, accounts, scope, from, to) {
  const ids = new Set(scope.map((a) => a.id)), types = new Map(accounts.map((a) => [a.id, a.type]));
  const total = (until) => scope.reduce((s, a) => s + balance(a, txs, until), 0);
  const r = { opening: total(addDays(from, -1)), entradas: 0, saidas: 0, cartao: 0, investimento: 0, conta: 0, closing: total(to) };
  for (const t of txs) {
    if (t.date < from || t.date > to) continue;
    if (t.kind !== 'transferencia') {
      if (ids.has(t.accountId)) r[t.kind === 'receita' ? 'entradas' : 'saidas'] += t.amount;
      continue;
    }
    const out = ids.has(t.accountId), into = ids.has(t.toAccountId);
    if (out !== into) r[types.get(out ? t.toAccountId : t.accountId)] += out ? -t.amount : t.amount;
  }
  return r;
}

/** Saldo do conjunto no fim de cada dia do período. */
export function dailyBalances(txs, scope, from, to) {
  const moves = new Map();
  for (const t of txs) if (t.date >= from && t.date <= to) moves.set(t.date, (moves.get(t.date) ?? 0) + scope.reduce((s, a) => s + effect(t, a.id), 0));
  let value = scope.reduce((s, a) => s + balance(a, txs, addDays(from, -1)), 0);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, value: (value += moves.get(d) ?? 0) });
  return days;
}

export const signed = (t) => (t.kind === 'despesa' ? -t.amount : t.amount);

/** Totais do mês. Transferência não é receita nem despesa; estorno em categoria de despesa abate a despesa. */
export function monthSummary(txs, key, categories = []) {
  const kinds = new Map(categories.map((c) => [c.id, c.kind]));
  let receitas = 0, despesas = 0;
  const byCategory = new Map();
  for (const t of txs) {
    if (t.kind === 'transferencia' || !t.date.startsWith(key)) continue;
    const refund = t.kind === 'receita' && kinds.get(t.categoryId) === 'despesa';
    if (t.kind === 'receita' && !refund) { receitas += t.amount; continue; }
    const v = refund ? -t.amount : t.amount;
    despesas += v;
    byCategory.set(t.categoryId ?? '', (byCategory.get(t.categoryId ?? '') ?? 0) + v);
  }
  return { receitas, despesas, resultado: receitas - despesas, byCategory };
}

export const normalize = (s) =>
  String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Chave de semelhança para sugerir categoria: ignora números, parcelas e pontuação. */
export const descKey = (s) => normalize(s).replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

const GENERIC = /\b(transf\w*|enviad[ao]|recebid[ao]|pix|ted|doc|pagamento|pagto|boleto|compra|cartao|debito|credito|saque|de|para|via|no|na)\b/g;

/** Chave para repetir uma categoria. Vazia quando o texto não diz quem é (ex.: "TRANSF ENVIADA PIX"). */
export const learnKey = (s) => {
  const k = descKey(s);
  return k.replace(GENERIC, '').trim() ? k : '';
};

// ---------- painel ----------

const kindMap = (categories) => new Map(categories.map((c) => [c.id, c.kind]));

/** Quanto o lançamento soma nas despesas: estorno em categoria de despesa é negativo; o que não é despesa vale null. */
export function expenseOf(t, kinds) {
  if (t.kind === 'despesa') return t.amount;
  return t.kind === 'receita' && kinds.get(t.categoryId) === 'despesa' ? -t.amount : null;
}

/** Despesas de cada dia do mês (índice 0 = dia 1). */
export function dailySpend(txs, key, categories) {
  const kinds = kindMap(categories), days = Array(daysInMonth(...key.split('-').map(Number))).fill(0);
  for (const t of txs) if (t.date.startsWith(key)) days[Number(t.date.slice(8)) - 1] += expenseOf(t, kinds) ?? 0;
  return days;
}

export const cumulative = (list) => { let s = 0; return list.map((v) => (s += v)); };

/** Descrição sem o número da parcela, para juntar as parcelas da mesma compra. */
export const baseDesc = (s) => String(s ?? '').replace(/\s*[-–]?\s*(?:parc(?:ela)?\.?\s*)?\b\d{1,2}\s*(?:\/|de)\s*\d{1,2}\b/i, '').trim() || String(s ?? '');

/** Estabelecimentos com maior gasto. Descrições genéricas (ex.: "TRANSF ENVIADA PIX") ficam juntas. */
export function topMerchants(txs, categories, limit = 6) {
  const kinds = kindMap(categories), groups = new Map();
  for (const t of txs) {
    const v = expenseOf(t, kinds);
    if (v === null) continue;
    const name = baseDesc(t.desc) || 'Sem descrição', k = descKey(name) || name;
    const g = groups.get(k) ?? { name, total: 0, count: 0 };
    g.total += v; g.count++;
    groups.set(k, g);
  }
  return [...groups.values()].filter((g) => g.total > 0).sort((a, b) => b.total - a.total).slice(0, limit);
}

/** Gasto por categoria no mês comparado à média dos `n` meses anteriores que têm movimento. */
export function compareToAverage(txs, key, categories, n = 3) {
  const past = Array.from({ length: n }, (_, i) => monthSummary(txs, addMonthKey(key, -i - 1), categories)).filter((m) => m.despesas || m.receitas);
  if (!past.length) return { months: 0, rows: [] };
  const now = monthSummary(txs, key, categories).byCategory;
  const ids = new Set([...now.keys(), ...past.flatMap((m) => [...m.byCategory.keys()])]);
  const rows = [...ids].map((id) => {
    const average = Math.round(past.reduce((s, m) => s + (m.byCategory.get(id) ?? 0), 0) / past.length);
    const value = now.get(id) ?? 0;
    return { id, value, average, diff: value - average };
  }).filter((r) => r.diff).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  return { months: past.length, rows };
}

/**
 * Parcelas que ainda vão chegar, a partir da última fatura importada. Parcelamento lançado à mão já
 * tem todas as parcelas gravadas e não é projetado. Tarifa estornada na mesma fatura também não.
 */
export function pendingInstallments(txs, card) {
  const mine = txs.filter((t) => t.accountId === card.id && t.kind !== 'transferencia').map((t) => ({ t, inv: txInvoice(t, card) }));
  const latest = mine.reduce((m, { t, inv }) => (t.importKey && t.invoice && inv > m ? inv : m), '');
  const last = new Map();
  const series = mine.filter(({ t }) => t.kind === 'despesa' && t.of > 1 && !t.groupId)
    .map((x) => ({ ...x, k: `${descKey(baseDesc(x.t.desc))}|${x.t.of}` }));
  for (const { k, inv } of series) if (inv > (last.get(k) ?? '')) last.set(k, inv);
  return series.filter(({ t, inv, k }) => inv === last.get(k) && inv >= latest && t.n < t.of
    && !mine.some((o) => o.inv === inv && o.t.kind === 'receita' && o.t.amount === t.amount && o.t.date === t.date))
    .map(({ t, inv }) => ({ name: baseDesc(t.desc), amount: t.amount, n: t.n, of: t.of, left: t.of - t.n, from: inv, end: addMonthKey(inv, t.of - t.n) }))
    .sort((a, b) => b.amount * b.left - a.amount * a.left);
}

/** Próximas faturas somadas por mês de vencimento: o que já está lançado e as parcelas previstas. */
export function upcomingInvoices(txs, cards, key, n = 6) {
  const months = Array.from({ length: n }, (_, i) => ({ key: addMonthKey(key, i), booked: 0, planned: 0 }));
  for (const card of cards) {
    const pending = pendingInstallments(txs, card);
    for (const m of months) {
      m.booked -= invoiceItems(txs, card, m.key).reduce((s, t) => s + signed(t), 0);
      m.planned += pending.reduce((s, p) => s + (m.key > p.from && m.key <= p.end ? p.amount : 0), 0);
    }
  }
  return months;
}

/** Sugestão de categoria por palavras comuns no nome; só vale se a categoria padrão ainda existir. */
const HINTS = [
  ['impostos e taxas', /\b(iof|darf|iptu|ipva|juros|multa|tarifa|anuidade|imposto)\b/],
  ['assinaturas', /netflix|spotify|hbo|disney|amazon ?prime|google one|apple com|mubi|anthropic|openai|youtube|icloud/],
  ['compras', /mercado ?livre|amazon|magalu|magazine|shopee|shein|aliexpress|\bzara\b|renner|riachuelo|adidas|havaianas|\boticas?\b/],
  ['transporte', /\b(uber|posto|pedagio|metro|sem parar)\b|estaciona|shellbox|combustive/],
  ['saude', /droga|farma|pharma|\blab\b|laborat|clinica|hospital|odonto|saude/],
  ['alimentacao fora', /\b(ifd|ifood|bar|cafe|coffee|pizza)\b|restaurant|pizzaria|lanch|burg|padaria|panific|gelat|sorvet|outback|bauducco|confeit|trattoria/],
  ['mercado', /mercado|atacad|atacarej|hortifruti|pao de acucar|carrefour|assai\b|mercearia|rede compras/],
  ['lazer', /cinema|cinepolis|teatro|ingresso|pousada|hotel|airbnb/],
  ['educacao', /escola|colegio|faculdade|\bcurso|livraria/],
  ['moradia', /aluguel|condominio|energi|\bluz\b|internet|leroy/],
];
const INCOME_HINTS = [['salario', /salario/], ['rendimentos', /rendimento|cashback|\bjuros\b/]];
export function suggestCategory(desc, categories, income = false) {
  const k = descKey(desc), kind = income ? 'receita' : 'despesa';
  const hit = (income ? INCOME_HINTS : HINTS).find(([, re]) => re.test(k));
  return (hit && categories.find((c) => c.kind === kind && normalize(c.name) === hit[0])?.id) || '';
}

// ---------- backup ----------

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const str = (x, max = 200) => typeof x === 'string' && x.length > 0 && x.length <= max;
const cents = (x) => Number.isSafeInteger(x);
const day = (x) => Number.isInteger(x) && x >= 1 && x <= 31;

/** Valida um backup por inteiro antes de substituir os dados. Lança erro com o motivo. */
export function validateBackup(data) {
  if (!isObj(data) || data.app !== 'controle-financeiro') throw new Error('Este arquivo não é um backup do app.');
  if (data.version !== 1) throw new Error('Versão de backup não suportada.');
  for (const k of ['accounts', 'categories', 'tx']) if (!Array.isArray(data[k])) throw new Error(`Backup incompleto: falta "${k}".`);
  const ids = (list) => new Set(list.map((x) => x?.id));
  const acc = ids(data.accounts), cat = ids(data.categories);
  const bad = (what, i) => { throw new Error(`Backup inválido: ${what} nº ${i + 1}.`); };
  data.accounts.forEach((a, i) => {
    if (!isObj(a) || !str(a.id) || !str(a.name) || !cents(a.initial) || !['conta', 'cartao', 'investimento'].includes(a.type)
      || (a.type === 'cartao' && !(day(a.closeDay) && day(a.dueDay)))) bad('conta', i);
  });
  data.categories.forEach((c, i) => {
    if (!isObj(c) || !str(c.id) || !str(c.name) || !['despesa', 'receita'].includes(c.kind)
      || (c.budget != null && !(cents(c.budget) && c.budget >= 0))) bad('categoria', i);
  });
  data.tx.forEach((t, i) => {
    if (!isObj(t) || !str(t.id) || !validDate(t.date) || !cents(t.amount) || t.amount <= 0
      || !['despesa', 'receita', 'transferencia'].includes(t.kind) || typeof t.desc !== 'string' || !acc.has(t.accountId)
      || (t.kind === 'transferencia' && (!acc.has(t.toAccountId) || t.toAccountId === t.accountId))
      || (t.categoryId && !cat.has(t.categoryId)) || (t.invoice && !/^\d{4}-(0[1-9]|1[0-2])$/.test(t.invoice))) bad('lançamento', i);
  });
  for (const [k, n] of [['accounts', acc], ['categories', cat], ['tx', ids(data.tx)]]) {
    if (n.size !== data[k].length) throw new Error(`Backup inválido: códigos repetidos em "${k}".`);
  }
  return { accounts: data.accounts, categories: data.categories, tx: data.tx };
}
