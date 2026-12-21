// Componentes de interface com movimento. Todos funcionam sem animação (prefers-reduced-motion).
const still = matchMedia('(prefers-reduced-motion: reduce)');

// ---------- seletor que desliza ----------

const last = new Map();

/** Move a pílula de seleção até a opção ativa, esticando no caminho. */
export function glide(box, forget = false) {
  const on = box.querySelector('[aria-pressed=true], [aria-current], label:has(input:checked)');
  let pill = box.querySelector(':scope > .pill');
  if (!on) { pill?.remove(); return; }
  if (!pill) { pill = document.createElement('i'); pill.className = 'pill'; box.prepend(pill); }
  const to = { left: on.offsetLeft, width: on.offsetWidth }, from = forget ? null : last.get(box.dataset.glide);
  last.set(box.dataset.glide, to);
  pill.style.left = `${to.left}px`;
  pill.style.width = `${to.width}px`;
  if (!from || from.left === to.left || still.matches) return;
  const px = (o) => ({ left: `${o.left}px`, width: `${o.width}px` });
  const left = Math.min(from.left, to.left), right = Math.max(from.left + from.width, to.left + to.width);
  pill.animate([px(from), { ...px({ left, width: right - left }), offset: 0.35 }, px(to)], { duration: 340, easing: 'cubic-bezier(.4, 0, .2, 1)' });
}

// ---------- número que troca dígito a dígito ----------

/** Troca o texto animando só os caracteres que mudaram. */
export function roll(el, text) {
  const old = el.dataset.text ?? '';
  if (old === text) return;
  el.dataset.text = text;
  el.setAttribute('aria-label', text);
  el.replaceChildren(...[...text].map((c, i) => {
    const s = document.createElement('span');
    s.textContent = c;
    s.ariaHidden = 'true';
    // Compara a partir da direita, para as casas decimais ficarem alinhadas.
    if (old && !still.matches && old[old.length - text.length + i] !== c) {
      s.className = 'rolled';
      s.style.animationDelay = `${i * 18}ms`;
    }
    return s;
  }));
}

// ---------- anel ----------

const R = 80, LEN = 2 * Math.PI * R;

/** slices: [{ id, color, value, label }] — toque em uma fatia: ela cresce e as outras apagam. */
export function ring(slices) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  let at = 0;
  const arcs = slices.map((x) => {
    const len = x.value / total * LEN, gap = slices.length > 1 ? Math.min(3, len / 2) : 0;
    const dash = `stroke-dasharray="${len - gap} ${LEN}" stroke-dashoffset="${-at}"`;
    at += len;
    return `<g data-slice="${x.id}"><circle class="${x.color} arc" r="${R}" ${dash}/><circle class="hit" r="${R}" ${dash} data-act="slice" data-id="${x.id}" role="button" tabindex="0" aria-pressed="false" aria-label="${x.label}"/></g>`;
  });
  return `<svg class="ring" viewBox="-100 -100 200 200" role="group" aria-label="Despesas por categoria"><g transform="rotate(-90)">${arcs.join('')}</g></svg>`;
}

export function pickSlice(svg, id) {
  svg.classList.toggle('picked', id !== null);
  for (const g of svg.querySelectorAll('[data-slice]')) {
    const on = g.dataset.slice === id;
    g.classList.toggle('on', on);
    g.querySelector('.hit').setAttribute('aria-pressed', on);
  }
}

// ---------- deslizar para confirmar ----------

export const slider = (label) => `<div class="slide"><span class="slide-label">${label}</span><i class="slide-fill"></i><button type="button" class="knob" aria-label="${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></div>`;

/** Só confirma ao chegar ao fim; soltar antes volta ao início. Toque simples, teclado e VoiceOver usam `ask`. */
export function bindSlider(box, ask, confirm) {
  const knob = box.querySelector('.knob');
  let start = null, x = 0, dragged = false, busy = false;
  const max = () => box.clientWidth - knob.offsetWidth - 8;
  const move = (v) => { x = v; box.style.setProperty('--x', `${v}px`); box.style.setProperty('--p', v / max()); };
  const back = () => { box.classList.add('back'); move(0); };
  const run = async () => {
    busy = true;
    try { await confirm(); } finally { busy = false; if (box.isConnected) back(); }
  };
  knob.addEventListener('pointerdown', (e) => {
    if (busy) return;
    start = e.clientX; dragged = false;
    knob.setPointerCapture(e.pointerId);
    box.classList.remove('back');
  });
  knob.addEventListener('pointermove', (e) => {
    if (start === null) return;
    if (Math.abs(e.clientX - start) > 5) dragged = true;
    move(Math.max(0, Math.min(max(), e.clientX - start)));
  });
  const end = (e) => {
    if (start === null) return;
    start = null;
    if (e.type === 'pointerup' && x >= max() * 0.97) run(); else back();
  };
  knob.addEventListener('pointerup', end);
  knob.addEventListener('pointercancel', end);
  knob.addEventListener('click', () => { if (!dragged && !busy && ask()) run(); dragged = false; });
}
