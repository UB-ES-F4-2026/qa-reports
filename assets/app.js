/* Panell de proves.
 * Llegeix data/backend.json, data/frontend.json, data/prs.json i (opcional) data/status.json.
 * Mai s'insereix text no fiable amb innerHTML: tot passa per textContent. */
(function () {
  'use strict';

  var COMPONENTS = [
    { key: 'backend', label: 'Backend', color: 'var(--backend)' },
    { key: 'frontend', label: 'Frontend', color: 'var(--frontend)' }
  ];
  var SUITES = [
    { key: 'unit', label: 'Unitàries', kind: 'Peces aïllades', empty: 'Encara no hi ha dades de les proves unitàries en aquesta branca.' },
    { key: 'integration', label: 'Integració', kind: 'Peces treballant juntes', empty: 'Encara no hi ha dades de les proves d\'integració en aquesta branca.' },
    { key: 'production', label: 'Producció', kind: 'Imatge de producció', only: 'backend', empty: 'Encara no hi ha dades de les proves sobre la imatge de producció en aquesta branca.' },
    { key: 'e2e', label: 'E2E', kind: 'Funcionals', empty: 'Encara no hi ha dades dels E2E en aquesta branca.' }
  ];
  // Suites que compten als totals: la de producció repeteix les altres i no se suma.
  var COUNTED = ['unit', 'integration', 'e2e'];
  var MAX_TREND = 30;
  var CASES_PREVIEW = 12;
  var NS = 'http://www.w3.org/2000/svg';

  var state = {
    data: {}, errors: {}, prs: null, status: null,
    branch: {}, metric: 'coverage', onlyFailing: false, showAll: {}
  };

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
  // Només enllaços a GitHub i, per als informes de Playwright, a https://*.surge.sh.
  function safeUrl(u, allowSurge) {
    if (typeof u !== 'string') return null;
    if (u.indexOf('https://github.com/') === 0) return u;
    if (allowSurge) {
      try {
        var p = new URL(u);
        if (p.protocol === 'https:' && !p.username && !p.password && !p.port &&
            /^[a-z0-9-]+(\.[a-z0-9-]+)*\.surge\.sh$/i.test(p.hostname)) return p.href;
      } catch (e) { return null; }
    }
    return null;
  }
  function link(url, text, cls, allowSurge) {
    var u = safeUrl(url, allowSurge);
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
    if (s < 1) return (Math.round(s * 10) / 10).toLocaleString('ca-ES') + ' s';
    if (s < 60) return Math.round(s) + ' s';
    var m = Math.floor(s / 60), r = Math.round(s % 60);
    if (r === 60) { m++; r = 0; }
    return m + ' min' + (r ? ' ' + r + ' s' : '');
  }
  function pct(part) {
    if (!part || num(part.covered) === null || !num(part.total)) return null;
    return part.covered / part.total * 100;
  }
  function fmtNum(n) { return Math.round(n).toLocaleString('ca-ES'); }
  function fmtPct(p) { return (Math.round(p * 10) / 10).toLocaleString('ca-ES') + ' %'; }
  function normRef(r) { return typeof r === 'string' ? r.replace(/^refs\/heads\//, '') : ''; }
  function shortSha(s) { return typeof s === 'string' && s ? s.slice(0, 7) : '—'; }
  function plural(n, one, many) { return fmtNum(n) + ' ' + (n === 1 ? one : many); }
  function compOf(key) { return COMPONENTS.filter(function (c) { return c.key === key; })[0]; }
  function other(key) { return COMPONENTS.filter(function (c) { return c.key !== key; })[0]; }
  function eventLabel(e) { return e === 'push' ? 'push' : e === 'pull_request' ? 'pull request' : e === 'schedule' ? 'programada' : e === 'workflow_dispatch' ? 'manual' : (e || ''); }

  // ---------- Estats i icones ----------
  var STATUS = {
    success: { label: 'Superades' },
    failure: { label: 'Amb fallades' },
    cancelled: { label: 'Cancel·lades' },
    skipped: { label: 'Omeses' },
    unknown: { label: 'Sense resultat' }
  };
  var CASE_STATUS = {
    passed: { label: 'Superat', ico: 'success' },
    failed: { label: 'Fallat', ico: 'failure' },
    flaky: { label: 'Inestable', ico: 'flaky' },
    skipped: { label: 'Omès', ico: 'skipped' }
  };
  var PATHS = {
    success: 'M5 12.5l4.2 4.2L19 7',
    passed: 'M5 12.5l4.2 4.2L19 7',
    failure: 'M7 7l10 10M17 7L7 17',
    failed: 'M7 7l10 10M17 7L7 17',
    flaky: 'M12 6.5v7M12 17.5v.01',
    cancelled: 'M7 12h10',
    skipped: 'M7 12h10',
    unknown: 'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.4M12 17.5v.01',
    none: 'M7 12h10'
  };
  function statusOf(o) { return STATUS[o] ? o : 'unknown'; }
  function icon(status, cls) {
    var s = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, [
      svg('path', { d: PATHS[status] || PATHS.unknown, fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    ]);
    return el('span', { class: 'ico ' + status + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }, [s]);
  }
  function badge(status, text) {
    return el('span', { class: 'badge ' + status }, [icon(status), text]);
  }
  function combine(outs, conclusions) {
    if (outs.indexOf('failure') >= 0 || conclusions.indexOf('failure') >= 0) return 'failure';
    if (outs.indexOf('cancelled') >= 0) return 'cancelled';
    var real = outs.filter(function (o) { return o !== 'skipped'; });
    if (!real.length) return outs.length ? 'skipped' : 'unknown';
    return real.every(function (o) { return o === 'success'; }) ? 'success' : 'unknown';
  }
  function suitesStatus(suites, runs) {
    var outs = [];
    Object.keys(suites || {}).forEach(function (k) { if (suites[k]) outs.push(statusOf(suites[k].outcome)); });
    return combine(outs, (runs || []).map(function (r) { return r && r.conclusion; }));
  }
  function runStatus(run) { return suitesStatus(run.suites, [run]); }

  // ---------- Dades ----------
  function workflowOf(r) { return r.workflow === 'e2e' ? 'e2e' : 'ci'; } // sense camp = ci
  function runsOf(comp, wf) {
    var d = state.data[comp];
    var rs = d && Array.isArray(d.runs) ? d.runs.filter(function (r) { return r && typeof r === 'object'; }) : [];
    return wf ? rs.filter(function (r) { return workflowOf(r) === wf; }) : rs;
  }
  function byDateDesc(a, b) { return (time(b.created_at) || 0) - (time(a.created_at) || 0); }

  // Branques d'un component: dev, main i la resta per recència.
  function branchesOf(comp) {
    var latest = {};
    runsOf(comp).forEach(function (r) {
      var b = normRef(r.ref);
      if (!b) return;
      var t = time(r.created_at) || 0;
      if (latest[b] === undefined || t > latest[b]) latest[b] = t;
    });
    var names = Object.keys(latest);
    names.sort(function (a, b) {
      var pa = a === 'dev' ? 0 : a === 'main' ? 1 : 2;
      var pb = b === 'dev' ? 0 : b === 'main' ? 1 : 2;
      return pa - pb || latest[b] - latest[a];
    });
    return { names: names, latest: latest };
  }
  // dev si té dades; si no main; si no, la branca amb l'execució més recent.
  function defaultBranch(names) { return names[0] || null; }

  // La més recent; si n'hi ha una de push del mateix commit, es prefereix.
  function pickLatest(rs) {
    rs = rs.slice().sort(byDateDesc);
    if (!rs.length) return null;
    var top = rs[0];
    return rs.filter(function (r) { return r.sha === top.sha && r.event === 'push'; })[0] || top;
  }
  function onBranch(branch) { return function (r) { return normRef(r.ref) === branch; }; }

  // La «foto» d'un component a una branca: l'última CI més l'últim E2E.
  function snapshot(comp, branch) {
    if (!branch || state.errors[comp + '.json']) return null;
    var ci = pickLatest(runsOf(comp, 'ci').filter(onBranch(branch)));
    var e2e = pickLatest(runsOf(comp, 'e2e').filter(onBranch(branch)));
    if (!ci && !e2e) return null;
    var suites = {};
    if (ci && ci.suites) ['unit', 'integration', 'production'].forEach(function (k) { if (ci.suites[k]) suites[k] = ci.suites[k]; });
    var e2eSuite = e2e && e2e.suites && e2e.suites.e2e ? e2e.suites.e2e : null;
    if (e2eSuite) suites.e2e = e2eSuite;
    var runs = [ci, e2e].filter(Boolean);
    var missing = SUITES.filter(function (d) { return (!d.only || d.only === comp) && !suites[d.key]; })
      .map(function (d) { return d.label; });
    var newest = runs.slice().sort(byDateDesc)[0];
    return {
      comp: comp, branch: branch, ci: ci, e2e: e2e, suites: suites,
      status: suitesStatus(suites, runs), missing: missing,
      latestAt: newest.created_at,
      e2eOtherCommit: !!(ci && e2e && ci.sha && e2e.sha && ci.sha !== e2e.sha)
    };
  }

  // Una execució de CI per commit (preferint push), cronològic, només les últimes MAX_TREND.
  function trendRuns(comp, branch) {
    var rs = runsOf(comp, 'ci').filter(onBranch(branch)).sort(byDateDesc);
    var seen = {}, out = [];
    rs.forEach(function (r) {
      var k = r.sha || r.id;
      if (seen[k] === undefined) { seen[k] = out.length; out.push(r); }
      else if (r.event === 'push' && out[seen[k]].event !== 'push') out[seen[k]] = r;
    });
    return out.slice(0, MAX_TREND).reverse();
  }
  // Els números de PR són per repositori: només es busquen execucions del component de la PR.
  function latestForPr(comp, pr, wf) {
    var rs = runsOf(comp, wf).filter(function (r) {
      if (num(r.pr) !== null) return r.pr === pr.number;
      return pr.head_ref && normRef(r.ref) === pr.head_ref;
    }).sort(byDateDesc);
    return rs[0] || null;
  }

  function counts(suite) {
    var t = (suite && suite.tests) || {};
    var total = num(t.total), passed = num(t.passed);
    return {
      total: total, passed: passed,
      flaky: num(t.flaky) || 0,
      failed: num(t.failed) || 0,
      errors: num(t.errors) || 0,
      skipped: (num(t.skipped) || 0) + (num(t.todo) || 0)
    };
  }
  function ciTotals(run) {
    var tot = null, pas = null;
    ['unit', 'integration'].forEach(function (k) {
      var su = run.suites && run.suites[k];
      if (!su) return;
      var c = counts(su);
      if (c.total !== null) tot = (tot || 0) + c.total;
      if (c.passed !== null) pas = (pas || 0) + c.passed;
    });
    return { total: tot, passed: pas };
  }
  function lineCov(suites) {
    var u = suites && suites.unit;
    return u && u.coverage ? pct(u.coverage.lines) : null;
  }

  // ---------- Barra superior i avisos ----------
  // El prefix s'amaga visualment en mòbil, però el llegeix el lector de pantalla.
  function setUpdated(node, prefix, rest) {
    node.textContent = '';
    add(node, [el('span', { class: 'upd-prefix', text: prefix }), rest]);
  }
  function renderUpdated() {
    var checked = state.status && time(state.status.checked_at) > 0 ? state.status.checked_at : null;
    var stamps = [];
    COMPONENTS.forEach(function (c) { if (state.data[c.key] && time(state.data[c.key].updated_at) > 0) stamps.push(state.data[c.key].updated_at); });
    if (state.prs && time(state.prs.updated_at) > 0) stamps.push(state.prs.updated_at);
    stamps.sort(function (a, b) { return time(b) - time(a); });
    var u = document.getElementById('updated');
    var txt = u.querySelector('.updated-text');
    var alerts = document.getElementById('alerts');
    alerts.textContent = '';
    u.className = 'updated';
    // checked_at (status.json) és l'última recollida completa; updated_at només canvia
    // quan canvia el contingut, així que no serveix per detectar una recollida aturada.
    // El batec només es renova cada hora: si les dades han canviat després, la recollida és més recent.
    if (checked && stamps.length && time(stamps[0]) > time(checked)) checked = stamps[0];
    if (checked) {
      var stale = Date.now() - time(checked) > 3 * 3600 * 1000;
      u.classList.add(stale ? 'stale' : 'fresh');
      setUpdated(txt, 'Actualitzat ', ago(checked));
      u.title = 'Última recollida ' + fmtDate(checked) + (stamps.length ? ' · últim canvi a les dades ' + fmtDate(stamps[0]) : '');
      if (stale) alerts.appendChild(el('p', { class: 'alert' }, [icon('flaky'), 'Fa estona que no es completa cap recollida de dades. Pot ser que la recollida automàtica estigui aturada.']));
    } else if (stamps.length) {
      setUpdated(txt, 'Dades ', ago(stamps[0]));
      u.title = 'Últim canvi a les dades ' + fmtDate(stamps[0]);
    } else {
      txt.textContent = 'Sense dades';
      u.title = 'Encara no s\'ha recollit cap dada.';
    }
    Object.keys(state.errors).forEach(function (f) {
      alerts.appendChild(el('p', { class: 'alert err' }, [icon('failure'), 'No s\'ha pogut carregar ' + f + '. La resta de la pàgina es mostra amb les dades disponibles.']));
    });
  }

  // ---------- Resum ----------
  function joinComps(list) { return list.map(function (c) { return 'al ' + c.label.toLowerCase(); }).join(' i '); }

  function renderSummary(snaps) {
    var present = COMPONENTS.filter(function (c) { return snaps[c.key]; });
    var failing = present.filter(function (c) { return snaps[c.key].status === 'failure'; });
    var good = present.filter(function (c) { return snaps[c.key].status === 'success'; });
    // Superades però amb suites esperades sense dades: no es pot dir que passi tot.
    var incomplete = present.filter(function (c) { return snaps[c.key].missing.length; });
    var lacking = {};
    incomplete.forEach(function (c) { snaps[c.key].missing.forEach(function (m) { lacking[m] = true; }); });
    var lackingText = Object.keys(lacking).map(function (m) { return m === 'E2E' ? 'E2E' : 'proves de ' + m.toLowerCase(); }).join(' ni ');
    var missing = COMPONENTS.filter(function (c) { return !snaps[c.key] && !state.errors[c.key + '.json']; });
    var cls = 'none', st = 'none', text;
    if (!present.length) {
      text = 'Encara no hi ha dades de proves';
    } else if (failing.length) {
      cls = 'bad'; st = 'failure';
      text = 'Hi ha proves que fallen ' + joinComps(failing);
    } else if (good.length === present.length && (incomplete.length || missing.length)) {
      st = 'unknown';
      text = 'Les proves executades passen; encara no hi ha ' + (lackingText || 'totes les dades');
    } else if (good.length === present.length) {
      cls = 'ok'; st = 'success';
      text = present.length === COMPONENTS.length ? 'Totes les proves passen' : 'Totes les proves passen ' + joinComps(present);
    } else {
      st = 'unknown';
      text = 'Les proves no tenen un resultat clar';
    }
    var h = document.getElementById('headline');
    h.textContent = text;
    var hi = document.getElementById('headline-icon');
    hi.className = 'hero-icon ' + cls;
    hi.textContent = '';
    hi.appendChild(icon(st, 'lg'));

    var sub = document.getElementById('headline-sub');
    sub.textContent = '';
    COMPONENTS.forEach(function (c) {
      var s = snaps[c.key];
      var part = el('span', { class: 'ref' }, [el('span', { class: 'swatch', style: '--c:' + c.color, 'aria-hidden': 'true' }), c.label + ' · ']);
      if (s) part.appendChild(el('b', { text: s.branch }));
      else part.appendChild(document.createTextNode(state.errors[c.key + '.json'] ? 'no s\'ha pogut carregar' : 'sense dades'));
      sub.appendChild(part);
    });
    if (present.length && missing.length) {
      sub.appendChild(el('span', { text: 'Encara no hi ha dades ' + missing.map(function (c) { return 'del ' + c.label.toLowerCase(); }).join(' ni ') + '.' }));
    }

    // Indicadors agregats (sense la suite de producció).
    var total = 0, passed = 0, failed = 0, anyTests = false, last = null, summed = {};
    present.forEach(function (c) {
      var s = snaps[c.key];
      COUNTED.forEach(function (k) {
        var su = s.suites[k];
        if (!su) return;
        summed[k] = true;
        var n = counts(su);
        if (n.total !== null) { total += n.total; anyTests = true; }
        if (n.passed !== null) passed += n.passed;
        failed += n.failed + n.errors;
      });
      if (!last || time(s.latestAt) > time(last)) last = s.latestAt;
    });
    var box = document.getElementById('kpis');
    box.textContent = '';
    function kpi(label, value, unit, note, mod) {
      var v = el('p', { class: 'kpi-value' }, [value]);
      if (unit) v.appendChild(el('small', { text: unit }));
      box.appendChild(el('div', { class: 'kpi' + (mod ? ' ' + mod : '') }, [
        el('p', { class: 'kpi-label', text: label }), v, note ? el('p', { class: 'kpi-note', text: note }) : null
      ]));
    }
    function kpiNote(done) {
      var names = { unit: 'unitàries', integration: 'integració', e2e: 'E2E' };
      var list = COUNTED.filter(function (k) { return done[k]; }).map(function (k) { return names[k]; });
      if (!list.length) return 'Sense dades';
      var txt = list.length > 1 ? list.slice(0, -1).join(', ') + ' i ' + list[list.length - 1] : list[0];
      return txt.charAt(0).toUpperCase() + txt.slice(1) + '; sense producció';
    }
    kpi('Proves executades', anyTests ? fmtNum(total) : '—', null, kpiNote(summed));
    var rate = anyTests && total > 0 ? passed / total * 100 : null;
    kpi('Superades', rate === null ? '—' : (Math.floor(rate * 10) / 10).toLocaleString('ca-ES'), rate === null ? null : '%',
      anyTests ? fmtNum(passed) + ' de ' + fmtNum(total) : 'Sense dades', rate === null ? null : rate === 100 ? 'ok' : null);
    kpi('Fallades', anyTests ? fmtNum(failed) : '—', null, failed ? 'Inclou errors d\'execució' : anyTests ? 'Cap prova fallida' : 'Sense dades', failed ? 'bad' : null);
    COMPONENTS.forEach(function (c) {
      var s = snaps[c.key];
      var p = s ? lineCov(s.suites) : null;
      kpi('Cobertura ' + c.label.toLowerCase(), p === null ? '—' : (Math.round(p * 10) / 10).toLocaleString('ca-ES'), p === null ? null : '%',
        p === null ? 'Sense dades de cobertura' : 'Línies, proves unitàries' + (c.key === 'backend' ? ' (abast parcial)' : ''));
    });
    kpi('Última execució', last ? ago(last) : '—', null, last ? fmtDate(last) : 'Encara cap', null);
  }

  // ---------- Suite de proves ----------
  function segbar(c) {
    var parts = [
      { n: Math.max(0, (c.passed || 0) - c.flaky), cls: 'seg-p', label: 'superades' },
      { n: c.flaky, cls: 'seg-k', label: 'inestables' },
      { n: c.failed, cls: 'seg-f', label: 'fallides' },
      { n: c.errors, cls: 'seg-e', label: 'errors' },
      { n: c.skipped, cls: 'seg-s', label: 'omeses' }
    ];
    var sum = parts.reduce(function (a, p) { return a + p.n; }, 0) || 1;
    var desc = parts.filter(function (p) { return p.n > 0; }).map(function (p) { return fmtNum(p.n) + ' ' + p.label; }).join(', ');
    var b = el('div', { class: 'segbar', 'aria-hidden': 'true', title: desc || 'cap prova' });
    parts.forEach(function (p) {
      if (p.n <= 0) return;
      var i = el('i', { class: p.cls });
      i.style.flex = p.n / sum + ' 1 0';
      b.appendChild(i);
    });
    return b;
  }
  // Llegenda de la barra, amb la durada al final: substitueix la línia d'estat.
  function segLegend(c, duration) {
    var items = [
      [Math.max(0, (c.passed || 0) - c.flaky), 'seg-p', 'superada', 'superades', true],
      [c.flaky, 'seg-k', 'inestable', 'inestables'],
      [c.failed, 'seg-f', 'fallida', 'fallides'],
      [c.errors, 'seg-e', 'error', 'errors'],
      [c.skipped, 'seg-s', 'omesa', 'omeses']
    ];
    var ul = el('ul', { class: 'seg-legend' });
    items.forEach(function (it) {
      if (!it[0] && !it[4]) return;
      ul.appendChild(el('li', { class: it[1] === 'seg-f' || it[1] === 'seg-e' ? 'crit' : null }, [el('i', { class: it[1], 'aria-hidden': 'true' }), plural(it[0], it[2], it[3])]));
    });
    if (duration) ul.appendChild(el('li', { class: 'dur' }, [svg('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true' }, [
      svg('circle', { cx: 8, cy: 8, r: 6.2, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }),
      svg('path', { d: 'M8 4.8V8l2.2 1.4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' })
    ]), el('span', { class: 'sr-only', text: 'Durada: ' }), duration]));
    return ul;
  }

  function coverageGrid(comp, suite) {
    var cov = suite.coverage;
    var frag = el('div');
    if (!cov) {
      frag.appendChild(el('p', { class: 'cov-scope', text: 'Aquesta execució no inclou dades de cobertura.' }));
      return frag;
    }
    var metrics = [['lines', 'Línies'], ['branches', 'Branques'], ['functions', 'Funcions'], ['statements', 'Sentències']];
    frag.appendChild(el('p', { class: 'cov-title', text: 'Cobertura del codi' }));
    var grid = el('div', { class: 'cov-grid' });
    metrics.forEach(function (m) {
      var part = cov[m[0]];
      var p = pct(part);
      if (p === null) return;
      var meter = el('div', { class: 'meter', style: '--c:' + comp.color, role: 'img', 'aria-label': m[1] + ': ' + fmtPct(p) + ' (' + part.covered + ' de ' + part.total + ')' });
      var fill = el('i');
      fill.style.width = Math.max(0, Math.min(100, p)) + '%';
      meter.appendChild(fill);
      grid.appendChild(el('div', { class: 'cov', title: fmtNum(part.covered) + ' de ' + fmtNum(part.total) }, [
        el('div', { class: 'cov-top' }, [el('span', { text: m[1] }), el('b', { text: fmtPct(p) })]),
        meter
      ]));
    });
    if (!grid.childNodes.length) {
      frag.appendChild(el('p', { class: 'cov-scope', text: 'Aquesta execució no inclou dades de cobertura.' }));
      return frag;
    }
    frag.appendChild(grid);
    if (comp.key === 'backend') frag.appendChild(el('p', { class: 'cov-scope', text: 'Al backend només es mesura app.core, app.schemas i app.model_registry; no cobreix tot el codi.' }));
    return frag;
  }

  function suiteRow(spec, suite, comp, snap) {
    var li = el('li', { class: 'suite' });
    var nameBits = [null, el('span', { class: 'suite-label' }, [spec.label + ' ', el('span', { class: 'suite-kind', text: spec.kind })])];
    var top = el('div', { class: 'suite-top' });
    li.appendChild(top);
    if (!suite) {
      li.classList.add('empty');
      nameBits[0] = icon('none');
      add(top, [el('span', { class: 'suite-name' }, nameBits), el('span', { class: 'suite-count' }, [el('span', { text: 'Sense dades' })])]);
      li.appendChild(el('div', { class: 'suite-body' }, [el('p', { class: 'suite-empty', text: spec.empty })]));
      return li;
    }
    var st = statusOf(suite.outcome);
    var c = counts(suite);
    nameBits[0] = icon(st);
    var cnt = el('span', { class: 'suite-count' });
    if (c.total !== null && c.passed !== null) add(cnt, [el('b', { text: fmtNum(c.passed) }), el('span', { text: ' / ' + fmtNum(c.total) + ' superades' })]);
    else cnt.appendChild(el('span', { text: STATUS[st].label }));
    add(top, [el('span', { class: 'suite-name' }, nameBits), cnt]);

    var body = el('div', { class: 'suite-body' });
    li.appendChild(body);
    var d = fmtDuration(suite.duration_seconds);
    if (c.total !== null && c.total > 0) {
      body.appendChild(segbar(c));
      body.appendChild(segLegend(c, d));
    } else {
      var det = el('p', { class: 'suite-detail' }, [el('span', { text: c.total === 0 ? 'Aquesta suite no ha executat cap prova.' : STATUS[st].label + '; sense recompte de proves.' })]);
      if (d) det.appendChild(el('span', { text: 'Durada ' + d }));
      body.appendChild(det);
    }
    if (spec.key === 'unit') body.appendChild(coverageGrid(comp, suite));
    if (spec.key === 'production') {
      body.appendChild(el('p', { class: 'suite-note', text: 'Repeteix totes les proves sobre la imatge de producció; no se suma a les altres.' }));
    }
    if (spec.key === 'e2e') {
      var extra = el('div', { class: 'e2e-extra' });
      if (typeof suite.paired_ref === 'string' && suite.paired_ref) {
        extra.appendChild(el('span', { class: 'pill', title: 'Branca de l\'altre repositori amb què s\'han executat' }, ['Amb ' + other(comp.key).label.toLowerCase() + ' ', el('b', { text: suite.paired_ref })]));
      }
      var rep = safeUrl(suite.report_url, true);
      if (rep) extra.appendChild(el('a', { class: 'btn-link ext', href: rep, target: '_blank', rel: 'noopener noreferrer', text: 'Informe complet' }));
      if (snap.e2e && snap.e2e.url && safeUrl(snap.e2e.url)) extra.appendChild(link(snap.e2e.url, 'Execució E2E', 'runlink ext'));
      if (extra.childNodes.length) body.appendChild(extra);
      if (snap.e2eOtherCommit) {
        body.appendChild(el('p', { class: 'cov-scope' }, ['Executades sobre el commit ', el('span', { class: 'mono', text: shortSha(snap.e2e.sha) }), ' (' + ago(snap.e2e.created_at) + '), diferent del de la resta de proves.']));
      }
    }
    return li;
  }

  function branchSelect(comp, info) {
    var id = 'branch-' + comp.key;
    var wrap = el('div', { class: 'select-wrap' });
    var s = el('select', { id: id, class: 'select', 'aria-label': 'Branca de referència del ' + comp.label.toLowerCase() });
    wrap.appendChild(svg('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' }, [
      svg('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', d: 'M5 3v10M5 13a1.6 1.6 0 1 0 0 .01M5 3a1.6 1.6 0 1 0 0 .01M11 6a1.6 1.6 0 1 0 0 .01M11 7.6c0 2.4-2.5 2.6-6 3.4' })
    ]));
    wrap.appendChild(s);
    if (!info.names.length) {
      s.appendChild(el('option', { text: 'Cap branca amb dades' }));
      s.disabled = true;
      return wrap;
    }
    info.names.forEach(function (n) {
      var when = ago(new Date(info.latest[n]).toISOString());
      s.appendChild(el('option', { value: n, text: n + (when ? ' · ' + when : '') }));
    });
    s.value = state.branch[comp.key];
    s.addEventListener('change', function (e) {
      state.branch[comp.key] = e.target.value;
      renderBranchDependent();
      var again = document.getElementById(id);
      if (again) again.focus();
    });
    return wrap;
  }

  function column(comp, snap) {
    var card = el('article', { class: 'card comp', 'aria-labelledby': 'col-' + comp.key });
    var head = el('div', { class: 'comp-head' });
    card.appendChild(head);
    var titleRow = el('div', { class: 'comp-title-row' }, [
      el('h3', { id: 'col-' + comp.key, class: 'comp-title' }, [el('span', { class: 'swatch', style: '--c:' + comp.color, 'aria-hidden': 'true' }), comp.label])
    ]);
    head.appendChild(titleRow);

    if (state.errors[comp.key + '.json']) {
      titleRow.appendChild(badge('unknown', 'Sense dades'));
      card.appendChild(el('p', { class: 'comp-error', text: 'No s\'han pogut carregar les dades del ' + comp.label.toLowerCase() + '. Torna-ho a provar d\'aquí uns minuts.' }));
      return card;
    }
    var info = branchesOf(comp.key);
    var partial = snap && snap.status === 'success' && snap.missing.length;
    titleRow.appendChild(!snap ? badge('unknown', 'Sense dades')
      : partial ? badge('unknown', 'Superades · falten ' + snap.missing.join(', '))
      : badge(snap.status, STATUS[snap.status].label));
    var controls = el('div', { class: 'comp-controls' }, [branchSelect(comp, info)]);
    head.appendChild(controls);
    if (!snap) {
      card.appendChild(el('p', { class: 'empty-box', text: 'Encara no hi ha cap execució amb mètriques del ' + comp.label.toLowerCase() + '. Apareixerà quan una execució de proves en publiqui.' }));
      return card;
    }
    var main = snap.ci || snap.e2e;
    var meta = el('p', { class: 'meta' }, [
      el('span', { title: 'Commit' }, [el('span', { class: 'mono', text: shortSha(main.sha) })]),
      el('span', { text: fmtDate(main.created_at), title: ago(main.created_at) }),
      eventLabel(main.event) ? el('span', { text: eventLabel(main.event) }) : null,
      safeUrl(main.url) ? link(main.url, 'Veure l\'execució', 'ext') : null
    ]);
    controls.appendChild(meta);

    var list = el('ul', { class: 'suites' });
    SUITES.forEach(function (spec) {
      if (spec.only && spec.only !== comp.key) return;
      list.appendChild(suiteRow(spec, snap.suites[spec.key], comp, snap));
    });
    card.appendChild(list);
    return card;
  }

  // ---------- Fluxos E2E ----------
  var CASE_ORDER = { failed: 0, flaky: 1, passed: 2, skipped: 3 };
  function caseItem(cs, idx) {
    var st = CASE_STATUS[cs.status] ? cs.status : 'skipped';
    var li = el('li', { class: 'case ' + st });
    var det = el('details');
    if (st === 'failed') det.open = true;
    var steps = Array.isArray(cs.steps) ? cs.steps.filter(function (s) { return s && typeof s === 'object'; }) : [];
    var title = el('span', { class: 'case-title' }, [
      typeof cs.title === 'string' && cs.title ? cs.title : '(flux sense títol)',
      el('span', { class: 'case-file' }, [
        (typeof cs.file === 'string' && cs.file ? cs.file + ' · ' : '') + (steps.length ? plural(steps.length, 'pas', 'passos') : 'sense passos')
      ])
    ]);
    var dur = fmtDuration(cs.duration_seconds);
    det.appendChild(el('summary', { 'aria-label': (cs.title || 'Flux') + ': ' + CASE_STATUS[st].label }, [
      el('span', { title: CASE_STATUS[st].label }, [icon(CASE_STATUS[st].ico)]),
      title,
      el('span', { class: 'case-dur', text: dur || '' }),
      el('span', { class: 'chev', 'aria-hidden': 'true' })
    ]));
    if (st === 'flaky') det.appendChild(el('p', { class: 'case-flaky', text: 'Ha fallat i ha passat en tornar-lo a provar.' }));
    if (steps.length) {
      var ol = el('ol', { class: 'steps', 'aria-label': 'Passos' });
      steps.forEach(function (s) {
        var sst = s.status === 'failed' ? 'failed' : 'passed';
        ol.appendChild(el('li', { class: 'step ' + sst }, [
          el('span', { title: sst === 'failed' ? 'Fallat' : 'Superat' }, [icon(sst === 'failed' ? 'failure' : 'success')]),
          el('span', { class: 'step-title' }, [typeof s.title === 'string' && s.title ? s.title : '(pas sense títol)', el('span', { class: 'sr-only', text: sst === 'failed' ? ' (fallat)' : ' (superat)' })]),
          el('span', { class: 'step-dur', text: fmtDuration(s.duration_seconds) || '' })
        ]));
      });
      det.appendChild(ol);
    } else {
      det.appendChild(el('p', { class: 'no-steps', text: 'Aquest flux no té passos detallats.' }));
    }
    li.appendChild(det);
    return li;
  }

  function flowsCard(comp, snap) {
    var card = el('article', { class: 'card flows-card', 'aria-labelledby': 'flows-' + comp.key });
    var head = el('div', { class: 'flows-head' }, [
      el('h3', { id: 'flows-' + comp.key, class: 'comp-title' }, [el('span', { class: 'swatch', style: '--c:' + comp.color, 'aria-hidden': 'true' }), comp.label])
    ]);
    card.appendChild(head);
    var suite = snap && snap.suites.e2e;
    if (!suite) {
      var why = state.errors[comp.key + '.json'] ? 'No s\'han pogut carregar les dades del ' + comp.label.toLowerCase() + '.'
        : snap ? 'Encara no hi ha dades dels E2E del ' + comp.label.toLowerCase() + ' a ' + snap.branch + '.'
        : 'Encara no hi ha dades dels E2E del ' + comp.label.toLowerCase() + '.';
      card.appendChild(el('p', { class: 'empty-box', text: why }));
      return card;
    }
    var cases = Array.isArray(suite.cases) ? suite.cases.filter(function (c) { return c && typeof c === 'object'; }) : [];
    var tally = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
    cases.forEach(function (c) { tally[CASE_STATUS[c.status] ? c.status : 'skipped']++; });
    var stats = el('div', { class: 'flows-stats' });
    [['failed', 'fallats', 'fallat'], ['flaky', 'inestables', 'inestable'], ['passed', 'superats', 'superat'], ['skipped', 'omesos', 'omès']].forEach(function (k) {
      if (!tally[k[0]]) return;
      stats.appendChild(badge(k[0] === 'skipped' ? 'skipped' : k[0], tally[k[0]] + ' ' + (tally[k[0]] === 1 ? k[2] : k[1])));
    });
    head.appendChild(stats);
    var sub = el('p', { class: 'flows-sub' }, [
      el('span', {}, ['Branca ', el('b', { text: snap.branch })]),
      el('span', {}, ['Commit ', el('span', { class: 'mono', text: shortSha(snap.e2e.sha) })]),
      el('span', { text: fmtDate(snap.e2e.created_at) })
    ]);
    if (typeof suite.paired_ref === 'string' && suite.paired_ref) sub.appendChild(el('span', {}, ['Amb ' + other(comp.key).label.toLowerCase() + ' ', el('b', { text: suite.paired_ref })]));
    card.appendChild(sub);

    if (!cases.length) {
      card.appendChild(el('p', { class: 'empty-box', text: 'Aquesta execució no inclou el detall dels fluxos.' }));
      return card;
    }
    var sorted = cases.map(function (c, i) { return { c: c, i: i }; }).sort(function (a, b) {
      var oa = CASE_ORDER[a.c.status], ob = CASE_ORDER[b.c.status];
      return (oa === undefined ? 3 : oa) - (ob === undefined ? 3 : ob) || a.i - b.i;
    }).map(function (x) { return x.c; });
    if (state.onlyFailing) sorted = sorted.filter(function (c) { return c.status === 'failed' || c.status === 'flaky'; });
    if (!sorted.length) {
      card.appendChild(el('p', { class: 'empty-box', text: 'Cap flux ha fallat en aquesta execució. Desactiva el filtre per veure\'ls tots.' }));
      return card;
    }
    var all = state.showAll[comp.key] || state.onlyFailing;
    var shown = all ? sorted : sorted.slice(0, CASES_PREVIEW);
    var ul = el('ul', { class: 'cases' });
    shown.forEach(function (c, i) { ul.appendChild(caseItem(c, i)); });
    card.appendChild(ul);
    if (shown.length < sorted.length) {
      var btn = el('button', { type: 'button', class: 'btn', text: 'Mostra els ' + sorted.length + ' fluxos' });
      btn.addEventListener('click', function () {
        state.showAll[comp.key] = true;
        renderFlows(currentSnaps());
        var first = document.querySelectorAll('article[aria-labelledby="flows-' + comp.key + '"] .case summary')[CASES_PREVIEW];
        if (first) first.focus();
      });
      card.appendChild(el('div', { class: 'flows-more' }, [btn]));
    }
    return card;
  }

  function renderFlows(snaps) {
    var box = document.getElementById('flows');
    box.textContent = '';
    var any = COMPONENTS.some(function (c) { return snaps[c.key] && snaps[c.key].suites.e2e; });
    document.getElementById('only-failing').disabled = !any;
    if (!any) {
      // Cap component té E2E a la seva branca: un sol avís en lloc de dues targetes buides.
      var refs = COMPONENTS.filter(function (c) { return snaps[c.key]; }).map(function (c) { return c.label.toLowerCase() + ' a ' + snaps[c.key].branch; });
      box.appendChild(el('div', { class: 'card flows-none' }, [el('p', { class: 'empty-box boxed', text: 'Encara no hi ha dades dels E2E' +
        (refs.length ? ' (' + refs.join(', ') + ')' : '') + '. Els fluxos apareixeran aquí quan el workflow de Playwright en publiqui els resultats.' })]));
      return;
    }
    COMPONENTS.forEach(function (c) { box.appendChild(flowsCard(c, snaps[c.key])); });
  }

  // ---------- Seguretat ----------
  var SECURITY_CHECKS = [
    { key: 'dependencies', label: 'Dependències', tool: 'pip-audit / npm audit' },
    { key: 'secrets', label: 'Detecció de secrets', tool: 'Gitleaks' },
    { key: 'sast', label: 'Anàlisi estàtica de seguretat', tool: 'Ruff / Semgrep' }
  ];
  var SECURITY_STATUS = { success: 'Correcte', failure: 'Fallada', skipped: 'Omès', cancelled: 'Cancel·lat', unknown: 'Sense resultat' };

  function securityCard(comp, snap) {
    var card = el('article', { class: 'card comp', 'aria-labelledby': 'security-' + comp.key });
    var run = snap && snap.ci;
    card.appendChild(el('div', { class: 'comp-head' }, [
      el('h3', { id: 'security-' + comp.key, class: 'comp-title' }, [
        el('span', { class: 'swatch', style: '--c:' + comp.color, 'aria-hidden': 'true' }), comp.label
      ]),
      el('p', { class: 'meta' }, [snap ? snap.branch : 'Sense dades', run ? link(run.url, shortSha(run.sha), 'ext') : null,
        run ? fmtDate(run.created_at) : null])
    ]));
    var checks = run && run.security && run.security.checks;
    if (!checks) {
      card.appendChild(el('p', { class: 'empty-box', text: 'Encara no hi ha resultats de seguretat per a aquesta execució. No equival a haver superat els controls.' }));
      return card;
    }
    var rows = el('ul', { class: 'suites' });
    SECURITY_CHECKS.forEach(function (spec) {
      var check = checks[spec.key], status = statusOf(check && check.outcome);
      var row = el('li', { class: 'suite security-check' }, [
        el('div', { class: 'suite-top' }, [
          el('span', { class: 'suite-name', text: spec.label }), badge(status, SECURITY_STATUS[status])
        ]),
        el('p', { class: 'suite-note', text: spec.key === 'dependencies' ? (comp.key === 'backend' ? 'pip-audit' : 'npm audit') :
          spec.key === 'sast' ? (comp.key === 'backend' ? 'Ruff · regles de seguretat' : 'Semgrep') : spec.tool })
      ]);
      if (spec.key === 'dependencies') {
        var report = check && check.report;
        if (!report) {
          row.appendChild(el('p', { class: 'suite-note', text: 'Informe de dependències no disponible.' }));
        } else {
          var count = num(report.finding_count);
          var note = count === 0 && report.complete && status === 'success' ? 'Cap avís de dependències conegut.' :
            count === 0 ? 'L’informe no conté avisos; comprova també el resultat del job.' : plural(count || 0, 'avís', 'avisos');
          if (!report.complete) note += ' Informe parcial: hi ha dependències sense resultat.';
          row.appendChild(el('p', { class: 'suite-note', text: note }));
          if (Array.isArray(report.findings) && report.findings.length) {
            var detail = el('details', { class: 'security-findings' }, [el('summary', { text: 'Veure els avisos' })]);
            var list = el('ul');
            report.findings.forEach(function (finding) {
              var advisoryUrl = /^GHSA-[A-Za-z0-9-]+$/.test(finding.advisory) ? 'https://github.com/advisories/' + finding.advisory : null;
              list.appendChild(el('li', {}, [el('b', { text: finding.package }), ' · ' + finding.version + ' · ',
                link(advisoryUrl, finding.advisory), ' · ' + (finding.severity === 'unknown' ? 'severitat no informada' : finding.severity)]));
            });
            detail.appendChild(list);
            if (report.truncated) detail.appendChild(el('p', { text: 'Es mostren els primers 100 avisos; consulta l’informe complet a Actions.' }));
            row.appendChild(detail);
          }
        }
      }
      if (check) row.appendChild(link(check.url, 'Veure el control a Actions', 'runlink ext'));
      rows.appendChild(row);
    });
    card.appendChild(rows);
    return card;
  }

  function renderSecurity(snaps) {
    var box = document.getElementById('security');
    box.textContent = '';
    COMPONENTS.forEach(function (comp) { box.appendChild(securityCard(comp, snaps[comp.key])); });
  }

  // ---------- Gràfics ----------
  var METRICS = {
    coverage: { label: 'Cobertura', title: 'Cobertura de línies (proves unitàries)', percent: true, good: 'up',
      value: function (r) { return lineCov(r.suites); }, fmt: fmtPct, unit: 'Cobertura' },
    tests: { label: 'Nombre de proves', title: 'Nombre de proves (unitàries + integració)', percent: false, good: null,
      value: function (r) { return ciTotals(r).total; }, fmt: function (v) { return fmtNum(v); }, unit: 'Proves' },
    pass: { label: '% superades', title: 'Percentatge de proves superades (unitàries + integració)', percent: true, good: 'up',
      value: function (r) { var t = ciTotals(r); return t.total ? t.passed / t.total * 100 : null; }, fmt: fmtPct, unit: 'Superades', minSpan: 10 }
  };

  function niceCeil(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / p;
    var n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return n * p;
  }

  function lineChart(host, cfg) {
    // cfg: {title, points:[{run,value}], color, fmt, percent, unitLabel}
    var pts = cfg.points;
    var box = el('div', { class: 'chart-box' });
    host.appendChild(box);
    var W = Math.max(280, Math.round(box.clientWidth || host.clientWidth || 360)), H = 200;
    var m = { l: 40, r: 58, t: 14, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    var vals = pts.map(function (p) { return p.value; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var step;
    if (cfg.percent) {
      // Un rang mínim evita que una variació petita sembli un daltabaix.
      var span = Math.max(hi - lo, cfg.minSpan || 4), cands = [1, 2, 5, 10, 20, 25];
      step = cands.filter(function (c) { return span / c <= 4; })[0] || 25;
      lo = Math.max(0, Math.floor((lo - step * 0.5) / step) * step);
      hi = Math.min(100, Math.ceil((hi + step * 0.5) / step) * step);
      if (hi - lo < (cfg.minSpan || 4)) lo = Math.max(0, hi - Math.ceil((cfg.minSpan || 4) / step) * step);
    } else {
      lo = 0; hi = niceCeil(hi * 1.05); step = hi / 4;
    }
    var nTicks = Math.round((hi - lo) / step);
    var X = function (i) { return m.l + i * iw / (pts.length - 1); };
    var Y = function (v) { return m.t + ih - (v - lo) / (hi - lo) * ih; };

    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, role: 'group', tabindex: '0',
      'aria-label': cfg.title + ': ' + pts.length + ' execucions. Fes servir les fletxes per recórrer els punts.' });
    for (var t = 0; t <= nTicks; t++) {
      var v = lo + step * t, y = Y(v);
      s.appendChild(svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, stroke: t === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }));
      s.appendChild(svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', text: cfg.percent ? Math.round(v) + ' %' : fmtNum(v) }));
    }
    s.appendChild(svg('text', { x: m.l, y: H - 6, 'text-anchor': 'start', text: fmtShort(pts[0].run.created_at) }));
    s.appendChild(svg('text', { x: W - m.r, y: H - 6, 'text-anchor': 'end', text: fmtShort(pts[pts.length - 1].run.created_at) }));

    var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.value).toFixed(1); }).join(' ');
    var area = line + ' L' + X(pts.length - 1).toFixed(1) + ' ' + (m.t + ih) + ' L' + X(0).toFixed(1) + ' ' + (m.t + ih) + ' Z';
    s.appendChild(svg('path', { d: area, fill: cfg.color, 'fill-opacity': 0.1, stroke: 'none' }));
    s.appendChild(svg('path', { d: line, fill: 'none', stroke: cfg.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));

    var cross = svg('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--ink-3)', 'stroke-width': 1, visibility: 'hidden' });
    s.appendChild(cross);
    var anyFail = false;
    pts.forEach(function (p, i) {
      var failed = runStatus(p.run) === 'failure';
      if (failed) anyFail = true;
      var x = X(i), y = Y(p.value);
      if (failed) {
        s.appendChild(svg('path', { d: 'M' + x + ' ' + (y - 6.5) + ' L' + (x + 6.5) + ' ' + y + ' L' + x + ' ' + (y + 6.5) + ' L' + (x - 6.5) + ' ' + y + ' Z',
          fill: 'var(--crit)', stroke: 'var(--surface)', 'stroke-width': 2 }));
      } else if (i === pts.length - 1) {
        s.appendChild(svg('circle', { cx: x, cy: y, r: 5, fill: cfg.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
      }
    });
    var hot = svg('circle', { r: 5, fill: cfg.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    s.appendChild(hot);
    var last = pts[pts.length - 1];
    s.appendChild(svg('text', { class: 'endlabel', x: X(pts.length - 1) + 10, y: Y(last.value) + 4, text: cfg.fmt(last.value) }));
    box.appendChild(s);

    var tip = el('div', { class: 'tip', role: 'status', hidden: true });
    box.appendChild(tip);
    var current = -1;
    function show(i) {
      i = Math.max(0, Math.min(pts.length - 1, i));
      current = i;
      var p = pts[i], x = X(i), y = Y(p.value);
      var rect = s.getBoundingClientRect();
      var k = rect.width ? rect.width / W : 1;
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      hot.setAttribute('cx', x); hot.setAttribute('cy', y); hot.setAttribute('visibility', 'visible');
      tip.textContent = '';
      var rs = runStatus(p.run);
      add(tip, [el('span', { class: 'k', style: '--c:' + cfg.color }), el('b', { text: cfg.fmt(p.value) }), el('br'),
        el('span', { class: 'sub', text: fmtDate(p.run.created_at) + ' · ' }), el('span', { class: 'mono sub', text: shortSha(p.run.sha) })]);
      if (rs === 'failure') add(tip, [el('br'), el('span', { text: 'Execució amb fallades' })]);
      tip.hidden = false;
      var tw = tip.offsetWidth, bw = box.clientWidth;
      tip.style.left = Math.max(tw / 2, Math.min(bw - tw / 2, x * k)) + 'px';
      tip.style.top = (y * k) + 'px';
      tip.style.transform = y * k - tip.offsetHeight - 14 < 0 ? 'translate(-50%, 14px)' : '';
    }
    function hide() { current = -1; tip.hidden = true; cross.setAttribute('visibility', 'hidden'); hot.setAttribute('visibility', 'hidden'); }
    function nearest(ev) {
      var r = s.getBoundingClientRect();
      var px = (ev.clientX - r.left) * (W / r.width);
      return Math.round((px - m.l) / iw * (pts.length - 1));
    }
    s.addEventListener('pointermove', function (ev) { show(nearest(ev)); });
    s.addEventListener('pointerdown', function (ev) { show(nearest(ev)); });
    s.addEventListener('pointerleave', function () { if (document.activeElement !== s) hide(); });
    s.addEventListener('blur', hide);
    s.addEventListener('focus', function () { show(current < 0 ? pts.length - 1 : current); });
    s.addEventListener('keydown', function (ev) {
      var key = ev.key, n = current < 0 ? pts.length - 1 : current;
      if (key === 'ArrowLeft') n--; else if (key === 'ArrowRight') n++;
      else if (key === 'Home') n = 0; else if (key === 'End') n = pts.length - 1;
      else if (key === 'Escape') { hide(); return; } else return;
      ev.preventDefault();
      show(n);
    });

    if (anyFail) host.appendChild(el('p', { class: 'legend' }, [el('span', {}, [el('i', { class: 'dia', 'aria-hidden': 'true' }), 'Execució amb fallades'])]));
    var tbl = el('table', {}, [
      el('thead', {}, [el('tr', {}, [el('th', { text: 'Data' }), el('th', { text: 'Commit' }), el('th', { text: cfg.unitLabel, class: 'num' }), el('th', { text: 'Estat' })])]),
      el('tbody', {}, pts.slice().reverse().map(function (p) {
        return el('tr', {}, [
          el('td', { text: fmtDate(p.run.created_at) }),
          el('td', {}, [el('span', { class: 'mono', text: shortSha(p.run.sha) })]),
          el('td', { class: 'num', text: cfg.fmt(p.value) }),
          el('td', { text: STATUS[runStatus(p.run)].label })
        ]);
      }))
    ]);
    host.appendChild(el('details', { class: 'tbl' }, [el('summary', { text: 'Veure com a taula' }), el('div', { class: 'scroll' }, [tbl])]));
  }

  function renderMetricSwitch() {
    var g = document.getElementById('metric');
    g.textContent = '';
    var keys = Object.keys(METRICS);
    keys.forEach(function (k, idx) {
      var b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(state.metric === k), tabindex: state.metric === k ? '0' : '-1', text: METRICS[k].label });
      b.addEventListener('click', function () { state.metric = k; renderMetricSwitch(); renderTrends(currentSnaps()); g.querySelector('[aria-checked="true"]').focus(); });
      b.addEventListener('keydown', function (ev) {
        var d = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        ev.preventDefault();
        state.metric = keys[(idx + d + keys.length) % keys.length];
        renderMetricSwitch(); renderTrends(currentSnaps());
        g.querySelector('[aria-checked="true"]').focus();
      });
      g.appendChild(b);
    });
  }

  function renderTrends(snaps) {
    var box = document.getElementById('trends');
    box.textContent = '';
    var metric = METRICS[state.metric];
    var draws = [];
    COMPONENTS.forEach(function (comp) {
      var sec = el('article', { class: 'card trend', 'aria-labelledby': 'trend-' + comp.key });
      var head = el('div', { class: 'trend-head' });
      var left = el('div', {}, [
        el('h3', { id: 'trend-' + comp.key, class: 'comp-title' }, [el('span', { class: 'swatch', style: '--c:' + comp.color, 'aria-hidden': 'true' }), comp.label]),
        el('p', { class: 'trend-ref', text: metric.title })
      ]);
      head.appendChild(left);
      sec.appendChild(head);
      box.appendChild(sec);
      if (state.errors[comp.key + '.json']) {
        sec.appendChild(el('p', { class: 'empty-box boxed', text: 'No s\'han pogut carregar les dades d\'aquest component.' }));
        return;
      }
      var branch = state.branch[comp.key];
      var runs = branch ? trendRuns(comp.key, branch) : [];
      var pts = runs.map(function (r) { return { run: r, value: metric.value(r) }; }).filter(function (p) { return p.value !== null && isFinite(p.value); });
      if (branch) left.appendChild(el('p', { class: 'trend-ref' }, ['Branca ', el('b', { text: branch }), pts.length ? ' · ' + plural(pts.length, 'execució', 'execucions') : '']));
      if (pts.length) {
        var lastV = pts[pts.length - 1].value;
        var now = el('div', { class: 'trend-now' }, [el('b', { text: metric.fmt(lastV) })]);
        if (pts.length > 1) {
          var dv = lastV - pts[pts.length - 2].value;
          var adv = Math.round(Math.abs(dv) * 10) / 10;
          var txt = Math.abs(dv) < 0.05 ? 'Sense canvis' : (dv > 0 ? '+' : '−') + (metric.percent ? adv.toLocaleString('ca-ES') + (adv === 1 ? ' punt' : ' punts') : fmtNum(Math.abs(dv)));
          var dir = Math.abs(dv) < 0.05 || !metric.good ? '' : (dv > 0 ? 'up' : 'down');
          now.appendChild(el('span', { class: 'delta-row' }, [el('span', { class: 'delta ' + dir, text: txt }), ' vs. l\'anterior']));
        }
        head.appendChild(now);
      }
      if (pts.length < 2) {
        sec.appendChild(el('p', { class: 'empty-box boxed', text: pts.length === 1
          ? 'Només hi ha una execució amb aquesta dada. Calen almenys dues per dibuixar una tendència.'
          : 'Encara no hi ha dades per mostrar aquesta tendència. Calen almenys dues execucions.' }));
        return;
      }
      var host = el('div');
      sec.appendChild(host);
      var c = comp.color;
      draws.push(function () { lineChart(host, { title: comp.label + ', ' + metric.title, points: pts, color: c, percent: metric.percent, minSpan: metric.minSpan, unitLabel: metric.unit, fmt: metric.fmt }); });
    });
    draws.forEach(function (f) { f(); });
  }

  // ---------- PRs ----------
  function prResults(comp, pr) {
    var ci = latestForPr(comp, pr, 'ci');
    var e2e = latestForPr(comp, pr, 'e2e');
    var wrap = el('div', { class: 'pr-res' });
    if (!ci && !e2e) {
      wrap.appendChild(el('span', { class: 'nodata', text: 'Encara sense resultats de proves' }));
      return wrap;
    }
    var chips = el('div', { class: 'chips' });
    SUITES.forEach(function (spec) {
      if (spec.only && spec.only !== comp) return;
      var run = spec.key === 'e2e' ? e2e : ci;
      var su = run && run.suites && run.suites[spec.key];
      if (!su) {
        chips.appendChild(el('span', { class: 'chip', title: spec.label + ': sense dades' }, [icon('none'), el('span', { text: spec.label }), el('span', { class: 'n', text: '—' })]));
        return;
      }
      var st = statusOf(su.outcome), c = counts(su);
      var txt = c.total !== null && c.passed !== null ? fmtNum(c.passed) + '/' + fmtNum(c.total) : STATUS[st].label;
      chips.appendChild(el('span', { class: 'chip ' + st, title: spec.label + ': ' + STATUS[st].label }, [
        icon(st), el('span', { text: spec.label }), el('span', { class: 'n', text: txt })
      ]));
    });
    var security = ci && ci.security && ci.security.checks;
    if (security) SECURITY_CHECKS.forEach(function (spec) {
      var check = security[spec.key], st = statusOf(check && check.outcome);
      chips.appendChild(el('span', { class: 'chip ' + st, title: spec.label + ': ' + SECURITY_STATUS[st] }, [
        icon(st), el('span', { text: spec.label }), el('span', { class: 'n', text: SECURITY_STATUS[st] })
      ]));
    });
    wrap.appendChild(chips);
    var links = el('div', { class: 'meta' });
    if (ci && safeUrl(ci.url)) links.appendChild(link(ci.url, 'Execució de proves', 'runlink ext'));
    if (e2e && safeUrl(e2e.url)) links.appendChild(link(e2e.url, 'Execució E2E', 'runlink ext'));
    var rep = e2e && e2e.suites && e2e.suites.e2e ? safeUrl(e2e.suites.e2e.report_url, true) : null;
    if (rep) links.appendChild(el('a', { class: 'runlink ext', href: rep, target: '_blank', rel: 'noopener noreferrer', text: 'Informe E2E' }));
    if (links.childNodes.length) wrap.appendChild(links);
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
    var ul = el('ul', { class: 'pr-list' });
    prs.forEach(function (e) {
      var p = e.pr, comp = compOf(e.comp);
      var title = el('div', { class: 'pr-title' }, [
        el('span', {}, [
          el('span', { class: 'pr-num', text: '#' + (num(p.number) !== null ? p.number : '?') + ' ' }),
          link(p.url, typeof p.title === 'string' && p.title ? p.title : '(sense títol)')
        ]),
        p.draft ? el('span', { class: 'draft', text: 'Esborrany' }) : null
      ]);
      var sub = el('div', { class: 'pr-sub' }, [
        el('span', { class: 'comp-tag' }, [el('span', { class: 'swatch', style: '--c:' + comp.color, 'aria-hidden': 'true' }), comp.label]),
        el('span', { class: 'refs', text: (p.head_ref || '?') + ' → ' + (p.base_ref || '?') }),
        el('span', { text: (p.author || 'autor desconegut') }),
        p.updated_at ? el('span', { text: 'actualitzada ' + ago(p.updated_at) }) : null
      ]);
      var res = state.errors[e.comp + '.json'] ? el('div', { class: 'pr-res' }, [el('span', { class: 'nodata', text: 'Dades no disponibles' })]) : prResults(e.comp, p);
      ul.appendChild(el('li', { class: 'pr' }, [el('div', {}, [title, sub]), res]));
    });
    box.appendChild(ul);
  }

  // ---------- Càrrega i orquestració ----------
  function load(name) {
    return fetch('data/' + name, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('format');
      return { name: name, data: d };
    }, function () { return { name: name, error: true }; });
  }

  function currentSnaps() {
    var snaps = {};
    COMPONENTS.forEach(function (c) { snaps[c.key] = snapshot(c.key, state.branch[c.key]); });
    return snaps;
  }

  function renderColumns(snaps) {
    var box = document.getElementById('columns');
    box.textContent = '';
    COMPONENTS.forEach(function (c) { box.appendChild(column(c, snaps[c.key])); });
  }

  function renderBranchDependent() {
    var snaps = currentSnaps();
    renderSummary(snaps);
    renderColumns(snaps);
    renderSecurity(snaps);
    renderFlows(snaps);
    renderTrends(snaps);
  }

  function renderAll() {
    COMPONENTS.forEach(function (c) {
      var names = branchesOf(c.key).names;
      if (!state.branch[c.key] || names.indexOf(state.branch[c.key]) < 0) state.branch[c.key] = defaultBranch(names);
    });
    renderUpdated();
    renderMetricSwitch();
    renderBranchDependent();
    renderPrs();
  }

  function init() {
    document.getElementById('only-failing').addEventListener('change', function (e) {
      state.onlyFailing = e.target.checked;
      renderFlows(currentSnaps());
    });
    var timer, lastWidth = window.innerWidth;
    window.addEventListener('resize', function () {
      // els navegadors mòbils disparen resize en canviar només l'alçada (barra d'adreces)
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      clearTimeout(timer);
      timer = setTimeout(function () { renderTrends(currentSnaps()); }, 150);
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
