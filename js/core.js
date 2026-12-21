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
