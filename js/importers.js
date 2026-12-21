// Leitores de extrato (OFX/CSV) e de fatura em PDF. Todos devolvem linhas { date, desc, amount } com
// amount em centavos e sinal do ponto de vista do usuário: negativo = saiu dinheiro / compra.
import { parseAmount, validDate, isoDate, addMonths, normalize, invoiceClosing, daysInMonth } from './core.js';

/** Bancos brasileiros ainda exportam em Windows-1252; tenta UTF-8 estrito primeiro. */
export function decodeText(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('windows-1252').decode(buffer); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeXml = (s) => s
  .replace(/&#(\d+);/g, (m, n) => (n < 0x110000 ? String.fromCodePoint(n) : m))
  .replace(/&(\w+);/g, (m, e) => ENT[e] ?? m);

/** Compra no débito vem em colunas fixas (nome 22, cidade 13, país 3): fica só o nome do estabelecimento. */
export const cleanDesc = (s) => (/^.{22} .{13} [A-Z]{3}$/.test(s) ? s.slice(0, 22) : s).replace(/\s+/g, ' ').trim();

export function parseOFX(text) {
  // Em OFX 1.x (SGML) as tags folha podem não ter fechamento.
  const tag = (block, name) => {
    const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block);
    return m ? unescapeXml(m[1]).trim() : '';
  };
  const rows = [];
  let skipped = 0;
  for (const part of text.split(/<STMTTRN>/i).slice(1)) {
    const block = part.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0];
    const d = tag(block, 'DTPOSTED');
    const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const amount = parseAmount(tag(block, 'TRNAMT'), true);
    if (!validDate(date) || !amount) { skipped++; continue; }
    const name = tag(block, 'NAME'), memo = tag(block, 'MEMO');
    const desc = !name || memo.includes(name) ? memo : !memo || name.includes(memo) ? name : `${name} - ${memo}`;
    rows.push({ date, desc: cleanDesc(desc) || 'Sem descrição', amount });
  }
  return { rows, skipped };
}

function splitCSV(text, sep) {
  const lines = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === sep) { row.push(cell.trim()); cell = ''; }
    else if (c === '\n') { row.push(cell.trim()); lines.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell.trim()); lines.push(row); }
  return lines;
}

function parseDate(s) {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) m = [m[1], m[2], m[3]];
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/.exec(s))) m = [m[3].length === 2 ? `20${m[3]}` : m[3], m[2], m[1]];
  else return null;
  const iso = isoDate(...m.map(Number));
  return validDate(iso) ? iso : null;
}

export function parseCSV(text) {
  text = text.replace(/^\ufeff/, '');
  const find = (h, re, not = []) => h.findIndex((c, i) => !not.includes(i) && re.test(normalize(c)));
  for (const sep of [';', ',', '\t']) {
    const lines = splitCSV(text, sep);
    for (let i = 0; i < Math.min(lines.length, 40); i++) {
      const h = lines[i];
      const date = find(h, /^(data|date|dt)\b/);
      if (date < 0) continue;
      const amount = find(h, /^(valor|amount|value|quantia)/, [date]);
      const credit = find(h, /^(valor )?(credito|entrada)/, [date]);
      const debit = find(h, /^(valor )?(debito|saida)/, [date]);
      if (amount < 0 && (credit < 0 || debit < 0)) continue;
      const desc = find(h, /descri|histor|title|titulo|lancamento|estabelec|memo|detalhe/, [date, amount, credit, debit]);
      const rows = [];
      let skipped = 0;
      for (const r of lines.slice(i + 1)) {
        if (r.every((c) => !c)) continue;
        const iso = parseDate(r[date] ?? '');
        const v = amount >= 0 && r[amount] ? parseAmount(r[amount])
          : Math.abs(parseAmount(r[credit]) ?? 0) - Math.abs(parseAmount(r[debit]) ?? 0);
        const text = r[desc] || 'Sem descrição';
        if (!iso || !v || /^saldo\b/.test(normalize(text))) { skipped++; continue; }
        rows.push({ date: iso, desc: text, amount: v });
      }
      return { rows, skipped };
    }
  }
  throw new Error('Não reconheci as colunas do CSV. É preciso ter um cabeçalho com data e valor.');
}

// ---------- PDF ----------

/** Agrupa os trechos de texto do PDF em linhas visuais. items: [{ str, x, y, w, h }] */
export function itemsToLines(items) {
  const sorted = items.filter((i) => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const last = lines.at(-1);
    if (last && Math.abs(last.y - it.y) <= Math.max(2, (it.h || 8) * 0.35)) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => {
    let out = '', end = null;
    for (const it of l.items.sort((a, b) => a.x - b.x)) {
      if (end !== null) out += it.x - end > (it.h || 8) * 1.5 ? '  ' : it.x - end > (it.h || 8) * 0.12 ? ' ' : '';
      out += it.str;
      end = it.x + it.w;
    }
    return out.trim();
  });
}

const MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const MES = 'jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez';
const DATE = `(?<![\\d/.,])(\\d{1,2})(?:/(\\d{2})(?:/(\\d{4}|\\d{2}))?|\\s*(?:de\\s+|/)?(${MES})[a-zç]*\\.?(?:\\s+(?:de\\s+)?(\\d{4}))?)(?![\\d/])`;
const VALUE = '([-−–+]?\\s?(?:R\\$\\s?)?[-−–]?\\s?(?:\\d{1,3}(?:\\.\\d{3})+|\\d+),\\d{2}(?!\\d|%)(?:\\s?[-−–](?!\\s?\\d)|\\s?[CD]\\b)?)';

function readDate(m, at = 1) {
  const d = Number(m[at]);
  const mo = m[at + 1] ? Number(m[at + 1]) : MONTHS[m[at + 3]?.toLowerCase()];
  const y = m[at + 2] ?? m[at + 4];
  return { d, mo, y: y ? Number(y.length === 2 ? `20${y}` : y) : null };
}

/** Vencimento, total e pagamento antecipado impressos na fatura; vencimento e total são null quando não encontrados. */
export function readInvoiceHeader(lines) {
  const near = (label, value) => {
    for (let i = 0; i < lines.length; i++) {
      const at = normalize(lines[i]).search(label);
      if (at < 0) continue;
      // O valor pode estar na mesma linha ou nas duas seguintes (rótulo em cima, valor embaixo).
      for (const s of [lines[i].slice(at), lines[i + 1] ?? '', lines[i + 2] ?? '']) {
        const r = value(s);
        if (r) return r;
      }
    }
    return null;
  };
  const due = near(/venc/, (s) => {
    for (const m of s.matchAll(new RegExp(DATE, 'gi'))) {
      const { d, mo, y } = readDate(m);
      if (y && validDate(isoDate(y, mo, d))) return isoDate(y, mo, d);
    }
    return null;
  });
  const total = near(/total (da|desta|dessa|a pagar|para pagamento)( sua| fatura)?|valor (total|da fatura)|total a pagar/, (s) => {
    const m = new RegExp(VALUE, 'i').exec(s);
    return m ? Math.abs(parseAmount(m[1])) : null;
  });
  // Pago antes do fechamento: já vem descontado do total impresso.
  const paid = lines.find((l) => /pagamentos? antecipado/.test(normalize(l)) && new RegExp(VALUE).test(l));
  const advance = paid ? Math.abs(parseAmount(new RegExp(VALUE).exec(paid)[1])) : 0;
  return { due, total, advance };
}

// Trechos da fatura que listam valores que não pertencem a ela.
const FUTURE = /(proximas? faturas?|faturas? futuras?|parcelas futuras|lancamentos futuros|simulacao|opcoes de (parcelamento|pagamento))/;
const RESUME = /^(lancamentos|transacoes|compras|despesas|movimentacoes|detalhamento)\b/;
const IGNORE = /^(saldo|subtotal|total|limite|vencimento|fechamento|encargos? maxim|pagamento minimo|melhor dia)\b/;
export const INVEST = /\b(cdb|rdb|lci|lca|poupanca|tesouro|fundos?|investimento|cofrinho|caixinha)\b/;
const CREDIT = /\b(estorno|inclusao de pagamento|pagamento (recebido|efetuado)|credito de)\b/;
export const PAYMENT = /\b(pagamento|pagto|pgto|pag)\b/;

/**
 * Separa uma linha visual em trechos { m: data, desc, value }. Pode haver duas compras por linha (duas
 * colunas) e mais de um valor por compra (dólar, cotação, reais): vale o último antes da data seguinte.
 * Data sem valor até a próxima faz parte do mesmo trecho (ex.: parcela "10/12").
 */
function splitPurchases(line) {
  const dates = [...line.matchAll(new RegExp(DATE, 'gi'))];
  const out = [];
  let cur = null;
  dates.forEach((m, k) => {
    cur ??= m;
    const text = line.slice(cur.index + cur[0].length, dates[k + 1]?.index);
    const v = [...text.matchAll(new RegExp(`(?<=\\s)${VALUE}(?=\\s|$)`, 'gi'))].at(-1);
    if (!v) return;
    out.push({ m: cur, desc: text.slice(0, v.index), value: v[1] });
    cur = null;
  });
  return out;
}

/**
 * Extrai compras das linhas da fatura: data + descrição + valor.
 * card: { closeDay, dueDay }; due: AAAA-MM-DD do vencimento.
 */
