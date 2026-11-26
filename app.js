/* Dealer Performance Dashboard – website (login, Regional / Dealer / Geo views, admin). */
(function () {
  'use strict';
  var CFG = window.DASH_CONFIG || {};
  var E = window.Engine;
  var MONTHS = E.MONTHS;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var app = $('#app');
  var S = { token: null, user: null, D: null, version: '', updatedAt: '', f: {}, charts: [] };

  // ---------------------------------------------------------------- utils
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function nf(v, d) { return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function fmt(v, t) {
    if (v === '' || v === null || v === undefined) return { t: '' };
    if (typeof v === 'string') return { t: v };
    if (!isNum(v)) return { t: '' };
    switch (t) {
      case 'int': return { t: v === 0 ? '–' : nf(v, 0) };
      case 'dec1': return { t: v === 0 ? '–' : nf(v, 1) };
      case 'dec2': return { t: v === 0 ? '–' : nf(v, 2) };
      case 'plain2': return { t: nf(v, 2) };
      case 'pct1': return { t: v === 0 ? '–' : nf(v * 100, 1) + '%' };
      case 'gpct': return v > 0 ? { t: '▲ ' + nf(v * 100, 1) + '%' } : v < 0 ? { t: '▼ ' + nf(-v * 100, 1) + '%', c: 'neg' } : { t: '0.0%' };
      case 'gpp': return v > 0 ? { t: '▲ ' + nf(v, 1) + ' pp' } : v < 0 ? { t: '▼ ' + nf(-v, 1) + ' pp', c: 'neg' } : { t: '0.0 pp' };
      case 'gppInv': return v > 0 ? { t: '▲ ' + nf(v, 1) + ' pp', c: 'neg' } : v < 0 ? { t: '▼ ' + nf(-v, 1) + ' pp' } : { t: '0.0 pp' };
      case 'gdec1Inv': return v > 0 ? { t: '▲ ' + nf(v, 1), c: 'neg' } : v < 0 ? { t: '▼ ' + nf(-v, 1) } : { t: '0.0' };
      case 'gdec2': return v > 0 ? { t: '▲ ' + nf(v, 2) } : v < 0 ? { t: '▼ ' + nf(-v, 2), c: 'neg' } : { t: '0.00' };
      case 'rs': return { t: v === 0 ? '–' : (v < 0 ? '-₹ ' + nf(-v, 0) : '₹ ' + nf(v, 0)) };
      default: return { t: nf(v, 2) };
    }
  }
  function F(v, t) { var r = fmt(v, t); return r.c ? '<span class="' + r.c + '">' + esc(r.t) + '</span>' : esc(r.t); }
  function lyText(v, t) {
    if (!isNum(v)) return 'LY  –';
    if (t === 'int') return 'LY  ' + nf(v, 0);
    if (t === 'dec2') return 'LY  ' + nf(v, 2);
    if (t === 'pct') return 'LY  ' + nf(v * 100, 1) + '%';
    if (t === 'dec1') return 'LY  ' + nf(v, 1);
    return 'LY  ' + v;
  }
  function hexToRgb(h) { h = h.replace('#', ''); return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)]; }
  function mix(a, b, t) { var x = hexToRgb(a), y = hexToRgb(b); return 'rgb(' + x.map(function (v, i) { return Math.round(v + (y[i] - v) * t); }).join(',') + ')'; }
  function percentile(arr, p) { var a = arr.slice().sort(function (x, y) { return x - y; }); if (!a.length) return 0; var idx = (a.length - 1) * p, lo = Math.floor(idx), hi = Math.ceil(idx); return a[lo] + (a[hi] - a[lo]) * (idx - lo); }
  var RED = '#F8D7DA', YEL = '#FFF3CD', GRN = '#D4EDDA';
  function scaleColor(v, stats, dir) {
    if (!isNum(v) || !stats) return '';
    var lo = stats.min, mid = stats.mid, hi = stats.max, c1 = dir === 'up' ? RED : GRN, c3 = dir === 'up' ? GRN : RED;
    if (hi === lo) return mix(c1, c3, 0.5) === '' ? '' : YEL;
    if (v <= mid) return mix(c1, YEL, mid === lo ? 1 : (v - lo) / (mid - lo));
    return mix(YEL, c3, hi === mid ? 1 : (v - mid) / (hi - mid));
  }
  function toast(msg, ok) { var d = document.createElement('div'); d.className = ok ? 'ok' : 'err'; d.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99;max-width:420px;box-shadow:0 4px 12px rgba(0,0,0,.2)'; d.textContent = msg; document.body.appendChild(d); setTimeout(function () { d.remove(); }, 4500); }

  // ---------------------------------------------------------------- API + compression
  function api(action, body) {
    if (!CFG.apiUrl) return Promise.reject(new Error('The back-end address is not set yet (config.js).'));
    var payload = Object.assign({ action: action, token: S.token }, body || {});
    return fetch(CFG.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        var j; try { j = JSON.parse(t); } catch (e) { throw new Error('The data service did not answer properly. Check your internet connection and try again.'); }
        if (!j.ok) { if (/session has expired|log in again/i.test(j.error || '')) { logout(true); } throw new Error(j.error || 'Something went wrong.'); }
        return j;
      });
  }
  var hasStreams = typeof DecompressionStream !== 'undefined' && typeof CompressionStream !== 'undefined';
  function b64ToBytes(b64) { var bin = atob(b64), n = bin.length, u = new Uint8Array(n); for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i); return u; }
  function bytesToB64(u) { var s = '', CH = 0x8000; for (var i = 0; i < u.length; i += CH) s += String.fromCharCode.apply(null, u.subarray(i, i + CH)); return btoa(s); }
  function gunzipB64(b64) { var st = new Blob([b64ToBytes(b64)]).stream().pipeThrough(new DecompressionStream('gzip')); return new Response(st).text(); }
  function gzipB64(text) { var st = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')); return new Response(st).arrayBuffer().then(function (b) { return bytesToB64(new Uint8Array(b)); }); }

  // ---------------------------------------------------------------- session
  function saveSession() { try { sessionStorage.setItem('dpd_session', JSON.stringify({ token: S.token, user: S.user })); } catch (e) { } }
  function loadSession() { try { var s = JSON.parse(sessionStorage.getItem('dpd_session') || 'null'); if (s && s.token) { S.token = s.token; S.user = s.user; return true; } } catch (e) { } return false; }
  function logout(silent) {
    if (S.token && !silent) api('logout').catch(function () { });
    S.token = null; S.user = null; S.D = null; try { sessionStorage.removeItem('dpd_session'); } catch (e) { }
    destroyCharts(); showLogin();
  }

  function shell(inner) {
    return '<div class="center"><div class="panel"><div class="band">🚗 ' + esc(CFG.title || 'Dealer Performance Dashboard') + '</div>' + inner + '</div></div>';
  }
  function boot() {
    if (!CFG.apiUrl) { app.innerHTML = shell('<div class="body"><div class="err">This site is not connected to its data service yet. Put the Apps Script web-app address into <b>config.js</b>.</div></div>'); return; }
    app.innerHTML = '<div class="loading"><div class="spinner"></div>Connecting…</div>';
    if (loadSession()) { loadData(); return; }
    api('status').then(function (st) { if (!st.configured) showSetup(); else showLogin(); }).catch(function (e) { app.innerHTML = shell('<div class="body"><div class="err">' + esc(e.message) + '</div><button class="btn" onclick="location.reload()">Try again</button></div>'); });
  }
  function showSetup() {
    app.innerHTML = shell('<form id="setup"><p class="muted">First-time setup: create the <b>admin</b> login. Only you will use it; dealer logins are created later from the Admin page.</p><div id="msg"></div>' +
      '<div class="field"><label>Admin login ID</label><input name="id" required minlength="3" maxlength="30" autocomplete="username"></div>' +
      '<div class="field"><label>Password (min 8 characters)</label><input name="pw" type="password" required minlength="8" autocomplete="new-password"></div>' +
      '<div class="field"><label>Repeat password</label><input name="pw2" type="password" required minlength="8" autocomplete="new-password"></div>' +
      '<button class="btn" type="submit">Create admin login</button></form>');
    $('#setup').onsubmit = function (ev) {
      ev.preventDefault(); var f = ev.target;
      if (f.pw.value !== f.pw2.value) { $('#msg').innerHTML = '<div class="err">The two passwords are different.</div>'; return; }
      api('setupAdmin', { id: f.id.value.trim(), password: f.pw.value }).then(function () { return doLogin(f.id.value.trim(), f.pw.value); }).catch(function (e) { $('#msg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }
  function showLogin() {
    app.innerHTML = shell('<form id="login"><div id="msg"></div>' +
      '<div class="field"><label>Login ID</label><input name="id" required autocomplete="username" autocapitalize="none"></div>' +
      '<div class="field"><label>Password</label><input name="pw" type="password" required autocomplete="current-password"></div>' +
      '<button class="btn" type="submit" style="width:100%">Log in</button><p class="muted" style="margin-top:12px">Each dealer sees only its own data. Forgot your password? Ask the Regional Customer Care team to reset it.</p></form>');
    $('#login').onsubmit = function (ev) {
      ev.preventDefault(); var f = ev.target; var b = f.querySelector('button'); b.disabled = true; b.textContent = 'Checking…';
      doLogin(f.id.value.trim(), f.pw.value).catch(function (e) { $('#msg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; b.disabled = false; b.textContent = 'Log in'; });
    };
  }
  function doLogin(id, pw) { return api('login', { id: id, password: pw }).then(function (r) { S.token = r.token; S.user = r.user; saveSession(); return loadData(); }); }

  function loadData() {
    app.innerHTML = '<div class="loading"><div class="spinner"></div>Loading your dashboard…</div>';
    return api('getData', { plain: !hasStreams }).then(function (r) {
      S.user = r.user || S.user; saveSession(); S.version = r.version || ''; S.updatedAt = r.updatedAt || '';
      if (r.empty) { S.D = null; return null; }
      return (r.json ? Promise.resolve(r.json) : gunzipB64(r.payload)).then(function (txt) { S.D = E.prepare(JSON.parse(txt)); });
    }).then(function () { initFilters(); route(); }).catch(function (e) {
      if (!S.token) return;
      app.innerHTML = shell('<div class="body"><div class="err">' + esc(e.message) + '</div><button class="btn" id="retry">Try again</button> <button class="btn ghost" id="lo">Log out</button></div>');
      $('#retry').onclick = loadData; $('#lo').onclick = function () { logout(); };
    });
  }

  // ---------------------------------------------------------------- filters & routing
  function role() { return S.user ? S.user.role : ''; }
  function latestPeriod(D) {
    var fy = D.fyList.slice().reverse().find(function (y) { return D.data.some(function (r) { return r[0] && String(r[0]).toLowerCase() === y.toLowerCase(); }); }) || D.fyList[D.fyList.length - 1];
    var mx = 0; D.data.forEach(function (r) { if (r[0] && String(r[0]).toLowerCase() === String(fy).toLowerCase() && typeof r[2] === 'number' && r[2] > mx) mx = r[2]; });
    return { fy: fy, mon: MONTHS[Math.max(1, Math.min(12, mx)) - 1] };
  }
  function initFilters() {
    var D = S.D; if (!D) return;
    var saved = {}; try { saved = JSON.parse(sessionStorage.getItem('dpd_f_' + S.version + '_' + (S.user && S.user.id)) || '{}'); } catch (e) { }
    var p = latestPeriod(D);
    var r = role();
    var regions = r === 'admin' ? D.regions : [S.user.scope];
    var defRegion = r === 'region' ? S.user.scope : (CFG.defaultRegion && regions.indexOf(CFG.defaultRegion) >= 0 ? CFG.defaultRegion : (regions.indexOf('ALL REGIONS') >= 0 && regions.length > 1 ? regions[1] : regions[0]));
    S.f = saved.regional ? saved : {
      regional: { region: defRegion, seg: 'PV+EV', fy: p.fy, mon: p.mon },
      dealer: { region: r === 'group' ? '' : defRegion, seg: 'PV+EV', code: '', fy: p.fy, mon: p.mon },
      geo: { kpi: (D.mapKpis[0] || {}).name || '' }
    };
    if (r === 'region') { S.f.regional.region = S.user.scope; S.f.dealer.region = S.user.scope; }
    if (!S.f.dealer.code || !E.masterBy(D, S.f.dealer.code)) { var dl = dealerOptions(); S.f.dealer.code = dl.length ? dl[0].code : ''; }
  }
  function saveFilters() { try { sessionStorage.setItem('dpd_f_' + S.version + '_' + (S.user && S.user.id), JSON.stringify(S.f)); } catch (e) { } }
  function views() {
    var r = role(), v = [];
    if (r === 'admin' || r === 'region') v.push(['regional', 'Regional view']);
    v.push(['dealer', 'Dealer view']);
    if (r === 'admin' || r === 'region') v.push(['geo', 'Geo map']);
    if (r === 'admin') v.push(['admin', 'Admin']);
    return v;
  }
  function route() {
    var vs = views(); var h = (location.hash || '').replace('#', '');
    if (!vs.some(function (x) { return x[0] === h; })) h = S.D ? vs[0][0] : (role() === 'admin' ? 'admin' : 'dealer');
    S.view = h; render();
  }
  window.addEventListener('hashchange', function () { if (S.token) route(); });

  function topbar() {
    var upd = S.updatedAt ? new Date(S.updatedAt) : null;
    var updTxt = upd ? 'Data updated ' + upd.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'No data uploaded yet';
    var who = S.user ? (S.user.name || S.user.id) : '';
    var roleTxt = { admin: 'Admin', region: 'Region ' + (S.user ? S.user.scope : ''), group: 'Dealer' }[role()] || '';
    return '<div class="topbar"><div class="brand">🚗 ' + esc(CFG.title || 'Dealer Performance Dashboard') + '<small>' + esc(updTxt) + '</small></div><div class="tabs">' +
      views().map(function (v) { return '<button class="tab' + (S.view === v[0] ? ' active' : '') + '" data-v="' + v[0] + '">' + v[1] + '</button>'; }).join('') +
      '</div><div class="spacer"></div><div class="userbox"><span><b>' + esc(who) + '</b> · ' + esc(roleTxt) + '</span><button class="linkbtn" id="chpw">Change password</button><button class="linkbtn" id="logout">Log out</button></div></div>';
  }
  function destroyCharts() { S.charts.forEach(function (c) { try { c.destroy(); } catch (e) { } }); S.charts = []; }
  function render() {
    destroyCharts();
    var body = '';
    if (!S.D && S.view !== 'admin') body = '<div class="sheet"><div class="band">Dealer Performance Dashboard</div><div class="loading">No data has been published yet.' + (role() === 'admin' ? ' Open <b>Admin</b> and upload the Excel file.' : ' Please check again later.') + '</div></div>';
    else if (S.view === 'regional') body = viewRegional();
    else if (S.view === 'dealer') body = viewDealer();
    else if (S.view === 'geo') body = viewGeo();
    else if (S.view === 'admin') body = '<div class="admin" id="adminroot"></div>';
    app.innerHTML = topbar() + body;
    app.querySelectorAll('.tab').forEach(function (b) { b.onclick = function () { location.hash = b.dataset.v; }; });
    $('#logout').onclick = function () { logout(); };
    $('#chpw').onclick = changePasswordDialog;
    app.querySelectorAll('[data-f]').forEach(function (el) {
      el.onchange = function () {
        var parts = el.dataset.f.split('.'); S.f[parts[0]][parts[1]] = el.value;
        if (parts[0] === 'dealer' && (parts[1] === 'region' || parts[1] === 'seg')) { var dl = dealerOptions(); if (!dl.some(function (m) { return m.code === S.f.dealer.code; })) S.f.dealer.code = dl.length ? dl[0].code : ''; }
        saveFilters(); render();
      };
    });
    if (S.view === 'admin') renderAdmin();
    if (S.pendingCharts) { var pc = S.pendingCharts; S.pendingCharts = null; setTimeout(function () { pc.forEach(drawChart); }, 0); }
  }

  // ---------------------------------------------------------------- building blocks
  function sel(path, value, options, labelFn) {
    return '<select data-f="' + path + '">' + options.map(function (o) { var v = typeof o === 'object' ? o.v : o; var l = typeof o === 'object' ? o.l : o; return '<option value="' + esc(v) + '"' + (String(v) === String(value) ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('') + '</select>';
  }
  function fbox(label, inner, cls) { return '<div class="fbox ' + (cls || '') + '"><label>' + label + '</label>' + inner + '</div>'; }
  function ro(v, blue) { return '<div class="ro' + (blue ? ' blue' : '') + '">' + esc(v) + '</div>'; }
  function card(color, label, val, ly, dl, ft) { return '<div class="card" style="border-top-color:' + color + '"><div class="lab">' + label + '</div><div class="val">' + val + '</div><div class="ly">' + (ly || '&nbsp;') + '</div><div class="dl">' + (dl || '&nbsp;') + '</div><div class="ft">' + (ft || '&nbsp;') + '</div></div>'; }
  function sect(t, t2) { return t2 ? '<div class="sect split"><span>' + esc(t) + '</span><span>' + esc(t2) + '</span></div>' : '<div class="sect">' + esc(t) + '</div>'; }

  // cols: {h, k, f, bar, scale:'up'|'down', na, cls, fn(row) for custom html}
  function table(cols, rows, totals, opts) {
    opts = opts || {};
    var stats = {};
    cols.forEach(function (c) {
      var vals = rows.map(function (r) { return r[c.k]; }).filter(isNum);
      if (c.bar) stats[c.k] = { max: Math.max.apply(null, vals.concat([0])) };
      if (c.scale && vals.length) stats[c.k] = { min: Math.min.apply(null, vals), max: Math.max.apply(null, vals), mid: percentile(vals, 0.5) };
    });
    var h = '<div class="tablewrap"><table class="grid"><thead><tr>' + cols.map(function (c) { return '<th' + (c.w ? ' style="min-width:' + c.w + 'px"' : '') + '>' + esc(c.h) + '</th>'; }).join('') + '</tr></thead><tbody>';
    function cell(c, r, isTot) {
      if (c.fn) return c.fn(r, isTot);
      var v = r[c.k]; var fm = fmt(v, c.f); var style = '', inner = esc(fm.t);
      if (fm.c) inner = '<span class="' + fm.c + '">' + inner + '</span>';
      var cls = (c.cls || '') + (c.na ? ' na' : '');
      if (!isTot && c.scale && isNum(v)) style = ' style="background:' + scaleColor(v, stats[c.k], c.scale) + '"';
      if (!isTot && c.rag && isNum(v)) cls += ' ' + c.rag(v);
      if (!isTot && c.bar && isNum(v) && v > 0 && stats[c.k].max > 0) inner = '<span class="bar" style="width:' + (v / stats[c.k].max * 100).toFixed(1) + '%"></span><span class="tx">' + inner + '</span>';
      return '<td class="' + cls + '"' + style + '>' + inner + '</td>';
    }
    rows.forEach(function (r) { h += '<tr>' + cols.map(function (c) { return cell(c, r, false); }).join('') + '</tr>'; });
    (totals || []).forEach(function (r) { h += '<tr class="total">' + cols.map(function (c) { return cell(c, r, true); }).join('') + '</tr>'; });
    return h + '</tbody></table></div>';
  }
  var monthCol = { h: 'MONTH', k: 'mon', fn: function (r, t) { return '<td class="l"' + (t ? '' : '') + '>' + (t ? '✅  YTD TOTAL' : esc(r.mon)) + '</td>'; }, w: 70 };
  var BIZ_COLS = [monthCol,
    { h: 'RETAIL\n(CY)', k: 'C', f: 'int', bar: 1 }, { h: 'RETAIL\nGROWTH', k: 'D', f: 'gpct' }, { h: 'INFLOW\n(CY)', k: 'E', f: 'int', bar: 1 }, { h: 'INFLOW\nGROWTH', k: 'F', f: 'gpct' },
    { h: 'MECH INFLOW', k: 'G', f: 'int', bar: 1 }, { h: 'MECH INFLOW\nGROWTH', k: 'H', f: 'gpct' }, { h: 'B&P INFLOW', k: 'I', f: 'int', bar: 1 }, { h: 'B&P INFLOW\nGROWTH', k: 'J', f: 'gpct' },
    { h: 'B&P SHARE', k: 'K', f: 'pct1' }, { h: 'FREE SERVICE\nGROWTH', k: 'L', f: 'gpct' }, { h: 'PAID SERVICE\nGROWTH', k: 'M', f: 'gpct' }, { h: 'LABOUR REV\n₹ Lakh (CY)', k: 'N', f: 'dec2', bar: 1 },
    { h: 'LABOUR\nGROWTH', k: 'O', f: 'gpct' }, { h: 'SPARES REV\n₹ Lakh (CY)', k: 'Pv', f: 'dec2', bar: 1 }, { h: 'SPARES\nGROWTH', k: 'Q', f: 'gpct' },
    { h: 'SPARES / JC\nMECH (₹)', k: 'R', f: 'rs' }, { h: 'LABOUR / JC\nMECH (₹)', k: 'S', f: 'rs' }, { h: 'SPARES / JC\nB&P (₹)', k: 'T', f: 'rs' }, { h: 'LABOUR / JC\nB&P (₹)', k: 'U', f: 'rs' }];
  var CX_COLS = [monthCol,
    { h: 'SDD %', k: 'C', f: 'pct1', scale: 'up' }, { h: 'BEYOND 2 DAYS\nDELIVERY %', k: 'D', f: 'pct1' }, { h: 'RV %', k: 'E', f: 'pct1', scale: 'down' }, { h: 'BAY\nPRODUCTIVITY', k: 'F', f: 'dec2' },
    { h: 'GM\nCOMPLAINT', k: 'G', f: 'int' }, { h: 'CPTV', k: 'H', f: 'dec1', scale: 'down' }, { h: 'CSN %', k: 'I', f: 'pct1', scale: 'up' }, { h: 'TAT %', k: 'J', f: 'pct1', scale: 'up' },
    { h: 'PSF CSI', k: 'K', f: 'dec2', scale: 'up' }, { h: 'TOP BOX %', k: 'L', f: 'pct1', scale: 'up' }, { h: 'VAS / JC (₹)', k: 'M', f: 'rs' }, { h: 'BODYSHOP\nTAT', k: 'N', f: 'dec1' },
    { h: 'SB+\nUSAGE %', k: 'O', f: 'pct1' }, { h: 'EW SOLD', k: 'P', f: 'int' }, { h: 'EW\nPENETRATION', k: 'Q', f: 'pct1' }, { h: 'AMC SOLD', k: 'R', f: 'int' }, { h: 'AMC\nPENETRATION', k: 'S', f: 'pct1' },
    { h: 'RSA %\n(no source)', k: 'T', f: 'pct1', na: 1 }, { h: 'CUSTOMER\nRETENTION', k: 'U', f: 'pct1' }];
  function sparesCols() {
    return [monthCol, { h: 'OFFTAKE\nTGT', k: 'C', f: 'dec2' }, { h: 'OFFTAKE\nACH', k: 'D', f: 'dec2' }, { h: 'RETAIL\nACH', k: 'E', f: 'dec2' }, { h: 'OFFTAKE TO\nRETAIL', k: 'F', f: 'pct1' },
      { h: 'BTST TGT', k: 'G', f: 'dec2' }, { h: 'BTST ACH', k: 'H', f: 'dec2' }, { h: 'MOS', k: 'I', f: 'dec2' }, { h: 'VOR %', k: 'J', f: 'pct1' }, { h: 'OPPORTUNITY\nMISS', k: 'K', f: 'dec2' },
      { h: 'NON MOVING\nSTOCK', k: 'L', f: 'dec2' }, { h: 'SUGGESTED\nORDER', k: 'M', fn: function (r, t) { return '<td>' + F(r.M, t ? 'dec2' : 'pct1') + '</td>'; } }, { h: 'FMS', k: 'Nf', f: 'dec2', na: 1 }, { h: 'ACCESSORIES\n/ JC (₹)', k: 'O', f: 'rs' },
      { h: 'AMC MARGIN\nLOSS ₹ L', k: 'P', f: 'dec2' }, { h: 'EW MARGIN\nLOSS ₹ L', k: 'Q', f: 'dec2' }, { h: 'SPARES INCENTIVE\nLOSS', k: 'R', f: 'dec2', na: 1 }];
  }
  var PERF_COLS = function (prefix) {
    return [{ h: 'MECH INFLOW\n(YTD)', k: prefix + 0, f: 'int', bar: 1 }, { h: 'MECH\nGROWTH', k: prefix + 1, f: 'gpct', scale: 'up' }, { h: 'B&P INFLOW\n(YTD)', k: prefix + 2, f: 'int', bar: 1 }, { h: 'B&P\nGROWTH', k: prefix + 3, f: 'gpct', scale: 'up' },
      { h: 'FREE SERVICE\nGROWTH', k: prefix + 4, f: 'gpct', scale: 'up' }, { h: 'OIL CHANGE\n(PAID) GROWTH', k: prefix + 5, f: 'gpct', scale: 'up' }, { h: 'BEYOND 2 DAYS\nDELIVERY %', k: prefix + 6, f: 'pct1', scale: 'down' },
      { h: 'SDD %', k: prefix + 7, f: 'pct1', scale: 'up' }, { h: 'RV %', k: prefix + 8, f: 'pct1', scale: 'down' }, { h: 'BAY\nPRODUCTIVITY', k: prefix + 9, f: 'dec2', scale: 'up' }, { h: 'CPTV', k: prefix + 10, f: 'dec1', scale: 'down' },
      { h: 'PSF CSI', k: prefix + 11, f: 'dec2', scale: 'up' }, { h: 'TOP BOX %', k: prefix + 12, f: 'pct1', scale: 'up' }, { h: 'SPARES / JC\nMECH (₹)', k: prefix + 13, f: 'rs' }, { h: 'LABOUR / JC\nMECH (₹)', k: prefix + 14, f: 'rs' },
      { h: 'SPARES / JC\nB&P (₹)', k: prefix + 15, f: 'rs' }, { h: 'LABOUR / JC\nB&P (₹)', k: prefix + 16, f: 'rs' }];
  };
  function manpowerTable(mp) {
    var cols = [{ h: 'MANPOWER', k: 'lab', fn: function (r) { return '<td class="l"><b>' + esc(r.lab) + '</b></td>'; } }].concat(mp.roles.map(function (role, i) {
      return { h: role, k: 'v' + i, fn: function (r) { var v = r['v' + i]; if (r.pct) { var c = !isNum(v) ? '' : v < 0.8 ? 'bad' : v < 1 ? 'mid' : 'good'; return '<td class="' + c + '">' + F(v, 'pct1') + '</td>'; } return '<td>' + F(v, 'int') + '</td>'; } };
    }));
    function row(lab, arr, pct) { var r = { lab: lab, pct: pct }; arr.forEach(function (v, i) { r['v' + i] = v; }); return r; }
    return table(cols, [row('REQUIRED', mp.req), row('AVAILABLE', mp.avail), row('Avl %', mp.availP, 1), row('TRAINED', mp.trained), row('Trnd %', mp.trainedP, 1), row('CERTIFIED', mp.cert), row('Cert %', mp.certP, 1)]);
  }

  // ---------------------------------------------------------------- charts
  var BLUE = '#118DFF', ORANGE = '#E66C37', NAVY = '#12239E', TEAL = '#01B8AA';
  function chartBox(id, title) { return '<div class="chartbox"><h4>' + esc(title) + '</h4><div class="cv"><canvas id="' + id + '"></canvas></div></div>'; }
  function nn(v) { return isNum(v) ? v : null; }
  function queueChart(spec) { (S.pendingCharts = S.pendingCharts || []).push(spec); }
  function drawChart(sp) {
    var el = document.getElementById(sp.id); if (!el || !window.Chart) return;
    var ds = sp.series.map(function (s) {
      var line = s.type === 'line';
      return { type: s.type, label: s.label, data: s.data.map(nn), yAxisID: s.axis || 'y', backgroundColor: line ? s.color : s.color, borderColor: s.color, borderWidth: line ? 2 : 0, pointRadius: line ? 3 : 0, spanGaps: false, order: line ? 0 : 1, tension: 0 };
    });
    var pctAxis = function (fmtKind) { return function (v) { return fmtKind === 'pct' ? Math.round(v * 100) + '%' : (Math.abs(v) >= 1000 ? nf(v, 0) : (Math.round(v * 100) / 100)); }; };
    var scales = { x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 50, autoSkip: false } }, y: { position: 'left', ticks: { font: { size: 10 }, callback: pctAxis(sp.yFmt) }, grid: { color: '#EEF0F3' } } };
    if (sp.series.some(function (s) { return s.axis === 'y2'; })) scales.y2 = { position: 'right', grid: { display: false }, ticks: { font: { size: 10 }, callback: pctAxis(sp.y2Fmt) } };
    S.charts.push(new Chart(el, { data: { labels: sp.labels, datasets: ds }, options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { callbacks: { label: function (c) { var f = c.dataset.yAxisID === 'y2' ? sp.y2Fmt : sp.yFmt; var v = c.raw; return c.dataset.label + ': ' + (v === null ? '' : f === 'pct' ? nf(v * 100, 1) + '%' : nf(v, Math.abs(v) < 100 ? 2 : 0)); } } } }, scales: scales } }));
  }
  function combo(id, title, labels, barLabel, bars, lineLabel, line, yFmt, y2Fmt) {
    queueChart({ id: id, labels: labels, yFmt: yFmt || 'num', y2Fmt: y2Fmt || 'pct', series: [{ type: 'bar', label: barLabel, data: bars, color: BLUE }, { type: 'line', label: lineLabel, data: line, color: ORANGE, axis: 'y2' }] });
    return chartBox(id, title);
  }
  function lines(id, title, labels, list, yFmt) {
    var colors = [BLUE, ORANGE, NAVY, TEAL];
    queueChart({ id: id, labels: labels, yFmt: yFmt || 'pct', series: list.map(function (l, i) { return { type: 'line', label: l[0], data: l[1], color: colors[i] }; }) });
    return chartBox(id, title);
  }
  function monthlyCharts(prefix, R, regional) {
    var mlab = MONTHS.map(function (m) { return m.substr(0, 3); });
    var P = R.ctx.P; var upto = regional ? 12 : Math.max(1, P);
    var labs = mlab.slice(0, upto);
    var b = function (k) { return R.biz.rows.slice(0, upto).map(function (r) { return r[k]; }); };
    var c = function (k) { return R.cx.rows.slice(0, upto).map(function (r) { return r[k]; }); };
    var cx = '<div class="charts">' +
      lines(prefix + 'c1', 'SDD % & RV %', labs, [['SDD %', c('C')], ['RV %', c('E')]]) +
      combo(prefix + 'c2', 'GM Complaints & CPTV', labs, 'GM Complaints', c('G'), 'CPTV', c('H'), 'num', 'num') +
      lines(prefix + 'c3', 'CSN % & TAT %', labs, [['CSN %', c('I')], ['TAT %', c('J')]]) +
      combo(prefix + 'c4', 'PSF CSI & Top Box %', labs, 'PSF CSI', c('K'), 'Top Box %', c('L'), 'num', 'pct') +
      lines(prefix + 'c5', 'EW & AMC Penetration', labs, [['EW Penetration', c('Q')], ['AMC Penetration', c('S')]]) +
      combo(prefix + 'c6', 'VAS / JC (₹) & SB+ Usage %', labs, 'VAS / JC (₹)', c('M'), 'SB+ Usage %', c('O'), 'num', 'pct') +
      combo(prefix + 'c7', 'Bay Productivity & Beyond-2-Days %', labs, 'Bay Productivity', c('F'), 'Beyond 2 Days %', c('D'), 'num', 'pct') +
      lines(prefix + 'c8', 'Customer Retention %', labs, [['Customer Retention', c('U')]]) + '</div>';
    var biz;
    if (regional) {
      biz = '<div class="charts">' +
        combo(prefix + 'b1', 'Overall Inflow & Growth', labs, 'Inflow', b('E'), 'Growth', b('F')) +
        combo(prefix + 'b2', 'Mechanical Inflow & Growth', labs, 'Mech Inflow', b('G'), 'Growth', b('H')) +
        combo(prefix + 'b3', 'B&P Inflow & Growth', labs, 'B&P Inflow', b('I'), 'Growth', b('J')) +
        lines(prefix + 'b4', 'Bodyshop Share', labs, [['B&P Share', b('K')]]) +
        lines(prefix + 'b5', 'Free & Paid Service Growth', labs, [['Free Service', b('L')], ['Paid Service', b('M')]]) +
        combo(prefix + 'b6', 'Labour Revenue (₹ L) & Growth', labs, 'Labour ₹ L', b('N'), 'Growth', b('O')) +
        combo(prefix + 'b7', 'Spares Revenue (₹ L) & Growth', labs, 'Spares ₹ L', b('Pv'), 'Growth', b('Q')) +
        combo(prefix + 'b8', 'Retail & Growth', labs, 'Retail', b('C'), 'Growth', b('D')) + '</div>';
    } else {
      var rl = R.roll; var L = rl.map(function (r) { return r.label; }); var g = function (k) { return rl.map(function (r) { return r[k]; }); };
      biz = '<div class="charts">' +
        combo(prefix + 'b1', 'Mech Inflow & Growth (Last 12 Months)', L, 'Mech Inflow', g('mech'), 'Growth', g('mechG')) +
        combo(prefix + 'b2', 'B&P Inflow & Growth (Last 12 Months)', L, 'B&P Inflow', g('bp'), 'Growth', g('bpG')) +
        combo(prefix + 'b3', 'Overall Inflow & Growth (Last 12 Months)', L, 'Overall Inflow', g('ov'), 'Growth', g('ovG')) +
        lines(prefix + 'b4', 'Bodyshop Share (Last 12 Months)', L, [['B&P Share', g('share')]]) +
        combo(prefix + 'b5', 'Complaints & CPTV (Last 12 Months)', L, 'Complaints', g('cmp'), 'CPTV', g('cptv'), 'num', 'num') +
        combo(prefix + 'b6', 'Labour Revenue ₹ L & Growth (Last 12 Months)', L, 'Labour ₹ L', g('lab'), 'Growth', g('labG')) +
        combo(prefix + 'b7', 'Spares Revenue ₹ L & Growth (Last 12 Months)', L, 'Spares ₹ L', g('sp'), 'Growth', g('spG')) +
        combo(prefix + 'b8', 'Retail & Growth (MoM)', labs, 'Retail', b('C'), 'Growth', b('D')) + '</div>';
    }
    return { biz: biz, cx: cx };
  }

  // ---------------------------------------------------------------- REGIONAL
  function viewRegional() {
    var D = S.D, f = S.f.regional;
    var R = E.computeRegional(D, f); var k = R.kpi; var ctx = R.ctx;
    var regions = role() === 'admin' ? D.regions : [S.user.scope];
    var h = '<div class="sheet"><div class="band">🚗   DEALER PERFORMANCE DASHBOARD   |   REGIONAL VIEW</div>' +
      '<div class="band2">Region: ' + esc(f.region) + '    ●    Segment: ' + esc(f.seg) + '    ●    FY ' + esc(f.fy) + ' vs ' + esc(ctx.Q) + '    ●    YTD: April – ' + esc(f.mon) + '</div>' +
      '<div class="filters"><div class="ftitle">FILTERS ▸</div>' +
      fbox('▼ Region', sel('regional.region', f.region, regions)) + fbox('▼ Segment', sel('regional.seg', f.seg, D.segments)) + fbox('Dealers in view', ro(k.dealers, true)) +
      fbox('▼ Fiscal year', sel('regional.fy', f.fy, D.fyList)) + fbox('▼ Month', sel('regional.mon', f.mon, MONTHS)) + fbox('Month #', ro(ctx.P)) + fbox('Prior FY (auto)', ro(ctx.Q)) +
      fbox('Region criteria', ro(f.region === 'ALL REGIONS' ? 'All regions' : f.region)) + '</div>' +
      '<div class="note">ⓘ  Segment filter applies to DATA, RETAIL &amp; EW, &gt;2 days, Complaint and Manpower.  SAR, Spares, Audits, VAS and Customer Retention are dealer-level (segment-neutral).</div>';
    h += '<div class="cards">' +
      card('#118DFF', 'Retail (YTD)', F(k.retail, 'int'), lyText(k.retailLY, 'int'), F(k.retailG, 'gpct'), 'vs LY same period') +
      card('#1B2A41', 'Dealers in view', F(k.dealers, 'int'), 'PV ' + k.pvDealers + '   •   EV ' + k.evDealers, '', 'unique dealer codes') +
      card('#7F8C8D', 'TASC outlets', F(k.tasc, 'int'), 'Dealer workshops  ' + k.dealerWs, '', 'Ketan Ji Network') +
      card('#01B8AA', 'Active divisions', F(k.activeDiv, 'int'), 'PV ' + k.activePV + '   •   EV ' + k.activeEV, '', 'with inflow this FY') +
      card('#D64550', 'SAR  &lt; 60 %', F(k.sarLow, 'int'), 'dealers', '', 'needs attention') +
      card('#E8A33D', 'SAR  60 – 80 %', F(k.sarMid, 'int'), 'dealers', '', 'watch list') +
      card('#1AAB40', 'SAR  &gt; 80 %', F(k.sarHigh, 'int'), 'dealers', '', 'healthy') +
      card('#5C6B8F', 'Safety score (avg)', F(k.safetyAvg, 'pct1'), '', '', 'audit avg of dealers') +
      card('#5C6B8F', 'Adarsh score (avg)', F(k.adarshAvg, 'pct1'), '', '', 'audit avg of dealers') +
      card('#5C6B8F', 'Housekeeping (avg)', F(k.hkAvg, 'pct1'), '', '', 'Adarsh hygiene score') + '</div>';
    h += kpiRow2(k, ['#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF', '#118DFF']);
    var ch = monthlyCharts('rg', R, true);
    h += sect('▶   BUSINESS PARAMETERS   ─   MONTH-ON-MONTH PERFORMANCE   ─   Current FY vs Prior FY   ─   All 12 Months') + table(BIZ_COLS, R.biz.rows, [R.biz.total]) + ch.biz;
    h += sect('▶   CX PARAMETERS   ─   MONTH-ON-MONTH', '▶   SERVICE MARKETING PARAMETERS   ─   MONTH-ON-MONTH') + table(CX_COLS, R.cx.rows, [R.cx.total]) + ch.cx;
    h += sect('▶   SPARES PARAMETERS   ─   MONTH-ON-MONTH   ─   (dealer-level source, segment-neutral)') + table(sparesCols(), R.spares.rows, [R.spares.total]) +
      '<div class="footnote">Notes: Offtake/Retail/BTST/Missed/NMS/Suggested in SPARES-sheet units. MOS &amp; VOR% = average of mapped dealers. YTD: MOS &amp; NMS = selected month; VOR, Opportunity miss, Suggested order = average of months &gt;0 (as in original). AMC/EW margin loss use the assumptions on the CALC sheet. FMS, Spares-incentive loss and RSA % have no source data in the workbook (shaded).</div>';
    var ord = R.rg.ordered;
    var labCol = { h: 'DEALER  [UNIQUE CODE]', k: 'label', w: 240, fn: function (r, t) { return '<td class="l">' + (t ? '<b>' + esc(r.label) + '</b>' : esc(r.label)) + '</td>'; } };
    var numCol = { h: '#', k: 'n', fn: function (r, t) { return '<td class="c">' + (t ? 'TOTAL' : r.n) + '</td>'; } };
    var sRows = ord.map(function (o, i) { var r = { n: i + 1, label: o.label }; o.S.forEach(function (v, j) { r['s' + j] = v; }); return r; });
    var tot = { label: 'REGION  ─  ' + f.region + '  (' + f.seg + ')' }; 'EFGHIJKLMNOPQRSTU'.split('').forEach(function (c, j) { tot['s' + j] = R.rgTotal[c]; });
    h += sect('▶   DEALER-WISE YTD PERFORMANCE SUMMARY   ─   April to Selected Month   ─   CY vs LY   ─   sorted by YTD Overall Inflow  (Unique Dealer Code, PV/EV as per Segment filter)') + table([numCol, labCol].concat(PERF_COLS('s')), sRows, [tot]);
    h += sect('▶   MANPOWER   ─   Required (norms on CALC sheet)  vs  Available  vs  Trained  vs  Certified   ─   Region total, filtered by Segment (division 3… = PV, 5… = EV)') + manpowerTable(R.manpower) +
      '<div class="footnote">Required: SM/CRM/SCM/SPM/WS = workshops with bays (PV mech bays, or EV bays when Segment = EV); BSM = workshops with body-shop bays; SA/Tech norms carry the uplift factors on CALC. Trained/Certified: L1 Training/Certification status; B&amp;P roles use the B&amp;P L1 column (e.g. "BSM L-1 Certified"). Manpower list is dealer-level (latest snapshot, not month-wise).</div>';
    var rkRows = ord.map(function (o, i) { var r = { n: i + 1, label: o.label }; o.R.forEach(function (v, j) { r['r' + j] = v; }); return r; });
    var rkTot = { label: 'REGION  ─  ' + f.mon }; R.rankTotal.forEach(function (v, j) { rkTot['r' + j] = v; });
    var rankNum = { h: '#', k: 'n', fn: function (r, t) { return '<td class="c">' + (t ? 'TOTAL' : '<span class="rank' + (r.n <= 3 ? ' top' : '') + '">' + r.n + '</span>') + '</td>'; } };
    var RK_COLS = [{ h: 'RETAIL\nCY (month)', k: 'r0', f: 'int', bar: 1 }, { h: 'RETAIL\nLY (month)', k: 'r1', f: 'int' }, { h: 'RETAIL\nGROWTH', k: 'r2', f: 'gpct', scale: 'up' }, { h: 'INFLOW\nCY (month)', k: 'r3', f: 'int', bar: 1 },
      { h: 'LABOUR REV\n₹ L (month)', k: 'r4', f: 'dec2' }, { h: 'SPARES REV\n₹ L (month)', k: 'r5', f: 'dec2' }, { h: 'EW SOLD\n(month)', k: 'r6', f: 'int' }, { h: 'AMC SOLD\n(month)', k: 'r7', f: 'int' },
      { h: 'GM\nCOMPLAINTS', k: 'r8', f: 'int', scale: 'down' }, { h: 'SDD %\n(month)', k: 'r9', f: 'pct1', scale: 'up' }, { h: 'WITHIN 2-DAY\nDELIVERY %', k: 'r10', f: 'pct1', scale: 'up' }, { h: 'CSN %\n(month)', k: 'r11', f: 'pct1', scale: 'up' },
      { h: 'YTD\nRETAIL CY', k: 'r12', f: 'int', bar: 1 }, { h: 'YTD\nINFLOW CY', k: 'r13', f: 'int', bar: 1 }, { h: 'YTD LABOUR\n₹ L', k: 'r14', f: 'dec2' }, { h: 'YTD\nRETAIL LY', k: 'r15', f: 'int' }, { h: 'YTD RETAIL\nGROWTH', k: 'r16', f: 'gpct', scale: 'up' }];
    h += sect('▶   DEALER RANKING   ─   Selected Month & YTD   ─   ranked by YTD Overall Inflow   (Unique Dealer Code, PV/EV as per Segment filter)') + table([rankNum, labCol].concat(RK_COLS), rkRows, [rkTot]);
    var hRows = ord.map(function (o, i) { var r = { n: i + 1, label: o.label }; o.H.forEach(function (v, j) { r['h' + j] = v; }); r.h12 = o.S[7]; r.h13 = o.S[8]; r.h14 = o.S[10]; r.h15 = o.S[11]; r.h16 = o.S[12]; return r; });
    var sarRag = function (v) { return v > 0.8 ? 'good' : v >= 0.6 ? 'mid' : 'bad'; };
    var H_COLS = [{ h: 'SAR %', k: 'h0', f: 'pct1', rag: sarRag }, { h: 'SBE %', k: 'h1', f: 'pct1', scale: 'up' }, { h: 'ROI / ROS %', k: 'h2', f: 'pct1', scale: 'up' }, { h: 'ADARSH', k: 'h3', f: 'pct1', scale: 'up' },
      { h: 'SAFETY', k: 'h4', f: 'pct1', scale: 'up' }, { h: 'INFRA', k: 'h5', f: 'pct1', scale: 'up' }, { h: 'PROCESS', k: 'h6', f: 'pct1', scale: 'up' }, { h: 'HOUSE-\nKEEPING', k: 'h7', f: 'pct1', scale: 'up' },
      { h: 'CUSTOMER\nRETENTION', k: 'h8', f: 'pct1', scale: 'up' }, { h: 'OVERALL\nINFLOW GR.', k: 'h9', f: 'gpct', scale: 'up' }, { h: 'LABOUR\nGROWTH', k: 'h10', f: 'gpct', scale: 'up' }, { h: 'SPARES\nGROWTH', k: 'h11', f: 'gpct', scale: 'up' },
      { h: 'SDD %', k: 'h12', f: 'pct1', scale: 'up' }, { h: 'RV %', k: 'h13', f: 'pct1', scale: 'down' }, { h: 'CPTV', k: 'h14', f: 'dec1', scale: 'down' }, { h: 'PSF CSI', k: 'h15', f: 'dec2', scale: 'up' }, { h: 'TOP BOX %', k: 'h16', f: 'pct1', scale: 'up' }];
    h += sect('▶   DEALER HEALTH SCORECARD   ─   SAR / Audits / Retention / Growth / CX   ─   RAG vs peers (green = best in region)') + table([numCol, labCol].concat(H_COLS), hRows, []) +
      '<div class="footnote">SAR: red &lt; 60 %, amber 60–80 %, green &gt; 80 %. Audit scores = dealer average across its workshops (Adarsh / Safety sheets). Retention = retained ÷ retail, April to selected month (source has no FY column). SAR, audits &amp; retention are segment-neutral.</div>';
    return h + '</div>';
  }
  function kpiRow2(k, colors) {
    return '<div class="cards">' +
      card(colors[0], 'Overall inflow', F(k.ov, 'int'), lyText(k.ovLY, 'int'), F(k.ovG, 'gpct'), 'YTD vs LY') +
      card(colors[1], 'Mech inflow', F(k.mech, 'int'), lyText(k.mechLY, 'int'), F(k.mechG, 'gpct'), 'YTD vs LY') +
      card(colors[2], 'B&amp;P inflow', F(k.bp, 'int'), lyText(k.bpLY, 'int'), F(k.bpG, 'gpct'), 'YTD vs LY') +
      card(colors[3], 'Labour rev ₹ L', F(k.lab, 'dec2'), lyText(k.labLY, 'dec2'), F(k.labG, 'gpct'), 'YTD vs LY') +
      card(colors[4], 'Spares rev ₹ L', F(k.sp, 'dec2'), lyText(k.spLY, 'dec2'), F(k.spG, 'gpct'), 'YTD vs LY') +
      card(colors[5], 'SDD %', F(k.sdd, 'pct1'), lyText(k.sddLY, 'pct'), F(k.sddD, 'gpp'), 'same-day delivery') +
      card(colors[6], 'RV %', F(k.rv, 'pct1'), lyText(k.rvLY, 'pct'), F(k.rvD, 'gppInv'), 'revisit – lower is better') +
      card(colors[7], 'CPTV', F(k.cptv, 'dec1'), lyText(k.cptvLY, 'dec1'), F(k.cptvD, 'gdec1Inv'), 'complaints / 1000 – lower better') +
      card(colors[8], 'PSF CSI', F(k.psf, 'dec2'), lyText(k.psfLY, 'dec2'), F(k.psfD, 'gdec2'), 'post-service feedback') +
      card(colors[9], 'Top box %', F(k.tb, 'pct1'), lyText(k.tbLY, 'pct'), F(k.tbD, 'gpp'), 'YTD vs LY') + '</div>';
  }

  // ---------------------------------------------------------------- DEALER
  function dealerOptions() {
    var D = S.D, f = S.f.dealer; if (!D) return [];
    if (role() === 'group') return D.master.filter(function (m) { return f.seg === 'PV+EV' ? (m.pv === 'Y' || m.ev === 'Y') : f.seg === 'PV' ? m.pv === 'Y' : m.ev === 'Y'; }).concat([]).sort(function (a, b) { return a.label.localeCompare(b.label); });
    return E.dealerList(D, f.region || 'ALL REGIONS', f.seg);
  }
  function viewDealer() {
    var D = S.D, f = S.f.dealer; var r = role();
    var opts = dealerOptions();
    if (r === 'group' && !opts.length) opts = D.master.slice();
    if (!opts.some(function (m) { return m.code === f.code; })) f.code = opts.length ? opts[0].code : '';
    var m = E.masterBy(D, f.code);
    var sel2 = Object.assign({}, f); if (r === 'group' || !sel2.region) sel2.region = m ? m.region : 'ALL REGIONS';
    var R = E.computeDealer(D, sel2, r === 'group' ? D.bench : null); var k = R.kpi, ctx = R.ctx;
    var regions = r === 'admin' ? D.regions : r === 'region' ? [S.user.scope] : null;
    var h = '<div class="sheet"><div class="band">🚗   DEALER PERFORMANCE DASHBOARD   |   DEALER VIEW  (PV + EV by Unique Dealer Code)</div>' +
      '<div class="band2">Dealer: ' + esc(m ? m.label : '–') + '    ●    Segment: ' + esc(f.seg) + '    ●    FY ' + esc(f.fy) + ' vs ' + esc(ctx.Q) + '    ●    YTD: April – ' + esc(f.mon) + '</div>' +
      '<div class="filters"><div class="ftitle">FILTERS ▸</div>' +
      (regions ? fbox('▼ Region', sel('dealer.region', f.region, regions)) : fbox('Region', ro(m ? m.region : ''))) + fbox('▼ Segment', sel('dealer.seg', f.seg, D.segments)) +
      fbox('▼ Dealer   —   Name  [Unique Code]', sel('dealer.code', f.code, opts.map(function (x) { return { v: x.code, l: x.label }; })), 'wide') +
      fbox('▼ Fiscal year', sel('dealer.fy', f.fy, D.fyList)) + fbox('▼ Month', sel('dealer.mon', f.mon, MONTHS)) + fbox('Month #', ro(ctx.P)) + fbox('Prior FY (auto)', ro(ctx.Q)) + fbox('Unique code', ro(m ? m.code : '')) + '</div>';
    var warn = '';
    if (m && ((f.seg === 'EV' && m.ev !== 'Y') || (f.seg === 'PV' && m.pv !== 'Y'))) warn = '<div class="warn">⚠  This dealer has no ' + esc(f.seg) + ' data — switch Segment to PV+EV.</div>';
    h += warn + '<div class="note">ⓘ  Code ' + esc(m ? m.code : '') + '   •   PV data: ' + esc(m ? m.pv : '') + '   •   EV data: ' + esc(m ? m.ev : '') + '   •   ' + esc(m ? m.city : '') + ',    •   Segment-neutral: SAR, Spares, Audits, VAS, Retention.</div>';
    h += '<div class="cards">' +
      card('#118DFF', 'Retail (YTD)', F(k.retail, 'int'), lyText(k.retailLY, 'int'), F(k.retailG, 'gpct'), 'vs LY same period') +
      card('#1B2A41', 'SAR %', F(k.sar, 'pct1'), '', '', 'service absorption') +
      card('#1B2A41', 'SBE %', F(k.sbe, 'pct1'), '', '', 'service break-even') +
      card('#1B2A41', 'ROI / ROS %', F(k.roi, 'pct1'), '', '', 'SAR sheet') +
      card('#5C6B8F', 'Adarsh score', F(k.adarsh, 'pct1'), '', '', 'actual / expected') +
      card('#5C6B8F', 'Safety score', F(k.safety, 'pct1'), '', '', 'actual / max') +
      card('#5C6B8F', 'Infrastructure', F(k.infra, 'pct1'), '', '', 'Adarsh audit') +
      card('#5C6B8F', 'Process', F(k.process, 'pct1'), '', '', 'Adarsh audit') +
      card('#5C6B8F', 'Housekeeping', F(k.hk, 'pct1'), '', '', 'Adarsh hygiene') +
      card('#01B8AA', 'Customer retention', F(k.retention, 'pct1'), '', '', 'YTD retained / retail') + '</div>';
    h += kpiRow2(k, ['#118DFF', '#118DFF', '#118DFF', '#01B8AA', '#01B8AA', '#E66C37', '#E66C37', '#E66C37', '#E66C37', '#E66C37']);
    var ch = monthlyCharts('dw', R, false);
    h += sect('▶   BUSINESS PARAMETERS   ─   MONTH-ON-MONTH PERFORMANCE   ─   Current FY vs Prior FY   ─   All 12 Months') + table(BIZ_COLS, R.biz.rows, [R.biz.total]) + ch.biz;
    h += sect('▶   CX PARAMETERS   ─   MONTH-ON-MONTH', '▶   SERVICE MARKETING PARAMETERS   ─   MONTH-ON-MONTH') + table(CX_COLS, R.cx.rows, [R.cx.total]) + ch.cx;
    h += sect('▶   SPARES PARAMETERS   ─   MONTH-ON-MONTH   ─   (dealer-level source, segment-neutral)') + table(sparesCols(), R.spares.rows, [R.spares.total]) +
      '<div class="footnote">Notes: Offtake/Retail/BTST/Missed/NMS/Suggested in SPARES-sheet units. MOS &amp; VOR% = average of mapped dealers. YTD: MOS &amp; NMS = selected month; VOR, Opportunity miss, Suggested order = average of months &gt;0 (as in original). AMC/EW margin loss use the assumptions on the CALC sheet. FMS, Spares-incentive loss and RSA % have no source data in the workbook (shaded).</div>';
    var dRows = R.divisions.map(function (d, i) { var o = { n: i + 1, seg: d.seg, div: d.div }; 'EFGHIJKLMNOPQRSTU'.split('').forEach(function (c, j) { o['d' + j] = d[c]; }); return o; });
    var dTot = { div: 'DEALER TOTAL  ─  ' + f.seg }; 'EFGHIJKLMNOPQRSTU'.split('').forEach(function (c, j) { dTot['d' + j] = R.divTotal[c]; });
    var dCols = [{ h: '#', k: 'n', fn: function (r, t) { return '<td class="c">' + (t ? 'TOTAL' : '<span class="seg ' + r.seg + '">' + r.seg + '</span>') + '</td>'; } },
      { h: 'DIVISION', k: 'div', w: 230, fn: function (r, t) { return '<td class="l">' + (t ? '<b>' + esc(r.div) + '</b>' : esc(r.div)) + '</td>'; } }].concat(PERF_COLS('d').map(function (c) { var x = Object.assign({}, c); delete x.scale; delete x.bar; return x; }));
    h += sect('▶   DIVISION-WISE YTD PERFORMANCE SUMMARY   ─   all PV & EV divisions under the selected Unique Dealer Code (as per Segment filter)') + table(dCols, dRows, [dTot]);
    h += sect('▶   MANPOWER   ─   Required (norms on CALC sheet)  vs  Available  vs  Trained  vs  Certified   ─   Dealer total, filtered by Segment (division 3… = PV, 5… = EV)') + manpowerTable(R.manpower) +
      '<div class="footnote">Required: SM/CRM/SCM/SPM/WS = workshops with bays (PV mech bays, or EV bays when Segment = EV); BSM = workshops with body-shop bays; SA/Tech norms carry the uplift factors on CALC. Trained/Certified: L1 Training/Certification status; B&amp;P roles use the B&amp;P L1 column (e.g. "BSM L-1 Certified"). Manpower list is dealer-level (latest snapshot, not month-wise).</div>';
    var bCols = [{ h: 'KPI', k: 'name', fn: function (r) { return '<td class="l"><b>' + esc(r.name) + '</b></td>'; } },
      { h: 'DEALER', k: 'F', fn: function (r) { return '<td><b>' + F(r.F, r.fmt) + '</b></td>'; } }, { h: 'REGION', k: 'H', fn: function (r) { return '<td>' + F(r.H, r.fmt) + '</td>'; } },
      { h: 'GAP vs REGION', k: 'J', fn: function (r) { var t = r.mult === 100 ? (r.lower ? 'gppInv' : 'gpp') : (r.lower ? 'gdec1Inv' : 'gdec2'); return '<td>' + F(r.J, t) + '</td>'; } },
      { h: 'RANK', k: 'rank', fn: function (r) { return '<td class="c">' + esc(r.rank) + '</td>'; } },
      { h: 'STATUS', k: 'status', fn: function (r) { return '<td class="c">' + (r.status === 'better' ? '<span class="pill good">●  Better than region</span>' : r.status === 'below' ? '<span class="pill bad">●  Below region</span>' : '') + '</td>'; } }];
    h += sect('▶   DEALER vs REGION BENCHMARK   ─   YTD   ─   rank among all dealers of the same Region & Segment') + table(bCols, R.bench, []);
    return h + '</div>';
  }

  // ---------------------------------------------------------------- GEO
  function viewGeo() {
    var D = S.D, f = S.f.regional, g = S.f.geo;
    var R = E.computeRegional(D, f); var G = E.computeGeo(D, f, g.kpi, R);
    var pct = G.kpi.type === 'g' || [5, 6, 9, 11].indexOf(G.kpiIndex) >= 0;
    var vf = pct ? (G.kpi.type === 'g' ? 'gpct' : 'pct1') : 'plain2';
    var rule = (G.kpi.type === 'g' ? 'Green ≥ region  •  Amber within ' + Math.round(G.band * 100) + ' pp below  •  Red worse' : 'Green ≥ region  •  Amber within ' + Math.round(G.band * 100) + '% of region  •  Red worse') + (G.kpi.dir < 0 ? '   (lower is better)' : '');
    var regions = role() === 'admin' ? D.regions : [S.user.scope];
    var h = '<div class="sheet"><div class="band">🗺   REGIONAL PERFORMANCE MAP   |   Workshop-level RAG vs Region  ─  Bihar &amp; Jharkhand</div>' +
      '<div class="band2">Follows Regional filters  ●  Region: ' + esc(f.region) + '   ●   Segment: ' + esc(f.seg) + '   ●   FY ' + esc(f.fy) + ' vs ' + esc(R.ctx.Q) + '   ●   YTD April – ' + esc(f.mon) + '</div>' +
      '<div class="filters">' + fbox('▼ Select KPI for the map', sel('geo.kpi', g.kpi, D.mapKpis.map(function (x) { return x.name; })), 'wide') +
      fbox('▼ Region', sel('regional.region', f.region, regions)) + fbox('▼ Segment', sel('regional.seg', f.seg, D.segments)) + fbox('▼ Fiscal year', sel('regional.fy', f.fy, D.fyList)) + fbox('▼ Month', sel('regional.mon', f.mon, MONTHS)) +
      fbox('Region value', ro(fmt(G.regionValue, pct ? 'pct1' : 'plain2').t, true)) + fbox('RAG rule', ro(rule)) + '</div>';
    h += '<div class="geo"><div>' + mapSvg(G) + '<div class="footnote">How to read: each dot is a workshop (Ketan Ji Network lat/long) coloured by its dealer\'s YTD value of the selected KPI versus the region value. State outlines are coloured the same way using the state total. Values for growth KPIs are in %; bay productivity / PSF / CPTV are ratios.</div></div><div>';
    var stCols = [{ h: 'STATE', k: 'state', fn: function (r, t) { return '<td class="l"><b>' + esc(t ? 'REGION' : r.state) + '</b></td>'; } }, { h: 'DEALERS', k: 'dealers', f: 'int' }, { h: 'WORK-\nSHOPS', k: 'workshops', f: 'int' },
      { h: 'OVERALL\nINFLOW', k: 'ov', f: 'int' }, { h: 'INFLOW\nGROWTH', k: 'ovG', f: 'gpct' }, { h: 'LABOUR\n₹ L', k: 'lab', f: 'dec2' }, { h: 'SPARES\n₹ L', k: 'sp', f: 'dec2' }, { h: 'SDD %', k: 'sdd', f: 'pct1' },
      { h: 'CPTV', k: 'cptv', f: 'dec1' }, { h: 'PSF CSI', k: 'psf', f: 'dec2' }, { h: 'SELECTED\nKPI', k: 'value', fn: function (r) { return '<td>' + F(r.value, pct ? 'pct1' : 'plain2') + '</td>'; } },
      { h: 'STATUS', k: 'status', fn: function (r, t) { if (t) return '<td></td>'; return '<td class="c ' + (r.status !== 'N' ? 'st-' + r.status : '') + '">' + ({ G: '● GREEN', A: '● AMBER', R: '● RED', N: '–' }[r.status]) + '</td>'; } }];
    h += '<div class="minihead">▶   STATE SUMMARY   ─   YTD</div>' + table(stCols, G.states, [G.regionRow]).replace('class="tablewrap"', 'class="tablewrap" style="margin:0"');
    h += '<div class="minihead">▶   WORKSHOP RAG COUNT (selected KPI)</div><div class="ragcounts"><div class="g">GREEN<span>' + G.counts.G + '</span></div><div class="a">AMBER<span>' + G.counts.A + '</span></div><div class="r">RED<span>' + G.counts.R + '</span></div><div class="n">NO DATA<span>' + G.counts.N + '</span></div></div>';
    var li = function (arr) { return '<ol>' + arr.map(function (x, i) { return '<li><span>' + (i + 1) + '.  ' + esc(x.label) + '</span><b>' + F(x.value, pct ? 'pct1' : 'plain2') + '</b></li>'; }).join('') + '</ol>'; };
    h += '<div class="topbot"><div><div class="minihead">🏆   TOP 5 DEALERS  (selected KPI)</div>' + li(G.top) + '</div><div><div class="minihead">⚠   BOTTOM 5 DEALERS  (selected KPI)</div>' + li(G.bottom) + '</div></div>';
    h += '</div></div>';
    var wsCols = [{ h: '#', k: 'n', fn: function (r) { return '<td class="c">' + r.n + '</td>'; } }, { h: 'WORKSHOP', k: 'name', cls: 'l', fn: function (r) { return '<td class="l">' + esc(r.name) + '</td>'; } }, { h: 'CITY', k: 'city', fn: function (r) { return '<td class="l">' + esc(r.city) + '</td>'; } },
      { h: 'STATE', k: 'state', fn: function (r) { return '<td class="l">' + esc(r.state) + '</td>'; } }, { h: 'CODE', k: 'code', fn: function (r) { return '<td class="c">' + esc(r.code) + '</td>'; } }, { h: 'TYPE', k: 'type', fn: function (r) { return '<td class="c">' + esc(r.type) + '</td>'; } },
      { h: 'LAT', k: 'lat', fn: function (r) { return '<td>' + (isNum(r.lat) ? r.lat.toFixed(4) : '') + '</td>'; } }, { h: 'LONG', k: 'lon', fn: function (r) { return '<td>' + (isNum(r.lon) ? r.lon.toFixed(4) : '') + '</td>'; } },
      { h: 'DEALER\nVALUE', k: 'value', fn: function (r) { return '<td>' + F(r.value, pct ? 'pct1' : 'plain2') + '</td>'; } },
      { h: 'STATUS', k: 'status', fn: function (r) { return '<td class="c ' + (r.status !== 'N' ? 'rs-' + r.status : '') + '">' + ({ G: '● Green', A: '● Amber', R: '● Red', N: 'No data' }[r.status]) + '</td>'; } }];
    h += sect('▶   WORKSHOP LIST   ─   Region in view   ─   dealer value of selected KPI & RAG status') + table(wsCols, G.shops.map(function (s, i) { return Object.assign({ n: i + 1 }, s); }), []);
    return h + '</div>';
  }
  function mapSvg(G) {
    var x0 = 83.0, x1 = 88.6, y0 = 21.8, y1 = 27.7; var W = 560, Hh = Math.round(W * (y1 - y0) / (x1 - x0) * 1.07);
    var px = function (lon) { return ((lon - x0) / (x1 - x0) * W).toFixed(1); }, py = function (lat) { return ((y1 - lat) / (y1 - y0) * Hh).toFixed(1); };
    var col = { G: '#1AAB40', A: '#E8A33D', R: '#D64550', N: '#A0A7B1' };
    var stStatus = {}; G.states.forEach(function (s) { stStatus[s.state.toLowerCase()] = s.status; });
    var svg = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Workshop map"><rect width="' + W + '" height="' + Hh + '" fill="#FBFCFE"/>';
    G.shapes.forEach(function (sh) {
      if (!sh.pts.length) return; var d = sh.pts.map(function (p, i) { return (i ? 'L' : 'M') + px(p[0]) + ' ' + py(p[1]); }).join(' ');
      var st = stStatus[sh.name.toLowerCase()];
      if (st === undefined) svg += '<path d="' + d + '" fill="none" stroke="#B8BEC7" stroke-width="1"/>';
      else {
        svg += '<path d="' + d + 'Z" fill="' + (st !== 'N' ? col[st] : '#E9ECF1') + '" fill-opacity="0.08" stroke="none"/>';
        if (st !== 'N') svg += '<path d="' + d + '" fill="none" stroke="' + col[st] + '" stroke-width="5" stroke-opacity="0.55"/>';
        svg += '<path d="' + d + '" fill="none" stroke="#5B6B82" stroke-width="1.4"/>';
      }
    });
    G.labels.forEach(function (l) { svg += '<text x="' + Math.max(60, Math.min(W - 60, +px(l[0]))) + '" y="' + py(l[1]) + '" font-size="11" font-weight="700" fill="#8A94A6" text-anchor="middle">' + esc(l[2]) + '</text>'; });
    G.shops.forEach(function (s) { if (!isNum(s.lon) || !isNum(s.lat)) return; svg += '<circle cx="' + px(s.lon) + '" cy="' + py(s.lat) + '" r="5.5" fill="' + col[s.status] + '" stroke="#fff" stroke-width="1.2"><title>' + esc(s.name + ' (' + s.city + ') – ' + s.code) + '</title></circle>'; });
    return svg + '</svg>';
  }

  // ---------------------------------------------------------------- ADMIN
  function renderAdmin() {
    var root = $('#adminroot');
    var D = S.D;
    root.innerHTML =
      '<div class="acard"><h3>1 · Update dashboard data</h3><div class="body">' +
      '<p class="muted" style="margin-top:0">Your master file lives in OneDrive. After you update it: open it' + (CFG.masterUrl ? ' (<a href="' + esc(CFG.masterUrl) + '" target="_blank" rel="noopener">open master file</a>)' : '') + ', choose <b>File → Save as → Download a copy</b>, then drop the downloaded file below. The website recalculates everything with the same formulas as the workbook and every login sees the new figures straight away.</p>' +
      '<div class="drop" id="drop">📂  Drop the Excel file here, or <u>click to choose</u><input type="file" id="file" accept=".xlsx,.xlsm" hidden></div>' +
      '<div id="upmsg"></div><div class="progress hidden" id="prog"><div></div></div><div id="preview"></div>' +
      '<p class="muted">Currently published: ' + (S.updatedAt ? esc(new Date(S.updatedAt).toLocaleString('en-IN')) : 'nothing yet') + (D ? ' · ' + D.master.length + ' dealer codes' + (D.meta && D.meta.fileName ? ' · file ' + esc(D.meta.fileName) : '') : '') + '</p></div></div>' +
      '<div class="acard"><h3>2 · Logins</h3><div class="body"><div class="row" style="margin-bottom:10px">' +
      '<button class="btn blue" id="addGroup">+ Dealer group login</button><button class="btn ghost" id="addRegion">+ Region login</button><button class="btn ghost" id="suggest">Create logins for all dealer groups…</button><span class="spacer"></span><button class="btn ghost" id="exportUsers">Download login list (CSV)</button></div>' +
      '<div id="users"><div class="muted">Loading…</div></div></div></div>';
    var drop = $('#drop'), file = $('#file');
    drop.onclick = function () { file.click(); };
    drop.ondragover = function (e) { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = function () { drop.classList.remove('over'); };
    drop.ondrop = function (e) { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); };
    file.onchange = function () { if (file.files[0]) handleFile(file.files[0]); };
    $('#addGroup').onclick = function () { userDialog({ role: 'group' }); };
    $('#addRegion').onclick = function () { userDialog({ role: 'region' }); };
    $('#suggest').onclick = suggestDialog;
    $('#exportUsers').onclick = exportUsers;
    loadUsers();
  }
  function setProg(p) { var el = $('#prog'); if (!el) return; el.classList.remove('hidden'); el.firstChild.style.width = Math.round(p * 100) + '%'; }
  function loadXlsxLib() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = 'vendor/xlsx.full.min.js'; s.onload = res; s.onerror = function () { rej(new Error('Could not load the Excel reader.')); }; document.head.appendChild(s); });
  }
  function handleFile(fileObj) {
    var msg = $('#upmsg'); msg.innerHTML = '<div class="muted">Reading ' + esc(fileObj.name) + '…</div>'; setProg(0.05); $('#preview').innerHTML = '';
    var buf;
    loadXlsxLib().then(function () { return fileObj.arrayBuffer(); }).then(function (b) {
      buf = b; setProg(0.2);
      return new Promise(function (r) { setTimeout(r, 30); });
    }).then(function () {
      var wb = XLSX.read(buf, { type: 'array', cellStyles: false, cellHTML: false, cellText: false });
      setProg(0.45);
      var D = E.parseWorkbook(XLSX, wb, { fileName: fileObj.name, parsedAt: new Date().toISOString(), size: fileObj.size });
      setProg(0.55);
      msg.innerHTML = '<div class="muted">Calculating dealer rankings for every month…</div>';
      return new Promise(function (r) { setTimeout(function () { r(D); }, 30); });
    }).then(function (D) {
      var bench = E.precomputeBench(D);
      setProg(0.8);
      showPreview(D, bench, fileObj.name);
    }).catch(function (e) { msg.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; $('#prog').classList.add('hidden'); });
  }
  function showPreview(D, bench, name) {
    var p = latestPeriod(D);
    var codes = {}; D.master.forEach(function (m) { codes[m.code.toLowerCase()] = 1; });
    var unm = {}; D.data.forEach(function (r) { if (typeof r[6] === 'string' && r[6] && !codes[r[6].substr(0, 5).toLowerCase()]) unm[r[6]] = 1; });
    var unmList = Object.keys(unm);
    var rows = D.data.length;
    var regions = {}; D.master.forEach(function (m) { regions[m.region] = (regions[m.region] || 0) + 1; });
    $('#upmsg').innerHTML = '<div class="ok">File read successfully. Check the summary, then publish.</div>';
    $('#preview').innerHTML = '<div class="kv"><div>Dealer codes<b>' + D.master.length + '</b></div>' + Object.keys(regions).map(function (r) { return '<div>' + esc(r) + '<b>' + regions[r] + '</b></div>'; }).join('') +
      '<div>Latest period<b>' + esc(p.mon) + ' ' + esc(p.fy) + '</b></div><div>Data rows (grouped)<b>' + rows.toLocaleString('en-US') + '</b></div><div>Workshops (Ketan Ji)<b>' + D.ket.length + '</b></div></div>' +
      (unmList.length ? '<div class="err">⚠ ' + unmList.length + ' dealer code(s) in DATA are not in Dealer_Master and will not appear in dealer views: ' + esc(unmList.slice(0, 12).join(', ')) + (unmList.length > 12 ? '…' : '') + '</div>' : '<div class="ok">Data check: every DATA code is mapped in Dealer_Master.</div>') +
      '<button class="btn blue" id="publish">Publish to website</button> <span class="muted" id="pubmsg"></span>';
    $('#publish').onclick = function () {
      var b = this; b.disabled = true; $('#pubmsg').textContent = 'Compressing and uploading…'; setProg(0.85);
      var dsTxt = JSON.stringify(D), bTxt = JSON.stringify(bench);
      var send = hasStreams ? Promise.all([gzipB64(dsTxt), gzipB64(bTxt)]).then(function (x) { return api('upload', { dataset: x[0], bench: x[1], fileName: name }); })
        : api('upload', { datasetPlain: dsTxt, benchPlain: bTxt, fileName: name });
      send.then(function () { setProg(1); toast('Published. Every login now sees the new data.', true); return loadData(); })
        .then(function () { location.hash = 'admin'; })
        .catch(function (e) { b.disabled = false; $('#pubmsg').innerHTML = '<span class="neg">' + esc(e.message) + '</span>'; });
    };
  }
  function scopeText(u) {
    if (u.role === 'admin') return 'Everything';
    if (u.role === 'region') return 'Region ' + u.scope;
    var D = S.D; return u.scope.split(',').map(function (c) { var m = D && E.masterBy(D, c); return m ? m.label : c; }).join('<br>');
  }
  function loadUsers() {
    api('listUsers').then(function (r) {
      S.users = r.users;
      var rows = r.users.slice().sort(function (a, b) { return (a.role === 'admin' ? -1 : 0) - (b.role === 'admin' ? -1 : 0) || a.id.localeCompare(b.id); });
      $('#users').innerHTML = '<div class="tablewrap" style="margin:0"><table class="users"><thead><tr><th>Login ID</th><th>Name</th><th>Access</th><th>Last login</th><th></th></tr></thead><tbody>' +
        rows.map(function (u) {
          return '<tr><td><b>' + esc(u.id) + '</b>' + (u.active ? '' : ' <span class="pill bad">disabled</span>') + '</td><td>' + esc(u.name) + '</td><td>' + scopeText(u).replace(/&lt;br&gt;/g, '<br>') + '</td><td class="muted">' + (u.lastLogin ? esc(new Date(u.lastLogin).toLocaleString('en-IN')) : '–') + '</td><td style="white-space:nowrap">' +
            (u.role === 'admin' ? '' : '<button class="linkbtn" data-edit="' + esc(u.id) + '">Edit</button><button class="linkbtn" data-reset="' + esc(u.id) + '">Reset password</button><button class="linkbtn" style="color:#D64550" data-del="' + esc(u.id) + '">Delete</button>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' + (rows.length <= 1 ? '<p class="muted">No dealer logins yet. Use <b>Create logins for all dealer groups…</b> to make them in one go.</p>' : '');
      document.querySelectorAll('[data-edit]').forEach(function (b) { b.onclick = function () { userDialog(S.users.find(function (u) { return u.id === b.dataset.edit; })); }; });
      document.querySelectorAll('[data-reset]').forEach(function (b) { b.onclick = function () { resetPw(b.dataset.reset); }; });
      document.querySelectorAll('[data-del]').forEach(function (b) { b.onclick = function () { if (confirmBox('Delete login "' + b.dataset.del + '"? The dealer will no longer be able to log in.')) api('deleteUser', { id: b.dataset.del }).then(function () { toast('Login deleted.', true); loadUsers(); }).catch(function (e) { toast(e.message); }); }; });
    }).catch(function (e) { $('#users').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  }
  function confirmBox(t) { return window.confirm(t); }
  function genPw() { var a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = ''; var r = new Uint32Array(9); (window.crypto || window.msCrypto).getRandomValues(r); for (var i = 0; i < 9; i++) s += a[r[i] % a.length]; return s; }
  function modal(title, body) {
    var bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal"><h3><span>' + esc(title) + '</span><button aria-label="Close">×</button></h3><div class="body">' + body + '</div></div>';
    document.body.appendChild(bg); bg.querySelector('h3 button').onclick = function () { bg.remove(); };
    return bg;
  }
  function credModal(list) {
    var txt = 'Login ID\tPassword\tDealer\n' + list.map(function (c) { return c.id + '\t' + c.password + '\t' + c.name; }).join('\n');
    var site = location.origin + location.pathname;
    var bg = modal('New passwords – copy them now', '<p class="muted" style="margin-top:0">Passwords are shown only once; the website keeps only a scrambled version. Share each dealer\'s ID and password with that dealer only, together with the link <b>' + esc(site) + '</b>.</p><div class="cred">' + esc(txt) + '</div><div class="row" style="margin-top:10px"><button class="btn" id="cpy">Copy</button><button class="btn ghost" id="csv">Download CSV</button></div>');
    bg.querySelector('#cpy').onclick = function () { navigator.clipboard.writeText(txt).then(function () { toast('Copied.', true); }); };
    bg.querySelector('#csv').onclick = function () { downloadCsv('dealer-logins.csv', [['Login ID', 'Password', 'Dealer', 'Website']].concat(list.map(function (c) { return [c.id, c.password, c.name, site]; }))); };
  }
  function downloadCsv(name, rows) {
    var csv = rows.map(function (r) { return r.map(function (v) { v = String(v === undefined || v === null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 100);
  }
  function exportUsers() {
    var D = S.D;
    downloadCsv('dashboard-logins.csv', [['Login ID', 'Name', 'Role', 'Access', 'Last login']].concat((S.users || []).map(function (u) {
      return [u.id, u.name, u.role, u.role === 'group' ? u.scope.split(',').map(function (c) { var m = D && E.masterBy(D, c); return m ? m.label : c; }).join(' | ') : u.scope, u.lastLogin || ''];
    })));
  }
  function codePicker(selected, filterRegion) {
    var D = S.D; if (!D) return '<div class="err">Upload the data first – the dealer list comes from Dealer_Master.</div>';
    var set = {}; (selected || []).forEach(function (c) { set[c] = 1; });
    var list = D.master.slice().sort(function (a, b) { return a.region.localeCompare(b.region) || a.label.localeCompare(b.label); });
    return '<input placeholder="Search dealer name or code…" id="cpsearch" style="width:100%;padding:7px;border:1px solid #C9D2DE;border-radius:4px;margin-bottom:6px"><div class="codepick" id="cp">' +
      list.map(function (m) { return '<label data-s="' + esc((m.label + ' ' + m.region + ' ' + m.city).toLowerCase()) + '"><input type="checkbox" value="' + esc(m.code) + '"' + (set[m.code] ? ' checked' : '') + '> <span><b>' + esc(m.label) + '</b> <span class="muted">' + esc(m.region + ' · ' + m.city) + '</span></span></label>'; }).join('') + '</div>';
  }
  function userDialog(u) {
    var isNew = !u.id; var D = S.D;
    var body = '<div id="umsg"></div><div class="field"><label>Login ID</label><input id="uid" value="' + esc(u.id || '') + '"' + (isNew ? '' : ' disabled') + ' placeholder="e.g. basudeb"></div>' +
      '<div class="field"><label>Name shown on the dashboard</label><input id="uname" value="' + esc(u.name || '') + '" placeholder="e.g. Basudeb Auto group"></div>';
    if (u.role === 'region') body += '<div class="field"><label>Region</label><select id="ureg">' + (D ? D.regions.filter(function (r) { return r !== 'ALL REGIONS'; }) : []).map(function (r) { return '<option' + (r === u.scope ? ' selected' : '') + '>' + esc(r) + '</option>'; }).join('') + '</select></div>';
    else body += '<div class="field"><label>Dealer codes this login can see</label>' + codePicker(u.scope ? u.scope.split(',') : []) + '</div>';
    body += '<div class="field"><label>' + (isNew ? 'Password' : 'New password (leave empty to keep)') + '</label><div class="row"><input id="upw" style="flex:1" value="' + (isNew ? genPw() : '') + '"><button class="btn ghost" id="gen" type="button">Generate</button></div></div>' +
      (isNew ? '' : '<div class="field"><label><input type="checkbox" id="uact"' + (u.active ? ' checked' : '') + '> Login is active</label></div>') +
      '<button class="btn blue" id="usave">Save login</button>';
    var bg = modal(isNew ? (u.role === 'region' ? 'New region login' : 'New dealer group login') : 'Edit login ' + u.id, body);
    var srch = bg.querySelector('#cpsearch'); if (srch) srch.oninput = function () { var q = srch.value.toLowerCase(); bg.querySelectorAll('#cp label').forEach(function (l) { l.style.display = l.dataset.s.indexOf(q) >= 0 ? '' : 'none'; }); };
    bg.querySelector('#gen').onclick = function () { bg.querySelector('#upw').value = genPw(); };
    bg.querySelector('#usave').onclick = function () {
      var x = { id: bg.querySelector('#uid').value.trim(), name: bg.querySelector('#uname').value.trim(), role: u.role, isNew: isNew, password: bg.querySelector('#upw').value.trim(), active: isNew ? true : bg.querySelector('#uact').checked };
      if (u.role === 'region') x.region = bg.querySelector('#ureg').value; else x.codes = Array.prototype.map.call(bg.querySelectorAll('#cp input:checked'), function (i) { return i.value; });
      if (!x.name) x.name = x.id;
      api('saveUser', { user: x }).then(function () { bg.remove(); loadUsers(); if (x.password) credModal([{ id: x.id, password: x.password, name: x.name }]); else toast('Saved.', true); })
        .catch(function (e) { bg.querySelector('#umsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }
  function resetPw(id) {
    var pw = genPw();
    if (!confirmBox('Give "' + id + '" a new password? The old one stops working immediately.')) return;
    api('resetPassword', { id: id, password: pw }).then(function () { var u = (S.users || []).find(function (x) { return x.id === id; }); credModal([{ id: id, password: pw, name: u ? u.name : '' }]); }).catch(function (e) { toast(e.message); });
  }
  function groupKey(name) {
    var s = String(name).toUpperCase().replace(/\(A UNIT OF[^)]*\)/g, ' ').replace(/[-–]\s*\d{5,}/g, ' ').replace(/\d{5,}/g, ' ').replace(/[^A-Z0-9 ]/g, ' ');
    var stop = { PVT: 1, PRIVATE: 1, LTD: 1, LIMITED: 1, LLP: 1, CO: 1, COMPANY: 1, AND: 1, THE: 1, P: 1, M: 1, S: 1 };
    var w = s.split(/\s+/).filter(function (x) { return x && !stop[x]; });
    return w.slice(0, 2).join(' ');
  }
  function suggestDialog() {
    var D = S.D; if (!D) { toast('Upload the data first.'); return; }
    var existing = {}; (S.users || []).forEach(function (u) { if (u.role === 'group') u.scope.split(',').forEach(function (c) { existing[c] = u.id; }); });
    var groups = {}, order = [];
    D.master.forEach(function (m) { var k = groupKey(m.name) || m.code; if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(m); });
    var usedIds = {}; (S.users || []).forEach(function (u) { usedIds[u.id.toLowerCase()] = 1; });
    var rows = order.map(function (k, i) {
      var ms = groups[k]; var wds = k.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ').filter(String); var base = wds[0] || 'dealer';
      if (base.length < 3) base = wds.join('').substr(0, 14); if (base.length < 3) base = (base + 'dealer').substr(0, 14); var id = base, n = 2; while (usedIds[id]) id = base + n++; usedIds[id] = 1;
      var taken = ms.filter(function (m) { return existing[m.code]; });
      return { i: i, id: id, name: k.replace(/\b\w/g, function (c) { return c; }), codes: ms.map(function (m) { return m.code; }), labels: ms.map(function (m) { return m.label + ' · ' + m.region; }), taken: taken.length };
    });
    var body = '<p class="muted" style="margin-top:0">Dealer codes are grouped by dealer name. Untick anything you don\'t want, correct the IDs or names, then create. Each login gets its own random password, shown once at the end.</p>' +
      '<div class="tablewrap" style="margin:0;max-height:55vh;overflow:auto"><table class="users"><thead><tr><th></th><th>Login ID</th><th>Group name</th><th>Dealer codes</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td><input type="checkbox" data-i="' + r.i + '"' + (r.taken ? '' : ' checked') + '></td><td><input data-id="' + r.i + '" value="' + esc(r.id) + '" style="width:110px;padding:4px"></td><td><input data-nm="' + r.i + '" value="' + esc(r.name) + '" style="width:170px;padding:4px"></td><td style="font-size:11px">' + r.labels.map(esc).join('<br>') + (r.taken ? '<br><span class="pill mid">already has a login</span>' : '') + '</td></tr>'; }).join('') +
      '</tbody></table></div><div id="smsg" style="margin-top:8px"></div><button class="btn blue" id="screate" style="margin-top:8px">Create selected logins</button>';
    var bg = modal('Create dealer group logins', body); bg.querySelector('.modal').style.maxWidth = '900px';
    bg.querySelector('#screate').onclick = function () {
      var btn = this; var list = [];
      rows.forEach(function (r) { if (!bg.querySelector('[data-i="' + r.i + '"]').checked) return; list.push({ id: bg.querySelector('[data-id="' + r.i + '"]').value.trim(), name: bg.querySelector('[data-nm="' + r.i + '"]').value.trim() || r.name, role: 'group', codes: r.codes, isNew: true, password: genPw() }); });
      if (!list.length) return; btn.disabled = true; bg.querySelector('#smsg').innerHTML = '<div class="muted">Creating ' + list.length + ' logins…</div>';
      api('saveUsers', { users: list }).then(function () { bg.remove(); loadUsers(); credModal(list); }).catch(function (e) { btn.disabled = false; bg.querySelector('#smsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }
  function changePasswordDialog() {
    var bg = modal('Change your password', '<div id="cmsg"></div><div class="field"><label>Current password</label><input type="password" id="op" autocomplete="current-password"></div><div class="field"><label>New password</label><input type="password" id="np" autocomplete="new-password"></div><div class="field"><label>Repeat new password</label><input type="password" id="np2" autocomplete="new-password"></div><button class="btn" id="cgo">Change password</button>');
    bg.querySelector('.modal').style.maxWidth = '420px';
    bg.querySelector('#cgo').onclick = function () {
      var np = bg.querySelector('#np').value; if (np !== bg.querySelector('#np2').value) { bg.querySelector('#cmsg').innerHTML = '<div class="err">The new passwords are different.</div>'; return; }
      api('changePassword', { oldPassword: bg.querySelector('#op').value, newPassword: np }).then(function () { bg.remove(); toast('Password changed.', true); }).catch(function (e) { bg.querySelector('#cmsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    };
  }

  boot();
})();
