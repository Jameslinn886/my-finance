// 圖表：資產組成條、直條圖、折線圖。只用 SVG 與 DOM，不用套件；文字一律用 textContent。
// 顏色在 style.css 的 --c1～--c4，已檢查過色盲可分辨。

const NS = 'http://www.w3.org/2000/svg';

function node(tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
  if (text !== undefined) e.textContent = text;
  return e;
}

function div(className, text) {
  const e = document.createElement('div');
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function full(n) {
  return n.toLocaleString('en-US');
}

// 座標軸的數字：整條軸用同一種寫法，每格一萬以上才用「萬」
function axisText(n, step) {
  if (n === 0) return '0';
  if (step >= 10000000) return (Math.round(n / 10000000) / 10) + ' 億';
  if (step >= 10000) return (Math.round(n / 1000) / 10) + ' 萬';
  return full(n);
}

// 0 到 max 之間取整齊的刻度（1、2、3、5 × 10 的次方）
function ticks(max) {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 3, 5, 10].map(function (m) { return m * pow; }).find(function (s) { return s >= rough; });
  const out = [0];
  while (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

function legend(items) {
  const box = div('legend');
  items.forEach(function (i) {
    const row = div('legend-item');
    row.append(div('key ' + i.cls), div('', i.name));
    box.append(row);
  });
  return box;
}

// 滑鼠移到（或點到）哪一格，就顯示那一格的數字
function withTip(wrap, tip, target, x, lines) {
  const show = function () {
    tip.replaceChildren();
    lines.forEach(function (l, i) {
      const row = div(i === 0 ? 'tip-head' : 'tip-row');
      if (l.cls) row.append(div('key ' + l.cls));
      row.append(div('', l.text));
      tip.append(row);
    });
    tip.hidden = false;
    const w = wrap.clientWidth;
    tip.style.left = Math.min(Math.max(x - tip.offsetWidth / 2, 0), Math.max(0, w - tip.offsetWidth)) + 'px';
  };
  target.addEventListener('pointerenter', show);
  target.addEventListener('pointerdown', show);
  target.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') tip.hidden = true; });
}

function barPath(x, y, w, h) {
  return 'M' + x + ',' + (y + h) + 'V' + y + 'H' + (x + w) + 'V' + (y + h) + 'Z';
}

function frame(box, height, max, label, right) {
  const W = Math.max(280, box.clientWidth || 600);
  const m = { l: 46, r: right || 8, t: 18, b: 24 };
  const wrap = div('plot');
  const svg = node('svg', { viewBox: '0 0 ' + W + ' ' + height, width: W, height: height, role: 'img', 'aria-label': label });
  const ts = ticks(max);
  const top = ts[ts.length - 1];
  const y = function (v) { return m.t + (height - m.t - m.b) * (1 - v / top); };
  ts.forEach(function (t) {
    svg.append(node('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), class: t === 0 ? 'axis' : 'grid' }));
    svg.append(node('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end' }, axisText(t, ts[1] - ts[0])));
  });
  const tip = div('tip');
  tip.hidden = true;
  wrap.append(svg, tip);
  return { W: W, H: height, m: m, svg: svg, y: y, wrap: wrap, tip: tip };
}

// 直條圖：o = { labels, tipLabels, series: [{ name, cls, values }], showLabel（第幾格要標文字）, label, markMax }
export function columnChart(box, o) {
  const all = o.series.flatMap(function (s) { return s.values; });
  const max = Math.max.apply(null, all.concat([0]));
  const f = frame(box, 190, max, o.label);
  const n = o.labels.length;
  const slot = (f.W - f.m.l - f.m.r) / n;
  const k = o.series.length;
  const bw = Math.max(2, Math.min(24, slot * 0.76 / k));
  const group = bw * k;   // 同一個月的兩條貼在一起，才看得出是一組
  let marked = false;
  for (let i = 0; i < n; i++) {
    const x0 = f.m.l + slot * i;
    const start = x0 + (slot - group) / 2;
    o.series.forEach(function (s, j) {
      const v = s.values[i];
      if (v <= 0) return;
      const x = start + j * bw;
      f.svg.append(node('path', { d: barPath(x, f.y(v), bw, f.y(0) - f.y(v)), class: 'fill ' + s.cls }));
      if (o.markMax && !marked && v === max) {
        marked = true;
        const anchor = i < n * 0.12 ? 'start' : i > n * 0.88 ? 'end' : 'middle';
        f.svg.append(node('text', { x: x + bw / 2, y: f.y(v) - 5, 'text-anchor': anchor, class: 'strong' }, full(v)));
      }
    });
    if (!o.showLabel || o.showLabel(i)) {
      // 格子很窄時，最左和最右的文字往內靠，才不會被切掉
      const side = slot >= 30 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
      f.svg.append(node('text', { x: side === 'start' ? x0 : side === 'end' ? x0 + slot : x0 + slot / 2, y: f.H - 7, 'text-anchor': side }, o.labels[i]));
    }
    const hit = node('rect', { x: x0, y: 0, width: slot, height: f.H - f.m.b, class: 'hit' });
    f.svg.append(hit);
    withTip(f.wrap, f.tip, hit, x0 + slot / 2, [{ text: (o.tipLabels || o.labels)[i] }].concat(o.series.map(function (s) {
      return { cls: k > 1 ? s.cls : '', text: (k > 1 ? s.name + ' ' : '') + full(s.values[i]) + ' 元' };
    })));
  }
  box.replaceChildren();
  if (k > 1) box.append(legend(o.series));
  box.append(f.wrap);
}

// 折線圖：o = { labels（x 軸文字）, tipLabels, series: [{ name, cls, values }], label }；名稱直接寫在線的尾端
export function lineChart(box, o) {
  const max = Math.max.apply(null, o.series.flatMap(function (s) { return s.values; }).concat([0]));
  const f = frame(box, 240, max, o.label, 40);
  const n = o.labels.length;
  const x = function (i) { return f.m.l + 4 + (f.W - f.m.l - f.m.r - 8) * (n === 1 ? 0 : i / (n - 1)); };
  o.series.forEach(function (s) {
    f.svg.append(node('polyline', { points: s.values.map(function (v, i) { return x(i) + ',' + f.y(v); }).join(' '), class: 'line ' + s.cls }));
    f.svg.append(node('circle', { cx: x(n - 1), cy: f.y(s.values[n - 1]), r: 4, class: 'dot ' + s.cls }));
    f.svg.append(node('text', { x: x(n - 1) + 9, y: f.y(s.values[n - 1]) + 4, class: 'strong' }, s.name));
  });
  const cross = node('line', { y1: f.m.t, y2: f.y(0), class: 'cross' });
  cross.style.display = 'none';
  f.svg.append(cross);
  const step = [1, 2, 5, 10].find(function (s) { return s >= (n - 1) / 6; }) || Math.ceil(n / 6);   // 每 1、2、5、10 年標一次
  const slot = (f.W - f.m.l - f.m.r) / Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    const last = i === n - 1;
    if (last || (i % step === 0 && n - 1 - i >= step * 0.7)) {
      f.svg.append(node('text', { x: x(i), y: f.H - 7, 'text-anchor': i === 0 ? 'start' : last ? 'end' : 'middle' }, o.labels[i]));
    }
    const hit = node('rect', { x: x(i) - slot / 2, y: 0, width: slot, height: f.H - f.m.b, class: 'hit' });
    f.svg.append(hit);
    hit.addEventListener('pointerenter', function () { cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.style.display = ''; });
    hit.addEventListener('pointerleave', function () { cross.style.display = 'none'; });
    withTip(f.wrap, f.tip, hit, x(i), [{ text: (o.tipLabels || o.labels)[i] }].concat(o.series.map(function (s) {
      return { cls: s.cls, text: s.name + ' ' + full(s.values[i]) + ' 元' };
    })));
  }
  box.replaceChildren(f.wrap);
}

// 一個整體分成幾份：parts = [{ label, value, cls }]，0 的不畫
export function segmentBar(box, parts) {
  const shown = parts.filter(function (p) { return p.value > 0; });
  const total = shown.reduce(function (s, p) { return s + p.value; }, 0);
  const bar = div('segments');
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', shown.map(function (p) { return p.label + ' ' + full(p.value) + ' 元'; }).join('、'));
  const list = document.createElement('ul');
  list.className = 'segment-list';
  shown.forEach(function (p) {
    const pct = p.value / total * 100;
    const text = pct < 1 ? '<1%' : Math.round(pct) + '%';
    const seg = div('segment ' + p.cls, pct >= 9 ? text : '');
    seg.style.flexGrow = String(p.value);
    seg.title = p.label + ' ' + full(p.value) + ' 元（' + text + '）';
    bar.append(seg);
    const li = document.createElement('li');
    li.append(div('key ' + p.cls), div('name', p.label), div('num', full(p.value)), div('num muted', text));
    list.append(li);
  });
  box.replaceChildren(bar, list);
}

// 手機沒有「移開」：點圖表以外的地方才收起數字
document.addEventListener('pointerdown', function (e) {
  document.querySelectorAll('.tip').forEach(function (t) {
    if (t.parentNode && !t.parentNode.contains(e.target)) t.hidden = true;
  });
});
