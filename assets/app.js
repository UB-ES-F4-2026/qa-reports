/* Panell de qualitat de les proves.
 * Llegeix data/backend.json, data/frontend.json, data/prs.json i (opcional) data/status.json.
 * Mai s'insereix text no fiable amb innerHTML: tot passa per textContent. */
(function () {
  'use strict';

  var COMPONENTS = [
    { key: 'backend', label: 'Backend', color: 'var(--backend)' },
    { key: 'frontend', label: 'Frontend', color: 'var(--frontend)' }
  ];
  var SUITES = [
    { key: 'unit', label: 'Unitàries' },
    { key: 'integration', label: 'Integració' },
    { key: 'production', label: 'Producció', only: 'backend' }
  ];
  var MAX_TREND = 30;
  var NS = 'http://www.w3.org/2000/svg';

  var state = { data: {}, errors: {}, prs: null, status: null, branch: null };

  // ---------- Utilitats ----------
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') n.textContent = v;
        else if (k === 'class') n.className = v;
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    add(n, children);
    return n;
  }
  function add(n, children) {
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
  }
  function svg(tag, attrs, children) {
    var n = document.createElementNS(NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] === null || attrs[k] === undefined) return;
        if (k === 'text') n.textContent = attrs[k];
        else n.setAttribute(k, attrs[k]);
      });
    }
    add(n, children);
    return n;
  }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function safeUrl(u) {
    return typeof u === 'string' && u.indexOf('https://github.com/') === 0 ? u : null;
  }
  function link(url, text, cls) {
    var u = safeUrl(url);
    if (!u) return el('span', { text: text, class: cls });
    return el('a', { href: u, text: text, class: cls, target: '_blank', rel: 'noopener noreferrer' });
  }
  function time(iso) {
    var t = Date.parse(iso);
    return isNaN(t) ? null : t;
  }
  function fmtDate(iso) {
    var t = time(iso);
    if (t === null) return '—';
    try {
      return new Date(t).toLocaleString('ca-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return new Date(t).toISOString(); }
  }
  function fmtShort(iso) {
    var t = time(iso);
    if (t === null) return '—';
    try { return new Date(t).toLocaleDateString('ca-ES', { day: 'numeric', month: 'short' }); } catch (e) { return '—'; }
  }
  function ago(iso) {
    var t = time(iso);
    if (t === null) return '';
    var m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'ara mateix';
    if (m < 60) return 'fa ' + m + ' min';
    var h = Math.round(m / 60);
    if (h < 48) return 'fa ' + h + ' h';
    return 'fa ' + Math.round(h / 24) + ' dies';
  }
  function fmtDuration(s) {
    s = num(s);
    if (s === null) return null;
    if (s < 60) return Math.round(s) + ' s';
    return Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s';
  }
  function pct(part) {
    if (!part || num(part.covered) === null || !num(part.total)) return null;
    return part.covered / part.total * 100;
  }
  function fmtPct(p) { return (Math.round(p * 10) / 10).toLocaleString('ca-ES') + ' %'; }
  function normRef(r) { return typeof r === 'string' ? r.replace(/^refs\/heads\//, '') : ''; }
  function shortSha(s) { return typeof s === 'string' ? s.slice(0, 7) : '—'; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  // ---------- Estat de les execucions ----------
  var STATUS = {
    success: { label: 'Superades', icon: '✓' },
    failure: { label: 'Amb fallades', icon: '✕' },
    cancelled: { label: 'Cancel·lades', icon: '–' },
    skipped: { label: 'Omeses', icon: '–' },
    unknown: { label: 'Sense resultat', icon: '?' }
  };
  function statusOf(o) { return STATUS[o] ? o : 'unknown'; }
  function icon(status) {
    return el('span', { class: 'ico ' + status, 'aria-hidden': 'true', text: STATUS[status].icon });
  }
  function runStatus(run) {
    var outs = [];
    var suites = run.suites || {};
    Object.keys(suites).forEach(function (k) { if (suites[k]) outs.push(statusOf(suites[k].outcome)); });
    if (outs.indexOf('failure') >= 0 || run.conclusion === 'failure') return 'failure';
    if (outs.indexOf('cancelled') >= 0) return 'cancelled';
    var real = outs.filter(function (o) { return o !== 'skipped'; });
    if (!real.length) return outs.length ? 'skipped' : 'unknown';
    return real.every(function (o) { return o === 'success'; }) ? 'success' : 'unknown';
  }

  // ---------- Dades ----------
  function runsOf(comp) {
    var d = state.data[comp];
    return d && Array.isArray(d.runs) ? d.runs.filter(function (r) { return r && typeof r === 'object'; }) : [];
  }
  function byDateDesc(a, b) { return (time(b.created_at) || 0) - (time(a.created_at) || 0); }

  function branchesList() {
    var latest = {};
    COMPONENTS.forEach(function (c) {
      runsOf(c.key).forEach(function (r) {
        var b = normRef(r.ref);
        if (!b) return;
        var t = time(r.created_at) || 0;
        if (latest[b] === undefined || t > latest[b]) latest[b] = t;
      });
    });
    var names = Object.keys(latest);
    names.sort(function (a, b) {
      var pa = a === 'dev' ? 0 : a === 'main' ? 1 : 2;
      var pb = b === 'dev' ? 0 : b === 'main' ? 1 : 2;
      return pa - pb || latest[b] - latest[a];
    });
    return names;
  }
  // Components que tenen alguna execució a la branca.
  function branchComps(branch) {
    return COMPONENTS.filter(function (c) {
      return runsOf(c.key).some(function (r) { return normRef(r.ref) === branch; });
    });
  }
  // dev o main; si no n'hi ha, una branca amb dades als dos components (la més recent);
  // si tampoc, la més recent (les branques de treball solen existir només en un repositori).
  function defaultBranch(names) {
    if (names.indexOf('dev') >= 0) return 'dev';
    if (names.indexOf('main') >= 0) return 'main';
    var both = names.filter(function (n) { return branchComps(n).length === COMPONENTS.length; });
    return both[0] || names[0] || null; // ja ordenades per recència
  }

  // L'execució més recent; si hi ha una de push del mateix commit, es prefereix aquesta.
  function latestRun(comp, branch) {
    var rs = runsOf(comp).filter(function (r) { return normRef(r.ref) === branch; }).sort(byDateDesc);
    if (!rs.length) return null;
    var top = rs[0];
    return rs.filter(function (r) { return r.sha === top.sha && r.event === 'push'; })[0] || top;
  }
  // Una execució per commit (preferint push), cronològic, només les últimes MAX_TREND.
  function trendRuns(comp, branch) {
    var rs = runsOf(comp).filter(function (r) { return normRef(r.ref) === branch; }).sort(byDateDesc);
    var seen = {}, out = [];
    rs.forEach(function (r) {
      var k = r.sha || r.id;
      if (seen[k] === undefined) { seen[k] = out.length; out.push(r); }
      else if (r.event === 'push' && out[seen[k]].event !== 'push') out[seen[k]] = r;
    });
    return out.slice(0, MAX_TREND).reverse();
  }
  // Els números de PR són per repositori: només es busquen execucions del component de la PR.
  function latestForPr(comp, pr) {
    var rs = runsOf(comp).filter(function (r) {
      if (num(r.pr) !== null) return r.pr === pr.number;
      return pr.head_ref && normRef(r.ref) === pr.head_ref;
    }).sort(byDateDesc);
    return rs[0] || null;
  }

  function testTotals(run) {
    var u = run.suites && run.suites.unit, i = run.suites && run.suites.integration;
    var vals = [(u && u.tests) ? num(u.tests.total) : null, (i && i.tests) ? num(i.tests.total) : null]
      .filter(function (v) { return v !== null; });
    return vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) : null;
  }
  function lineCov(run) {
    var u = run.suites && run.suites.unit;
    return u && u.coverage ? pct(u.coverage.lines) : null;
  }

  // ---------- Capçalera ----------
  function renderHeader() {
    var h = document.getElementById('headline');
    var branch = state.branch;
    var cls = 'none', text;
    if (!branch) {
      text = 'Encara no hi ha dades de proves';
    } else {
      var present = [], failing = [], good = [];
      COMPONENTS.forEach(function (c) {
        var r = latestRun(c.key, branch);
        if (!r) return;
        present.push(c.label);
        var s = runStatus(r);
        if (s === 'failure') failing.push(c.label);
        if (s === 'success') good.push(c.label);
      });
      if (!present.length) {
        text = 'Encara no hi ha dades de proves a ' + branch;
      } else if (failing.length) {
        cls = 'bad';
        text = 'Hi ha proves que fallen a ' + branch + ' (' + failing.join(' i ').toLowerCase() + ')';
      } else if (good.length === present.length) {
        cls = 'ok';
        text = 'Totes les proves passen a ' + branch;
        var broken = COMPONENTS.filter(function (c) { return state.errors[c.key + '.json']; });
        if (broken.length) text += ' (no s\'han pogut carregar les dades del ' + broken[0].label.toLowerCase() + ')';
        else if (present.length < COMPONENTS.length) text += ' (només hi ha dades del ' + present[0].toLowerCase() + '; és una branca d\'un sol repositori)';
      } else {
        cls = 'mixed';
        text = 'Les proves de ' + branch + ' no tenen un resultat clar';
      }
    }
    h.className = 'headline ' + cls;
    h.textContent = '';
    var mk = { ok: '✓', bad: '✕', mixed: '–', none: '–' }[cls];
    h.appendChild(el('span', { class: 'mark', 'aria-hidden': 'true', text: mk }));
    h.appendChild(document.createTextNode(text));

    // checked_at (status.json) és l'última recollida completa; updated_at només canvia
    // quan canvia el contingut, així que no serveix per detectar una recollida aturada.
    var checked = state.status && time(state.status.checked_at) > 0 ? state.status.checked_at : null;
    var stamps = [];
    COMPONENTS.forEach(function (c) { if (state.data[c.key] && time(state.data[c.key].updated_at) > 0) stamps.push(state.data[c.key].updated_at); });
    if (state.prs && time(state.prs.updated_at) > 0) stamps.push(state.prs.updated_at);
    stamps.sort(function (a, b) { return time(b) - time(a); });
    var u = document.getElementById('updated');
    var alerts = document.getElementById('alerts');
    alerts.textContent = '';
    if (checked) {
      u.textContent = 'Última recollida ' + fmtDate(checked) + ' (' + ago(checked) + ')'
        + (stamps.length ? ' · últim canvi a les dades ' + fmtDate(stamps[0]) : '');
      if (Date.now() - time(checked) > 3 * 3600 * 1000) {
        alerts.appendChild(el('p', { class: 'alert', text: 'Fa estona que no es completa cap recollida de dades. Pot ser que la recollida automàtica estigui aturada.' }));
      }
    } else if (stamps.length) {
      u.textContent = 'Últim canvi a les dades ' + fmtDate(stamps[0]) + ' (' + ago(stamps[0]) + ')';
    } else {
      u.textContent = 'Encara no s\'ha recollit cap dada.';
    }
    var errs = Object.keys(state.errors);
    errs.forEach(function (f) {
      alerts.appendChild(el('p', { class: 'alert err', text: 'No s\'ha pogut carregar ' + f + '. La resta de la pàgina es mostra amb les dades disponibles.' }));
    });
  }

  function renderBranchSelect(names) {
    var s = document.getElementById('branch');
    s.textContent = '';
    if (!names.length) {
      s.appendChild(el('option', { text: 'Cap branca amb dades' }));
      s.disabled = true;
      return;
    }
    names.forEach(function (n) {
      var cs = branchComps(n);
      var note = cs.length < COMPONENTS.length ? ' (només ' + cs.map(function (c) { return c.label.toLowerCase(); }).join(', ') + ')' : '';
      s.appendChild(el('option', { value: n, text: n + note }));
    });
    s.value = state.branch;
    s.disabled = false;
  }

  // ---------- Targetes ----------
  function bar(parts, cls) {
    var b = el('div', { class: 'bar ' + (cls || ''), 'aria-hidden': 'true' });
    parts.forEach(function (p) {
      if (p.w > 0) {
        var i = el('i', { class: p.c });
        i.style.width = Math.max(p.w, 1.5) + '%';
        b.appendChild(i);
      }
    });
    return b;
  }

  function suiteRow(spec, suite, comp) {
    var row = el('div', { class: 'suite' });
    var top = el('div', { class: 'suite-top' });
    if (!suite) {
      add(top, [el('span', { class: 'suite-name', text: spec.label }), el('span', { class: 'suite-detail', text: 'Sense dades' })]);
      row.appendChild(top);
      return row;
    }
    var st = statusOf(suite.outcome);
    var t = suite.tests || {};
    var total = num(t.total), passed = num(t.passed);
    var failed = (num(t.failed) || 0) + (num(t.errors) || 0);
    var skipped = (num(t.skipped) || 0) + (num(t.todo) || 0);
    var name = el('span', { class: 'suite-name' }, [icon(st), spec.label]);
    var count = el('span', { class: 'suite-count' });
    count.textContent = total !== null && passed !== null ? passed + ' / ' + total + ' superades' : STATUS[st].label;
    add(top, [name, count]);
    row.appendChild(top);
    if (total !== null && passed !== null && total > 0) {
      row.appendChild(bar([
        { w: passed / total * 100, c: 'p' },
        { w: failed / total * 100, c: 'f' },
        { w: skipped / total * 100, c: 's' }
      ]));
    } else if (total === 0) {
      row.appendChild(el('p', { class: 'suite-detail', text: 'Aquesta suite no ha executat cap prova.' }));
    }
    var bits = [STATUS[st].label];
    if (failed) bits.push(plural(failed, 'fallida', 'fallides'));
    if (skipped) bits.push(plural(skipped, 'omesa', 'omeses'));
    var d = fmtDuration(suite.duration_seconds);
    if (d) bits.push(d);
    row.appendChild(el('p', { class: 'suite-detail', text: bits.join(' · ') }));
    if (spec.key === 'production') {
      row.appendChild(el('p', { class: 'suite-note', text: 'Repeteix totes les proves sobre la imatge de producció; no se suma a les anteriors.' }));
    }
    return row;
  }

  function coverageBlock(comp, run) {
    var u = run.suites && run.suites.unit;
    var box = el('div');
    box.appendChild(el('h4', { class: 'sub', text: 'Cobertura del codi' }));
    var cov = u && u.coverage;
    if (!cov) {
      box.appendChild(el('p', { class: 'empty', text: 'Sense dades de cobertura en aquesta execució.' }));
      return box;
    }
    var metrics = [['lines', 'Línies'], ['branches', 'Branques']];
    if (comp.key === 'frontend') metrics.push(['functions', 'Funcions'], ['statements', 'Sentències']);
    var shown = 0;
    metrics.forEach(function (m) {
      var part = cov[m[0]];
      var p = pct(part);
      if (p === null) return;
      shown++;
      var r = el('div', { class: 'cov' });
      r.appendChild(el('div', { class: 'cov-top' }, [
        el('span', { text: m[1] }),
        el('span', {}, [el('b', { text: fmtPct(p) }), ' ', el('span', { class: 'cov-frac', text: part.covered + '/' + part.total })])
      ]));
      var b = bar([{ w: p, c: 'c' }], 'single');
      b.style.setProperty('--c', comp.color);
      r.appendChild(b);
      box.appendChild(r);
    });
    if (!shown) box.appendChild(el('p', { class: 'empty', text: 'Sense dades de cobertura en aquesta execució.' }));
    if (comp.key === 'backend') {
      box.appendChild(el('p', { class: 'suite-note', text: 'Només es mesura app.core, app.schemas i app.model_registry; no cobreix tot el backend.' }));
    }
    return box;
  }

  function card(comp, branch) {
    var c = el('article', { class: 'card' });
    var title = el('h3', { class: 'card-title' }, [el('span', { class: 'swatch', style: '--c:' + comp.color }), comp.label]);
    var head = el('div', { class: 'card-head' }, [title]);
    c.appendChild(head);

    if (state.errors[comp.key + '.json']) {
      c.appendChild(el('p', { class: 'empty-box', text: 'No s\'han pogut carregar les dades del ' + comp.label.toLowerCase() + '. Torna-ho a provar d\'aquí uns minuts.' }));
      return c;
    }
    var run = branch ? latestRun(comp.key, branch) : null;
    if (!run) {
      head.appendChild(el('span', { class: 'badge' }, [icon('unknown'), 'Sense dades']));
      c.appendChild(el('p', { class: 'empty-box', text: branch
        ? 'Encara no hi ha cap execució amb mètriques del ' + comp.label.toLowerCase() + ' a ' + branch + '. Apareixerà quan una execució de proves en publiqui.'
        : 'Encara no hi ha cap execució amb mètriques. Apareixerà quan una execució de proves en publiqui.' }));
      return c;
    }
    var st = runStatus(run);
    c.classList.add('st-' + st);
    head.appendChild(el('span', { class: 'badge' }, [icon(st), STATUS[st].label]));
    var meta = el('p', { class: 'meta' }, [
      el('span', { class: 'mono', text: shortSha(run.sha) }),
      el('span', { text: fmtDate(run.created_at) }),
      el('span', { text: run.event === 'push' ? 'push' : run.event === 'pull_request' ? 'pull request' : (run.event || '') })
    ]);
    c.appendChild(meta);

    c.appendChild(el('h4', { class: 'sub', text: 'Proves' }));
    SUITES.forEach(function (spec) {
      if (spec.only && spec.only !== comp.key) return;
      var suite = run.suites && run.suites[spec.key];
      if (!suite && spec.only) return; // la producció només es mostra si existeix
      c.appendChild(suiteRow(spec, suite, comp));
    });
    c.appendChild(coverageBlock(comp, run));
    var foot = el('div', { class: 'card-foot' });
    foot.appendChild(link(run.url, 'Veure l\'execució'));
    c.appendChild(foot);
    return c;
  }

  function renderCards() {
    var box = document.getElementById('cards');
    box.textContent = '';
    COMPONENTS.forEach(function (c) { box.appendChild(card(c, state.branch)); });
  }

  // ---------- Gràfics ----------
  function niceCeil(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / p;
    var n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return n * p;
  }

  function lineChart(host, cfg) {
    // cfg: {title, points:[{run,value}], color, fmt, percent, unitLabel}
    host.textContent = '';
    host.appendChild(el('p', { class: 'chart-title', text: cfg.title }));
    var pts = cfg.points;
    if (pts.length < 2) {
      host.appendChild(el('p', { class: 'empty-box', text: pts.length === 1
        ? 'Només hi ha una execució amb aquesta dada (' + cfg.fmt(pts[0].value) + '). Calen almenys dues per dibuixar una tendència.'
        : 'Encara no hi ha dades per mostrar aquesta tendència. Calen almenys dues execucions.' }));
      return;
    }
    var box = el('div', { class: 'chart-box' });
    host.appendChild(box);
    var W = Math.max(260, box.clientWidth || host.clientWidth || 320), H = 190;
    var m = { l: 44, r: 56, t: 14, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    var vals = pts.map(function (p) { return p.value; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var step;
    if (cfg.percent) {
      var span = Math.max(hi - lo, 4), cands = [1, 2, 5, 10, 20, 25];
      step = cands.filter(function (c) { return span / c <= 4; })[0] || 25;
      lo = Math.max(0, Math.floor((lo - step * 0.5) / step) * step);
      hi = Math.min(100, Math.ceil((hi + step * 0.5) / step) * step);
      if (hi <= lo) hi = lo + step;
    } else {
      lo = 0; hi = niceCeil(hi * 1.05); step = hi / 4;
    }
    var nTicks = Math.round((hi - lo) / step);
    var X = function (i) { return m.l + i * iw / (pts.length - 1); };
    var Y = function (v) { return m.t + ih - (v - lo) / (hi - lo) * ih; };

    var s = svg('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'group', tabindex: '0',
      'aria-label': cfg.title + ': ' + pts.length + ' execucions. Fes servir les fletxes per recórrer els punts.' });
    for (var t = 0; t <= nTicks; t++) {
      var v = lo + step * t, y = Y(v);
      s.appendChild(svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, stroke: t === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }));
      s.appendChild(svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', text: cfg.percent ? Math.round(v) + ' %' : String(Math.round(v)) }));
    }
    s.appendChild(svg('text', { x: m.l, y: H - 6, 'text-anchor': 'start', text: fmtShort(pts[0].run.created_at) }));
    s.appendChild(svg('text', { x: W - m.r, y: H - 6, 'text-anchor': 'end', text: fmtShort(pts[pts.length - 1].run.created_at) }));

    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.value).toFixed(1); }).join(' ');
    s.appendChild(svg('path', { d: d, fill: 'none', stroke: cfg.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));

    var cross = svg('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--ink2)', 'stroke-width': 1, 'stroke-dasharray': '3 3', visibility: 'hidden' });
    s.appendChild(cross);
    var anyFail = false;
    var marks = pts.map(function (p, i) {
      var failed = runStatus(p.run) === 'failure';
      if (failed) anyFail = true;
      var x = X(i), y = Y(p.value), g;
      if (failed) {
        g = svg('path', { d: 'M' + x + ' ' + (y - 6.5) + ' L' + (x + 6.5) + ' ' + y + ' L' + x + ' ' + (y + 6.5) + ' L' + (x - 6.5) + ' ' + y + ' Z',
          fill: 'var(--crit)', stroke: 'var(--surface)', 'stroke-width': 2 });
      } else {
        g = svg('circle', { cx: x, cy: y, r: i === pts.length - 1 ? 5 : 4, fill: cfg.color, stroke: 'var(--surface)', 'stroke-width': 2 });
      }
      s.appendChild(g);
      return g;
    });
    var last = pts[pts.length - 1];
    s.appendChild(svg('text', { class: 'endlabel', x: X(pts.length - 1) + 10, y: Y(last.value) + 4, text: cfg.fmt(last.value) }));
    box.appendChild(s);

    var tip = el('div', { class: 'tip', role: 'status', hidden: true });
    box.appendChild(tip);
    var current = -1;
    function show(i) {
      i = Math.max(0, Math.min(pts.length - 1, i));
      current = i;
      var p = pts[i], x = X(i);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      tip.textContent = '';
      add(tip, [el('b', { text: cfg.fmt(p.value) }), el('br'), fmtDate(p.run.created_at) + ' · ' + shortSha(p.run.sha)]);
      if (runStatus(p.run) === 'failure') add(tip, [el('br'), 'Execució amb fallades']);
      tip.hidden = false;
      var tw = tip.offsetWidth;
      tip.style.left = Math.max(tw / 2, Math.min(W - tw / 2, x)) + 'px';
      tip.style.top = Math.max(0, Y(p.value) - 12) + 'px';
      if (tip.offsetTop - tip.offsetHeight < 0) { tip.style.transform = 'translate(-50%, 12px)'; } else { tip.style.transform = ''; }
    }
    function hide() { current = -1; tip.hidden = true; cross.setAttribute('visibility', 'hidden'); }
    function nearest(ev) {
      var r = s.getBoundingClientRect();
      var px = (ev.clientX - r.left) * (W / r.width);
      var i = Math.round((px - m.l) / iw * (pts.length - 1));
      return Math.max(0, Math.min(pts.length - 1, i));
    }
    s.addEventListener('pointermove', function (ev) { show(nearest(ev)); });
    s.addEventListener('pointerdown', function (ev) { show(nearest(ev)); });
    s.addEventListener('pointerleave', function () { if (document.activeElement !== s) hide(); });
    s.addEventListener('blur', hide);
    s.addEventListener('focus', function () { show(current < 0 ? pts.length - 1 : current); });
    s.addEventListener('keydown', function (ev) {
      var k = ev.key, n = current < 0 ? pts.length - 1 : current;
      if (k === 'ArrowLeft') n--; else if (k === 'ArrowRight') n++;
      else if (k === 'Home') n = 0; else if (k === 'End') n = pts.length - 1;
      else if (k === 'Escape') { hide(); return; } else return;
      ev.preventDefault();
      show(n);
    });

    if (anyFail) {
      host.appendChild(el('p', { class: 'legend' }, [el('span', { class: 'dia', 'aria-hidden': 'true', text: '◆ ' }), 'Execució amb fallades']));
    }
    var tbl = el('table', {}, [
      el('thead', {}, [el('tr', {}, [el('th', { text: 'Data' }), el('th', { text: 'Commit' }), el('th', { text: cfg.unitLabel }), el('th', { text: 'Estat' })])]),
      el('tbody', {}, pts.slice().reverse().map(function (p) {
        var rs = runStatus(p.run);
        return el('tr', {}, [
          el('td', { text: fmtDate(p.run.created_at) }),
          el('td', { class: 'num', text: shortSha(p.run.sha) }),
          el('td', { class: 'num', text: cfg.fmt(p.value) }),
          el('td', { text: STATUS[rs].label })
        ]);
      }))
    ]);
    host.appendChild(el('details', { class: 'tbl' }, [el('summary', { text: 'Veure com a taula' }), el('div', { class: 'scroll' }, [tbl])]));
  }

  function renderTrends() {
    var box = document.getElementById('trends');
    box.textContent = '';
    var draws = [];
    COMPONENTS.forEach(function (comp) {
      var sec = el('section', { class: 'trend' });
      sec.appendChild(el('h3', {}, [el('span', { class: 'swatch', style: '--c:' + comp.color }), comp.label]));
      if (state.errors[comp.key + '.json']) {
        sec.appendChild(el('p', { class: 'empty-box', text: 'No s\'han pogut carregar les dades d\'aquest component.' }));
        box.appendChild(sec);
        return;
      }
      var runs = state.branch ? trendRuns(comp.key, state.branch) : [];
      var covPts = runs.map(function (r) { return { run: r, value: lineCov(r) }; }).filter(function (p) { return p.value !== null && isFinite(p.value); });
      var tstPts = runs.map(function (r) { return { run: r, value: testTotals(r) }; }).filter(function (p) { return p.value !== null && isFinite(p.value); });
      var h1 = el('div', { class: 'chart-wrap' }), h2 = el('div', { class: 'chart-wrap' });
      sec.appendChild(h1); sec.appendChild(h2);
      box.appendChild(sec);
      var c = comp.color;
      draws.push(function () { lineChart(h1, { title: 'Cobertura de línies (unitàries)', points: covPts, color: c, percent: true, unitLabel: 'Cobertura', fmt: fmtPct }); });
      draws.push(function () { lineChart(h2, { title: 'Nombre de proves (unitàries + integració)', points: tstPts, color: c, percent: false, unitLabel: 'Proves',
        fmt: function (v) { return String(Math.round(v)); } }); });
    });
    draws.forEach(function (f) { f(); });
  }

  // ---------- PRs ----------
  function prChips(run) {
    var wrap = el('div', {});
    var chips = el('div', { class: 'chips' });
    SUITES.forEach(function (spec) {
      var su = run.suites && run.suites[spec.key];
      if (!su) return;
      var st = statusOf(su.outcome), t = su.tests || {};
      var txt = num(t.total) !== null && num(t.passed) !== null ? t.passed + '/' + t.total : STATUS[st].label;
      chips.appendChild(el('span', { class: 'chip', title: spec.label + ': ' + STATUS[st].label }, [
        icon(st), el('span', { text: spec.label }), el('span', { class: 'n', text: txt })
      ]));
    });
    wrap.appendChild(chips);
    wrap.appendChild(link(run.url, 'Veure l\'execució', 'runlink'));
    return wrap;
  }

  function renderPrs() {
    var box = document.getElementById('prs-body');
    box.textContent = '';
    if (state.errors['prs.json']) {
      box.appendChild(el('p', { class: 'empty-box', text: 'No s\'ha pogut carregar la llista de pull requests.' }));
      return;
    }
    var prs = [];
    if (state.prs) {
      COMPONENTS.forEach(function (c) {
        (Array.isArray(state.prs[c.key]) ? state.prs[c.key] : []).forEach(function (p) {
          if (p && typeof p === 'object') prs.push({ comp: c.key, pr: p });
        });
      });
    }
    if (!prs.length) {
      box.appendChild(el('p', { class: 'empty-box', text: state.prs ? 'No hi ha cap pull request oberta ara mateix.' : 'Encara no s\'ha recollit la llista de pull requests.' }));
      return;
    }
    prs.sort(function (a, b) { return (time(b.pr.updated_at) || 0) - (time(a.pr.updated_at) || 0); });
    var tbody = el('tbody');
    prs.forEach(function (e) {
      var p = e.pr;
      var title = el('div', { class: 'pr-title' }, [
        link(p.url, '#' + p.number + ' ' + (p.title || '(sense títol)')),
        p.draft ? el('span', { class: 'draft', text: 'esborrany' }) : null
      ]);
      var sub = el('div', { class: 'pr-sub' }, [
        COMPONENTS.filter(function (c) { return c.key === e.comp; })[0].label + ' · ',
        el('code', { text: (p.head_ref || '?') + ' → ' + (p.base_ref || '?') }),
        ' · ' + ago(p.updated_at)
      ]);
      var tr = el('tr', {}, [
        el('td', { 'data-label': 'Pull request' }, [title, sub]),
        el('td', { 'data-label': 'Autor', text: p.author || '—' })
      ]);
      COMPONENTS.forEach(function (c) {
        var cell = el('td', { 'data-label': c.label });
        if (c.key !== e.comp) {
          cell.appendChild(el('span', { class: 'nodata', text: '—' }));
        } else {
          var run = state.errors[c.key + '.json'] ? null : latestForPr(c.key, p);
          cell.appendChild(run ? prChips(run) : el('span', { class: 'nodata', text: 'Sense dades encara' }));
        }
        tr.appendChild(cell);
      });
      tbody.appendChild(tr);
    });
    var table = el('table', { class: 'pr-table' }, [
      el('thead', {}, [el('tr', {}, [el('th', { text: 'Pull request' }), el('th', { text: 'Autor' }), el('th', { text: 'Backend' }), el('th', { text: 'Frontend' })])]),
      tbody
    ]);
    box.appendChild(el('div', { class: 'scroll-x' }, [table]));
  }

  // ---------- Càrrega ----------
  function load(name) {
    return fetch('data/' + name, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('format');
      return { name: name, data: d };
    }, function () { return { name: name, error: true }; });
  }

  function renderAll() {
    var names = branchesList();
    if (!state.branch || names.indexOf(state.branch) < 0) state.branch = defaultBranch(names);
    renderBranchSelect(names);
    renderHeader();
    renderCards();
    renderTrends();
    renderPrs();
  }

  function init() {
    document.getElementById('branch').addEventListener('change', function (e) {
      state.branch = e.target.value;
      renderHeader(); renderCards(); renderTrends();
    });
    var timer, lastWidth = window.innerWidth;
    window.addEventListener('resize', function () {
      // els navegadors mòbils disparen resize en canviar només l'alçada (barra d'adreces)
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      clearTimeout(timer);
      timer = setTimeout(renderTrends, 150);
    });
    Promise.all(['backend.json', 'frontend.json', 'prs.json', 'status.json'].map(load)).then(function (res) {
      res.forEach(function (r) {
        if (r.name === 'status.json') { if (!r.error) state.status = r.data; return; } // opcional
        if (r.error) { state.errors[r.name] = true; return; }
        if (r.name === 'prs.json') state.prs = r.data;
        else state.data[r.name.replace('.json', '')] = r.data;
      });
      renderAll();
    });
  }

  if (typeof document !== 'undefined') init();
})();
