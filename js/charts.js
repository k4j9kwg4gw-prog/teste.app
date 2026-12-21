// Gráficos em SVG com leitura por toque: arrastar o dedo (ou usar as setas) escolhe o ponto e os
// valores aparecem acima do gráfico, fora de baixo do dedo.
const charts = new Map();
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LEFT = 42, RIGHT = 8, TOP = 8, BOTTOM = 24;

function scale(values) {
  const max = Math.max(...values, 0), min = Math.min(...values, 0), span = (max - min) || 10000;
  const raw = span / 3, pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * pow).find((x) => x >= raw);
  const lo = Math.floor(min / step) * step, hi = Math.max(Math.ceil(max / step) * step, lo + step);
  return { lo, hi, ticks: Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step) };
}

const column = (x, y, w, h, round) => {
  const r = round ? Math.min(4, h, w / 2) : 0;
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
};

/**
 * type: 'line' | 'group' | 'stack'. series: [{ name, color, values }] (null = sem dado).
 * labels: eixo; titles: nome completo do ponto; at: ponto inicial; money: formatador; note(i): texto extra.
 */
export function chart(id, { type, series, labels, titles, at, width, height = 190, money, label, note }) {
  const n = titles.length, plotW = width - LEFT - RIGHT, plotH = height - TOP - BOTTOM;
  const sums = type === 'stack' ? titles.map((_, i) => series.reduce((s, x) => s + Math.max(0, x.values[i] ?? 0), 0)) : series.flatMap((s) => s.values.filter((v) => v !== null));
  const { lo, hi, ticks } = scale(sums);
  const y = (v) => TOP + plotH * (1 - (v - lo) / (hi - lo));
  const band = plotW / (type === 'line' ? Math.max(1, n - 1) : n);
  const x = (i) => LEFT + (type === 'line' ? i * band : (i + 0.5) * band);
  let marks = '';
  if (type === 'line') {
    marks = [...series].reverse().map((s) => {
      const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)])).filter(Boolean);
      const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
      const area = s.area && pts.length > 1 ? `<path class="${s.color} area" d="${d}L${pts.at(-1)[0].toFixed(1)} ${y(0)}L${pts[0][0].toFixed(1)} ${y(0)}Z"/>` : '';
      return `${area}<path class="${s.color} stroke" d="${d}"/>`;
    }).join('');
  } else {
    const w = Math.min(type === 'group' ? 14 : 24, (band - 6) / (type === 'group' ? series.length : 1) - 1);
    titles.forEach((_, i) => {
      if (type === 'group') {
        const total = series.length * w + (series.length - 1) * 2;
        series.forEach((s, k) => {
          const v = Math.max(0, s.values[i] ?? 0);
          if (v) marks += `<path class="${s.color} fill" d="${column(x(i) - total / 2 + k * (w + 2), y(v), w, Math.max(1, y(0) - y(v)), true)}"/>`;
        });
      } else {
        let base = 0;
        const live = series.filter((s) => s.values[i] > 0);
        live.forEach((s, k) => {
          const v = s.values[i], gap = k ? 2 : 0, h = Math.max(1, y(base) - y(base + v) - gap);
          marks += `<path class="${s.color} fill" d="${column(x(i) - w / 2, y(base + v), w, h, k === live.length - 1)}"/>`;
          base += v;
        });
      }
    });
  }
  charts.set(id, { type, series, titles, n, x, y, band, money, note, width });
  const start = Math.max(0, Math.min(n - 1, at ?? n - 1));
  queueMicrotask(() => { const el = document.querySelector(`[data-chart="${id}"]`); if (el) pick(el, start); });
  return `<div class="chart" data-chart="${id}">
    <div class="read"><b class="when"></b><div class="vals">${series.map((s) => `<span><i class="${s.color} ${type === 'line' ? 'key' : 'box'}"></i><span class="muted">${esc(s.name)}</span><b class="num"></b></span>`).join('')}</div><span class="muted extra"></span></div>
    <svg class="plot" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="slider" tabindex="0" aria-label="${esc(label)}" aria-valuemin="1" aria-valuemax="${n}">
      ${type === 'line' ? '' : `<rect class="band" y="${TOP}" width="${band}" height="${plotH}" rx="6"/>`}
      ${ticks.map((t) => `<line class="grid ${t === 0 ? 'zero' : ''}" x1="${LEFT}" x2="${width - RIGHT}" y1="${y(t)}" y2="${y(t)}"/><text x="${LEFT - 8}" y="${y(t) + 4}" text-anchor="end">${compact.format(t / 100)}</text>`).join('')}
      ${labels.map((l, i) => (l ? `<text x="${x(i)}" y="${height - 5}" text-anchor="${type === 'line' && i === 0 ? 'start' : type === 'line' && i === n - 1 ? 'end' : 'middle'}">${esc(l)}</text>` : '')).join('')}
      ${type === 'line' ? `<line class="cross" y1="${TOP}" y2="${TOP + plotH}"/>` : ''}${marks}
      ${type === 'line' ? series.map((s) => `<circle class="${s.color} dot" r="5"/>`).join('') : ''}
    </svg></div>`;
}

function pick(el, i) {
  const c = charts.get(el.dataset.chart);
  if (!c || Number(el.dataset.at) === i) return;
  el.dataset.at = i;
  el.querySelector('.when').textContent = c.titles[i];
  const values = c.series.map((s) => (s.values[i] === null ? '–' : c.money(s.values[i])));
  el.querySelectorAll('.vals b').forEach((b, k) => { b.textContent = values[k]; });
  const extra = c.note?.(i) ?? '';
  el.querySelector('.extra').textContent = extra;
  const svg = el.querySelector('svg');
  svg.setAttribute('aria-valuenow', i + 1);
  svg.setAttribute('aria-valuetext', `${c.titles[i]}: ${c.series.map((s, k) => `${s.name} ${values[k]}`).join(', ')}${extra ? `. ${extra}` : ''}`);
  if (c.type === 'line') {
    const line = el.querySelector('.cross');
    line.setAttribute('x1', c.x(i));
    line.setAttribute('x2', c.x(i));
    el.querySelectorAll('.dot').forEach((d, k) => {
      const v = c.series[k].values[i];
      d.style.display = v === null ? 'none' : '';
      if (v !== null) { d.setAttribute('cx', c.x(i)); d.setAttribute('cy', c.y(v)); }
    });
  } else el.querySelector('.band').setAttribute('x', c.x(i) - c.band / 2);
}

const at = (e) => {
  const svg = e.target.closest?.('svg.plot');
  if (!svg) return;
  const el = svg.closest('[data-chart]'), c = charts.get(el.dataset.chart), box = svg.getBoundingClientRect();
  const px = (e.clientX - box.left) * (c.width / box.width) - LEFT;
  const i = c.type === 'line' ? Math.round(px / c.band) : Math.floor(px / c.band);
  pick(el, Math.max(0, Math.min(c.n - 1, i)));
};
document.addEventListener('pointerdown', at);
document.addEventListener('pointermove', at);
document.addEventListener('keydown', (e) => {
  const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key], svg = e.target.closest?.('svg.plot');
  if (!step || !svg) return;
  e.preventDefault();
  const el = svg.closest('[data-chart]'), c = charts.get(el.dataset.chart);
  pick(el, Math.max(0, Math.min(c.n - 1, Number(el.dataset.at) + step)));
});