export function parseInvoiceLines(lines, { due, card }) {
  const key = due.slice(0, 7);
  const closing = card ? invoiceClosing(key, card.closeDay, card.dueDay) : due;
  const rows = [];
  let future = false, skipped = 0;
  for (const line of lines) {
    const n = normalize(line);
    const found = splitPurchases(line);
    if (!found.length) {
      if (FUTURE.test(n)) future = true;
      else if (RESUME.test(n)) future = false;
      continue;
    }
    if (future) { skipped += found.length; continue; }
    for (const { m, desc: text, value } of found) {
      const { d, mo, y } = readDate(m);
      // Repetição da data (data da compra + data do lançamento) não faz parte da descrição.
      const desc = text.trim().replace(new RegExp(`^${DATE}\\s+`, 'i'), '')
        .replace(/\s+[A-Z]{3}\s+[\d.]+,\d{2}\s*\|.*$/, '').replace(/\s+/g, ' ').trim();
      const raw = parseAmount(value);
// Há banco que lista pagamento e estorno sem sinal.
      const credit = (raw < 0 && !/D$/i.test(value)) || /C$/i.test(value) || /^\+/.test(value) || CREDIT.test(normalize(desc));
      const year = y ?? Number(due.slice(0, 4));
      let date = mo >= 1 && mo <= 12 ? isoDate(year, mo, d) : '';
      if (!y && date > due) date = isoDate(year - 1, mo, d);
      // Sem letras na descrição não é compra (ex.: "10/01/2027  R$ 1.246,00" do cabeçalho).
      if (!/\p{L}{2}/u.test(desc)) continue;
      if (!raw || !validDate(date) || IGNORE.test(normalize(desc))) { skipped++; continue; }
      const p = /(?:parc(?:ela)?\.?\s*)?\b(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\b(?!\/)/i.exec(desc);
      const row = { date, desc, amount: credit ? Math.abs(raw) : -Math.abs(raw), invoice: key };
      if (p && +p[1] >= 1 && +p[1] <= +p[2] && +p[2] >= 2) {
        row.n = +p[1]; row.of = +p[2];
        // A fatura repete a data original da compra; a parcela conta no período desta fatura.
        if (row.n > 1) row.date = lastDayBefore(d, closing);
      }
      rows.push(row);
    }
  }
  return { rows, skipped };
}

/** Data mais recente com o dia `d` anterior ao fechamento. */
function lastDayBefore(d, closing) {
  for (let i = 0; i < 2; i++) {
    const [y, m] = addMonths(`${closing.slice(0, 7)}-01`, -i).split('-').map(Number);
    const date = isoDate(y, m, Math.min(d, daysInMonth(y, m)));
    if (date < closing) return date;
  }
  return addMonths(closing, -1);
}

/** Lê o PDF no próprio aparelho. askPassword(erroAnterior) devolve a senha ou null para cancelar. */
export async function readPDF(buffer, askPassword) {
  const pdfjs = await import('../vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  let cancelled = false;
  task.onPassword = async (update, reason) => {
    const pw = await askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (pw === null) { cancelled = true; task.destroy(); } else update(pw);
  };
  try {
    const doc = await task.promise;
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      lines.push(...itemsToLines(content.items.filter((i) => 'str' in i).map((i) => ({
        str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: i.height,
      }))));
    }
    return lines;
  } catch (e) {
    if (cancelled) return null;
    throw e;
  } finally {
    if (!cancelled) task.destroy();
  }
}

// ---------- conferência com o que já existe ----------

/**
 * Marca o que já foi importado (`imported`) e o que parece repetido (`similar`).
 * A chave usa só o conteúdo: há banco (C6) que gera um FITID novo a cada exportação do mesmo extrato.
 * Duas compras iguais no mesmo dia são legítimas: a chave leva o número da ocorrência.
 */
export function markDuplicates(rows, txs, accountId) {
  const mine = txs.filter((t) => t.accountId === accountId || t.toAccountId === accountId);
  const keys = new Set(mine.map((t) => t.importKey).filter(Boolean));
  const seen = new Map(), used = new Set();
  const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
  return rows.map((r) => {
    const base = [accountId, descOf(r), r.date, r.amount].join('|');
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const importKey = `${base}|${n}`;
    const imported = keys.has(importKey);
    const twin = imported ? null : mine.find((t) => {
      if (used.has(t.id) || t.importKey?.startsWith(`${base}|`)) return false;
      const out = t.kind === 'despesa' || (t.kind === 'transferencia' && t.accountId === accountId);
      return t.amount === Math.abs(r.amount) && out === r.amount < 0 && days(t.date, r.date) <= 3;
    });
    if (twin) used.add(twin.id);
    return { ...r, importKey, imported, similar: Boolean(twin) };
  });
}
const descOf = (r) => normalize(r.desc);
