/**
 * Dealer Performance Dashboard – private back-end (Google Apps Script web app).
 *
 * Keeps the dashboard data and the login list in YOUR Google Drive.
 * Every login only ever receives its own slice of the data:
 *   admin  → everything
 *   region → one region (Regional view, Geo Map, all dealers of that region)
 *   group  → only the dealer codes of that dealer group
 *
 * Nothing to edit here. Deploy as a Web app (Execute as: Me, Who has access: Anyone),
 * then open the website: the first visit asks you to create the admin login.
 * The calculation engine (Engine.gs) is the same file the website uses.
 */

var APP_NAME = 'Dealer Performance Dashboard';
var TOKEN_HOURS = 6;
var MAX_FAILS = 5, LOCK_MINUTES = 15;

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, app: APP_NAME, hint: 'This is the private data service. Open the dashboard website instead.' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var out;
  var lock = null;
  try {
    var req = JSON.parse(e.postData.contents || '{}');
    var a = req.action;
    var writeActions = { login: 1, setupAdmin: 1, upload: 1, saveUser: 1, saveUsers: 1, deleteUser: 1, changePassword: 1, resetPassword: 1 };
    if (writeActions[a]) { lock = LockService.getScriptLock(); lock.waitLock(30000); }
    if (a === 'status') out = apiStatus();
    else if (a === 'setupAdmin') out = apiSetupAdmin(req);
    else if (a === 'login') out = apiLogin(req);
    else if (a === 'logout') out = apiLogout(req);
    else if (a === 'getData') out = apiGetData(req);
    else if (a === 'upload') out = apiUpload(req);
    else if (a === 'listUsers') out = apiListUsers(req);
    else if (a === 'saveUser') out = apiSaveUser(req);
    else if (a === 'saveUsers') out = apiSaveUsers(req);
    else if (a === 'deleteUser') out = apiDeleteUser(req);
    else if (a === 'resetPassword') out = apiResetPassword(req);
    else if (a === 'changePassword') out = apiChangePassword(req);
    else out = { ok: false, error: 'Unknown request.' };
  } catch (err) {
    out = { ok: false, error: String(err && err.message ? err.message : err) };
  } finally {
    if (lock) try { lock.releaseLock(); } catch (x) { }
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------- storage helpers ----------------
function props() { return PropertiesService.getScriptProperties(); }
function getFolder() {
  var id = props().getProperty('folderId');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  var f = DriveApp.createFolder(APP_NAME + ' – private data (do not share)');
  props().setProperty('folderId', f.getId());
  return f;
}
function getUserSheet() {
  var id = props().getProperty('usersSheetId');
  var ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create(APP_NAME + ' – logins (do not share)');
    props().setProperty('usersSheetId', ss.getId());
    try { DriveApp.getFileById(ss.getId()).moveTo(getFolder()); } catch (e) { }
    var sh0 = ss.getSheets()[0]; sh0.setName('Users');
    sh0.getRange(1, 1, 1, 9).setValues([['ID', 'Name', 'Role', 'Scope', 'Hash', 'Salt', 'Active', 'Created', 'Last login']]);
  }
  return ss.getSheetByName('Users') || ss.getSheets()[0];
}
var USER_COLS = ['id', 'name', 'role', 'scope', 'hash', 'salt', 'active', 'created', 'lastLogin'];
function readUsers() {
  var sh = getUserSheet();
  var v = sh.getDataRange().getValues();
  var out = [];
  for (var i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    var u = {}; USER_COLS.forEach(function (c, j) { u[c] = v[i][j] === undefined ? '' : v[i][j]; });
    u.id = String(u.id); u.active = u.active === true || u.active === 'TRUE' || u.active === 'Y' || u.active === 1 || u.active === '';
    out.push(u);
  }
  return out;
}
function writeUsers(users) {
  var sh = getUserSheet();
  var rows = [['ID', 'Name', 'Role', 'Scope', 'Hash', 'Salt', 'Active', 'Created', 'Last login']];
  users.forEach(function (u) { rows.push(USER_COLS.map(function (c) { var x = u[c]; if (c === 'active') return x ? 'Y' : 'N'; return x === undefined || x === null ? '' : x; })); });
  sh.clearContents();
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
}
function findUser(users, id) { id = String(id || '').trim().toLowerCase(); for (var i = 0; i < users.length; i++) if (users[i].id.toLowerCase() === id) return users[i]; return null; }

function hashPw(pw, salt) {
  var h = salt + '|' + pw;
  for (var i = 0; i < 300; i++) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8);
    h = Utilities.base64Encode(bytes);
  }
  return h;
}
function newSalt() { return Utilities.getUuid().replace(/-/g, ''); }
function newToken() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); }
function cache() { return CacheService.getScriptCache(); }

function session(req, needRole) {
  var t = req && req.token; if (!t) throw new Error('Please log in again.');
  var raw = cache().get('tok_' + t); if (!raw) throw new Error('Your session has expired. Please log in again.');
  var s = JSON.parse(raw);
  cache().put('tok_' + t, raw, TOKEN_HOURS * 3600);
  if (needRole && s.role !== needRole) throw new Error('Not allowed for this login.');
  return s;
}

function readText(name) {
  var it = getFolder().getFilesByName(name);
  return it.hasNext() ? it.next().getBlob().getDataAsString() : null;
}
function writeText(name, text) {
  var folder = getFolder(); var it = folder.getFilesByName(name);
  if (it.hasNext()) { var f = it.next(); f.setContent(text); while (it.hasNext()) it.next().setTrashed(true); return f; }
  return folder.createFile(name, text, 'text/plain');
}
function removeFilesStartingWith(prefix) {
  var it = getFolder().getFiles();
  while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf(prefix) === 0) f.setTrashed(true); }
}
function gunzipB64(b64) { return Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(b64), 'application/x-gzip')).getDataAsString(); }
function gzipB64(text) { return Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(text, 'application/json')).getBytes()); }

// ---------------- API ----------------
function apiStatus() {
  var users = readUsers();
  var hasAdmin = users.some(function (u) { return u.role === 'admin'; });
  return { ok: true, app: APP_NAME, configured: hasAdmin, version: props().getProperty('dataVersion') || '', updatedAt: props().getProperty('dataUpdatedAt') || '' };
}

function apiSetupAdmin(req) {
  var users = readUsers();
  if (users.some(function (u) { return u.role === 'admin'; })) throw new Error('The admin login already exists.');
  var id = String(req.id || '').trim(); var pw = String(req.password || '');
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(id)) throw new Error('Login ID: 3–30 letters, digits, dot, dash or underscore.');
  if (pw.length < 8) throw new Error('Password must be at least 8 characters.');
  var salt = newSalt();
  users.push({ id: id, name: req.name || 'Administrator', role: 'admin', scope: 'ALL', hash: hashPw(pw, salt), salt: salt, active: true, created: new Date().toISOString(), lastLogin: '' });
  writeUsers(users);
  getFolder();
  return { ok: true };
}

function apiLogin(req) {
  var id = String(req.id || '').trim(); var pw = String(req.password || '');
  var key = 'fail_' + id.toLowerCase();
  var fails = Number(cache().get(key) || 0);
  if (fails >= MAX_FAILS) throw new Error('Too many wrong attempts. Try again in ' + LOCK_MINUTES + ' minutes.');
  var users = readUsers(); var u = findUser(users, id);
  if (!u || !u.active || hashPw(pw, u.salt) !== u.hash) {
    cache().put(key, String(fails + 1), LOCK_MINUTES * 60);
    throw new Error('Wrong login ID or password.');
  }
  cache().remove(key);
  var tok = newToken();
  var s = { id: u.id, name: u.name, role: u.role, scope: String(u.scope || '') };
  cache().put('tok_' + tok, JSON.stringify(s), TOKEN_HOURS * 3600);
  u.lastLogin = new Date().toISOString(); writeUsers(users);
  return { ok: true, token: tok, user: s };
}
function apiLogout(req) { if (req.token) cache().remove('tok_' + req.token); return { ok: true }; }

function scopeKey(s) { return s.role === 'admin' ? 'admin' : (s.role + '_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s.scope)).replace(/=+$/, '')); }

function apiGetData(req) {
  var s = session(req);
  var ver = props().getProperty('dataVersion');
  if (!ver) return { ok: true, empty: true, user: s };
  var cname = 'cache_' + ver + '_' + scopeKey(s) + '.b64';
  var payload = readText(cname);
  if (!payload) {
    var full = readText('dataset.b64');
    if (!full) return { ok: true, empty: true, user: s };
    if (s.role === 'admin') payload = full;
    else {
      var D = JSON.parse(gunzipB64(full));
      var sub;
      if (s.role === 'region') sub = Engine.subsetForRegion(D, s.scope);
      else {
        var bench = JSON.parse(gunzipB64(readText('bench.b64')));
        var codes = s.scope.split(',').map(function (c) { return c.trim(); }).filter(String);
        sub = Engine.subsetForCodes(D, codes, bench);
      }
      sub.meta = D.meta;
      payload = gzipB64(JSON.stringify(sub));
      writeText(cname, payload);
    }
  }
  var res = { ok: true, version: ver, updatedAt: props().getProperty('dataUpdatedAt') || '', user: s };
  if (req.plain) res.json = gunzipB64(payload); else res.payload = payload;
  return res;
}

function apiUpload(req) {
  session(req, 'admin');
  if (req.datasetPlain && req.benchPlain) { req.dataset = gzipB64(req.datasetPlain); req.bench = gzipB64(req.benchPlain); }
  if (!req.dataset || !req.bench) throw new Error('Nothing to upload.');
  var D = JSON.parse(gunzipB64(req.dataset));
  if (!D.master || !D.master.length || !D.data) throw new Error('The upload does not look like the dashboard workbook.');
  JSON.parse(gunzipB64(req.bench));
  writeText('dataset.b64', req.dataset);
  writeText('bench.b64', req.bench);
  removeFilesStartingWith('cache_');
  var ver = String(new Date().getTime());
  props().setProperty('dataVersion', ver);
  props().setProperty('dataUpdatedAt', new Date().toISOString());
  props().setProperty('dataFile', String(req.fileName || ''));
  return { ok: true, version: ver, dealers: D.master.length };
}

function publicUser(u) { return { id: u.id, name: u.name, role: u.role, scope: String(u.scope || ''), active: u.active, created: u.created, lastLogin: u.lastLogin }; }
function apiListUsers(req) { session(req, 'admin'); return { ok: true, users: readUsers().map(publicUser) }; }

function validateUserInput(x) {
  var id = String(x.id || '').trim();
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(id)) throw new Error('Login ID "' + id + '": use 3–30 letters, digits, dot, dash or underscore.');
  if (x.role !== 'group' && x.role !== 'region') throw new Error('Role must be dealer group or region.');
  var scope = x.role === 'group' ? (x.codes || []).map(function (c) { return String(c).trim(); }).filter(String).join(',') : String(x.region || '').trim();
  if (!scope) throw new Error(x.role === 'group' ? 'Pick at least one dealer code for "' + id + '".' : 'Pick the region for "' + id + '".');
  return { id: id, scope: scope };
}
function upsertUser(users, x) {
  var v = validateUserInput(x);
  var u = findUser(users, v.id);
  if (u && u.role === 'admin') throw new Error('That ID belongs to the admin.');
  if (!u && x.mustBeNew === false) throw new Error('Login "' + v.id + '" not found.');
  if (!u) {
    if (!x.password || String(x.password).length < 6) throw new Error('Password for "' + v.id + '" must be at least 6 characters.');
    u = { id: v.id, created: new Date().toISOString(), lastLogin: '' }; users.push(u);
  } else if (x.isNew) throw new Error('Login ID "' + v.id + '" already exists.');
  u.name = String(x.name || v.id); u.role = x.role; u.scope = v.scope; u.active = x.active !== false;
  if (x.password) { if (String(x.password).length < 6) throw new Error('Password must be at least 6 characters.'); u.salt = newSalt(); u.hash = hashPw(String(x.password), u.salt); }
  return u;
}
function apiSaveUser(req) { session(req, 'admin'); var users = readUsers(); var u = upsertUser(users, req.user || {}); writeUsers(users); return { ok: true, user: publicUser(u) }; }
function apiSaveUsers(req) {
  session(req, 'admin'); var users = readUsers(); var done = [];
  (req.users || []).forEach(function (x) { done.push(publicUser(upsertUser(users, x))); });
  writeUsers(users); return { ok: true, users: done };
}
function apiDeleteUser(req) {
  session(req, 'admin'); var users = readUsers(); var u = findUser(users, req.id);
  if (!u) throw new Error('Login not found.'); if (u.role === 'admin') throw new Error('The admin login cannot be deleted.');
  writeUsers(users.filter(function (x) { return x !== u; })); return { ok: true };
}
function apiResetPassword(req) {
  session(req, 'admin'); var users = readUsers(); var u = findUser(users, req.id);
  if (!u) throw new Error('Login not found.');
  var pw = String(req.password || ''); if (pw.length < 6) throw new Error('Password must be at least 6 characters.');
  u.salt = newSalt(); u.hash = hashPw(pw, u.salt); writeUsers(users); return { ok: true };
}
function apiChangePassword(req) {
  var s = session(req); var users = readUsers(); var u = findUser(users, s.id);
  if (!u || hashPw(String(req.oldPassword || ''), u.salt) !== u.hash) throw new Error('Current password is wrong.');
  var pw = String(req.newPassword || ''); if (pw.length < (u.role === 'admin' ? 8 : 6)) throw new Error('New password is too short.');
  u.salt = newSalt(); u.hash = hashPw(pw, u.salt); writeUsers(users); return { ok: true };
}
/* Dealer Performance Dashboard – calculation engine.
 * Rebuilds every figure of the Excel dashboard (Regional, Dealerwise, Geo Map sheets)
 * from the raw data sheets, following the workbook formulas (SUMIFS semantics:
 * only numeric cells are summed, text criteria are case-insensitive, "*" matches any text).
 * Works in the browser (window.Engine) and in Node (module.exports) for testing.
 */
(function (root) {
  'use strict';

  var MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];

  // ---------- small helpers ----------
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isStr(v) { return typeof v === 'string'; }
  function lc(v) { return isStr(v) ? v.toLowerCase() : v; }
  function N(v) { return isNum(v) ? v : 0; }
  function blank(v) { return v === '' || v === null || v === undefined; }
  // IFERROR(a/b,"")
  function div(a, b) { if (!isNum(a) || !isNum(b) || b === 0) return ''; return a / b; }
  function growth(cy, ly) { var r = div(cy, ly); return r === '' ? '' : r - 1; }
  function sumArr(arr) { var s = 0; for (var i = 0; i < arr.length; i++) if (isNum(arr[i])) s += arr[i]; return s; }
  function roundup(x) { if (!isNum(x)) return x; var r = Math.ceil(Math.abs(x) - 1e-9); return x < 0 ? -r : r; }
  function avgNum(arr) { var s = 0, c = 0; arr.forEach(function (v) { if (isNum(v)) { s += v; c++; } }); return c ? s / c : ''; }
  function avgPos(arr) { var s = 0, c = 0; arr.forEach(function (v) { if (isNum(v) && v > 0) { s += v; c++; } }); return c ? s / c : ''; }
  function mid25(v) { // MID(v&"",2,5)
    if (v === null || v === undefined) return '';
    var s = isNum(v) ? numToText(v) : String(v);
    return s.substr(1, 5);
  }
  function numToText(v) { // Excel number -> text (general format, integers mostly)
    if (Math.floor(v) === v) return String(v);
    return String(v);
  }
  // criteria matchers
  function mStar(cell, crit) { // crit: "*" or exact text
    if (crit === '*') return isStr(cell);
    return isStr(cell) && cell.toLowerCase() === crit.toLowerCase();
  }
  function mPrefix(cell, prefix) { return isStr(cell) && cell.toLowerCase().indexOf(prefix.toLowerCase()) === 0; }
  function mQPrefix(cell, code) { // "?"&code&"*"
    return isStr(cell) && cell.length >= 1 + code.length && cell.substr(1, code.length).toLowerCase() === code.toLowerCase();
  }
  function mEq(cell, crit) { return isStr(cell) && isStr(crit) && cell.toLowerCase() === crit.toLowerCase(); }

  // ---------- workbook parsing ----------
  var ERR = { err: true };
  function sheetMatrix(XLSX, ws, maxCol) {
    if (!ws || !ws['!ref']) return [];
    var rg = XLSX.utils.decode_range(ws['!ref']);
    var lastCol = maxCol !== undefined ? Math.min(rg.e.c, maxCol) : rg.e.c;
    var out = [];
    for (var r = 0; r <= rg.e.r; r++) {
      var row = new Array(lastCol + 1);
      for (var c = 0; c <= lastCol; c++) {
        var cell = ws[XLSX.utils.encode_cell({ r: r, c: c })];
        if (!cell) { row[c] = null; continue; }
        if (cell.t === 'n') row[c] = cell.v;
        else if (cell.t === 's' || cell.t === 'str') row[c] = cell.v;
        else if (cell.t === 'e') row[c] = ERR;
        else if (cell.t === 'b') row[c] = cell.v ? true : false;
        else if (cell.t === 'd') row[c] = cell.v instanceof Date ? cell.v.toISOString() : cell.v;
        else row[c] = cell.v === undefined ? null : cell.v;
      }
      out.push(row);
    }
    return out;
  }
  function colIdx(letters) { var n = 0; for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64); return n - 1; }
  function keyVal(v) { return isStr(v) ? v : (isNum(v) ? v : null); } // keep text & numbers, drop errors/blank
  function textKey(v) { return isStr(v) ? v : null; }
  function numOrNull(v) { return isNum(v) ? v : null; }

  // aggregate rows: keys -> summed measures (+ optional counts of numeric cells)
  function aggregate(rows, keyFn, measFn, nMeas, countIdx) {
    var map = new Map(), out = [];
    rows.forEach(function (r) {
      var k = keyFn(r); if (!k) return;
      var id = JSON.stringify(k);
      var m = measFn(r);
      var e = map.get(id);
      if (!e) {
        e = k.slice(); for (var i = 0; i < nMeas + (countIdx ? countIdx.length : 0); i++) e.push(0);
        map.set(id, e); out.push(e);
      }
      var base = k.length;
      for (var j = 0; j < nMeas; j++) if (isNum(m[j])) e[base + j] += m[j];
      if (countIdx) countIdx.forEach(function (ci, t) { if (isNum(m[ci])) e[base + nMeas + t] += 1; });
    });
    return out;
  }

  function parseWorkbook(XLSX, wb, meta) {
    function S(name) { return wb.Sheets[name]; }
    var missing = ['DATA', 'RETAIL & EW', '>2 days', 'Complaint', 'Dealer_Master', 'HELPER', 'CALC'].filter(function (n) { return !S(n); });
    if (missing.length) throw new Error('Workbook is missing sheet(s): ' + missing.join(', '));
    var D = { v: 2, meta: meta || {}, months: MONTHS.slice() };

    // HELPER: FY list & prior FY, months, divisions
    var H = sheetMatrix(XLSX, S('HELPER'), 21);
    D.fyPrior = {}; D.fyList = [];
    for (var r = 1; r < H.length; r++) {
      var fy = H[r][0]; if (isStr(fy) && fy) D.fyPrior[fy] = isStr(H[r][1]) ? H[r][1] : '';
      var fl = H[r][8]; if (isStr(fl) && fl) D.fyList.push(fl);
    }
    D.monthOrder = {}; for (r = 1; r < H.length; r++) { if (isStr(H[r][3]) && isNum(H[r][4])) D.monthOrder[H[r][3].toLowerCase()] = H[r][4]; }
    D.monthNameOf = {}; for (r = 1; r < H.length; r++) { if (isStr(H[r][3]) && isNum(H[r][4]) && !(H[r][4] in D.monthNameOf)) D.monthNameOf[H[r][4]] = H[r][3]; }
    D.ytdMonths = []; for (r = 1; r < H.length; r++) { if (isStr(H[r][10])) D.ytdMonths.push(H[r][10]); }
    D.divs = []; // HELPER R/S/T rows 2..301
    for (r = 1; r <= 300 && r < H.length; r++) {
      var dv = H[r][17]; if (dv === null || dv === undefined || dv === '') continue;
      D.divs.push({ div: String(dv), seg: isStr(H[r][18]) ? H[r][18] : (H[r][18] === null ? '' : String(H[r][18])), code5: String(H[r][19] === null || H[r][19] === undefined ? '' : (isNum(H[r][19]) ? numToText(H[r][19]) : H[r][19])).substr(0, 5) });
    }

    // CALC: segments, regions, norms, map KPI list
    var C = sheetMatrix(XLSX, S('CALC'), 13);
    D.segments = []; D.regions = []; D.norms = {}; D.mapKpis = [];
    for (r = 1; r < C.length; r++) {
      if (isStr(C[r][0]) && C[r][0]) D.segments.push(C[r][0]);
      if (isStr(C[r][2]) && C[r][2]) D.regions.push(C[r][2]);
    }
    for (r = 1; r <= 20 && r < C.length; r++) D.norms['H' + (r + 1)] = isNum(C[r][7]) ? C[r][7] : 0;
    for (r = 1; r <= 12 && r < C.length; r++) {
      if (isStr(C[r][9]) && C[r][9]) D.mapKpis.push({ name: C[r][9], dir: N(C[r][10]), type: isStr(C[r][11]) ? C[r][11] : 'l', col: N(C[r][12]) });
    }

    // Dealer master (rows 5..204, A..J) – flags K/L recomputed later
    var Mx = sheetMatrix(XLSX, S('Dealer_Master'), 12);
    D.master = [];
    for (r = 4; r < Mx.length && r <= 203; r++) {
      var row = Mx[r]; var code = row[0];
      if (code === null || code === undefined || code === '') continue;
      code = isNum(code) ? numToText(code) : String(code);
      function t(v) { return v === null || v === undefined || v === ERR ? '' : String(v); }
      D.master.push({ code: code, name: t(row[1]), region: t(row[2]), state: t(row[3]), city: t(row[4]), a1: t(row[5]), a2: t(row[6]), a3: t(row[7]), sar: t(row[8]), vas: t(row[9]) });
    }

    // DATA
    var Dm = sheetMatrix(XLSX, S('DATA'), 40);
    var dataMeas = []; for (var c = colIdx('J'); c <= colIdx('AO'); c++) dataMeas.push(c);
    D.dataCols = dataMeas.map(function (c) { return XLSX.utils.encode_col(c); }); // 'J'..'AO'
    var anPos = D.dataCols.indexOf('AN');
    D.data = aggregate(Dm.slice(1), function (r) {
      return [textKey(r[0]), textKey(r[1]), numOrNull(r[2]), textKey(r[4]), keyVal(r[6]) === null ? null : String(r[6]), textKey(r[7]), textKey(r[8])];
    }, function (r) { return dataMeas.map(function (c) { return r[c]; }); }, dataMeas.length, [anPos]);

    // RETAIL & EW (header rows 1-2)
    var Rm = sheetMatrix(XLSX, S('RETAIL & EW'), 9);
    D.ret = aggregate(Rm.slice(2), function (r) {
      return [textKey(r[0]), textKey(r[1]), numOrNull(r[2]), textKey(r[4]), textKey(r[6]), textKey(r[7])];
    }, function (r) { return [r[8], r[9]]; }, 2);

    // >2 days
    var Tm = sheetMatrix(XLSX, S('>2 days'), 10);
    D.two = aggregate(Tm.slice(2), function (r) {
      return [textKey(r[0]), textKey(r[1]), numOrNull(r[2]), textKey(r[4]), keyVal(r[6]) === null ? null : String(r[6]), textKey(r[7]), textKey(r[8])];
    }, function (r) { return [r[9], r[10]]; }, 2);

    // Complaint: K,L,M,N, sat(K..N), notReferred(K..N)
    var Cm = sheetMatrix(XLSX, S('Complaint'), 14);
    D.cmp = aggregate(Cm.slice(2), function (r) {
      return [textKey(r[0]), textKey(r[1]), numOrNull(r[2]), textKey(r[4]), keyVal(r[6]) === null ? null : String(r[6]), textKey(r[7]), textKey(r[8])];
    }, function (r) {
      var k = N(r[10]), l = N(r[11]), m = N(r[12]), n = N(r[13]);
      var tot = k + l + m + n; var st = r[9];
      var sat = mEq(st, 'Satisfaction note received') ? tot : 0;
      var nr = mEq(st, 'Case Referred to Dealer') ? 0 : tot;
      return [r[10], r[11], r[12], r[13], sat, nr];
    }, 6);

    // Customer Retention (rows 2..5000): month, region, code5 ; E, F
    var CRm = sheetMatrix(XLSX, S('Customer Retention'), 6);
    D.cr = aggregate(CRm.slice(1, 5000), function (r) {
      return [textKey(r[0]), textKey(r[1]), mid25(r[3])];
    }, function (r) { return [r[4], r[5]]; }, 2);

    // VAS and Accessories
    var Vm = sheetMatrix(XLSX, S('VAS and Accessories'), 16);
    D.vas = aggregate(Vm.slice(1), function (r) {
      return [textKey(r[10]), textKey(r[11]), numOrNull(r[12]), textKey(r[14]), textKey(r[15])];
    }, function (r) { return [r[16]]; }, 1);
    D.acc = aggregate(Vm.slice(1), function (r) {
      return [textKey(r[0]), textKey(r[1]), textKey(r[2])];
    }, function (r) { return [r[7]]; }, 1);

    // SPARES rows 5..300 (index 4..299), columns A..EB
    var Sm = sheetMatrix(XLSX, S('SPARES'), colIdx('EB'));
    D.spares = [];
    for (r = 4; r < Sm.length && r <= 299; r++) {
      var b = Sm[r][1]; if (b === null || b === undefined || b === '') continue;
      var vals = []; for (c = 2; c <= colIdx('EB'); c++) { var v = Sm[r][c]; vals.push(isNum(v) ? v : (isStr(v) && v !== '' ? 'T' : null)); }
      D.spares.push({ code5: mid25(b === ERR ? '' : b), v: vals });
    }
    // columns holding an error anywhere in rows 5..300 make every SUMPRODUCT on them an error (as in Excel)
    D.sparesErrCols = [];
    for (c = 2; c <= colIdx('EB'); c++) { for (r = 4; r < Sm.length && r <= 299; r++) { if (Sm[r][c] === ERR) { D.sparesErrCols.push(c + 1); break; } } }

    // SAR (A, S, U, V)
    var SAm = sheetMatrix(XLSX, S('SAR'), 22);
    D.sar = [];
    for (r = 0; r < SAm.length; r++) { var nm = SAm[r][0]; if (!isStr(nm) && !isNum(nm)) continue; D.sar.push([String(nm), SAm[r][18], SAm[r][20], SAm[r][21]].map(function (x) { return x === ERR ? null : x; })); }

    // Adarsh (AJ, M, N, W, AB, Z) and Safety (AH, AJ, M, N)
    var Am = sheetMatrix(XLSX, S('Adarsh'), 37);
    D.adarsh = [];
    for (r = 0; r < Am.length; r++) { var aj = Am[r][35]; if (!isStr(aj)) continue; D.adarsh.push([aj, numOrNull(Am[r][12]), numOrNull(Am[r][13]), numOrNull(Am[r][22]), numOrNull(Am[r][27]), numOrNull(Am[r][25])]); }
    var Fm = sheetMatrix(XLSX, S('Safety'), 35);
    D.safety = [];
    for (r = 0; r < Fm.length; r++) { var ah = Fm[r][33], aj2 = Fm[r][35]; if (!isStr(ah) && !isStr(aj2)) continue; D.safety.push([textKey(ah), textKey(aj2), numOrNull(Fm[r][12]), numOrNull(Fm[r][13])]); }

    // Ketan Ji Network (rows 1..600 incl. headers): keep rows 3..600
    var Km = sheetMatrix(XLSX, S('Ketan Ji Network'), colIdx('BA'));
    D.ket = []; D.ketHeaderRegionText = 0;
    for (r = 0; r < 2 && r < Km.length; r++) if (isStr(Km[r][3])) D.ketHeaderRegionText++;
    for (r = 2; r < Km.length && r <= 599; r++) {
      var k = Km[r]; var e = k[4];
      var rowObj = {
        row: r + 1, code5: (e === null || e === undefined || e === ERR) ? '' : mid25(e), eBlank: (e === null || e === undefined || e === ''),
        region: textKey(k[3]), state: k[1] === null || k[1] === ERR ? '' : String(k[1]), div: k[6] === null || k[6] === ERR ? null : String(k[6]), cat: textKey(k[9]),
        name: k[5] === null || k[5] === ERR ? '' : String(k[5]), city: k[8] === null || k[8] === ERR ? '' : String(k[8]),
        ad: numOrNull(k[29]), ag: numOrNull(k[32]), aj: numOrNull(k[35]), lat: numOrNull(k[51]), lon: numOrNull(k[52])
      };
      if (rowObj.eBlank && rowObj.region === null && rowObj.ad === null && rowObj.div === null) continue;
      D.ket.push(rowObj);
    }

    // Manpower Latest: aggregate counts by (B code, C region, E div, H profile, P, Q, R, X)
    var Pm = sheetMatrix(XLSX, S('Manpower Latest'), 25);
    var mpMap = new Map(); D.mp = [];
    for (r = 0; r < Pm.length; r++) {
      var p = Pm[r]; var key = [textKey(p[1]), textKey(p[2]), textKey(p[4]), textKey(p[7]), textKey(p[15]), textKey(p[16]), textKey(p[17]), textKey(p[23])];
      if (key.every(function (x) { return x === null; })) continue;
      var id = JSON.stringify(key); var ex = mpMap.get(id);
      if (ex) ex[8]++; else { ex = key.concat([1]); mpMap.set(id, ex); D.mp.push(ex); }
    }

    // MAP_DATA: state outlines + labels (static geometry)
    D.geo = { shapes: [], labels: [], states: [] };
    var MDm = sheetMatrix(XLSX, S('MAP_DATA'), 22);
    if (MDm.length) {
      var shapeCols = [['Bihar', 0], ['Jharkhand', 5], ['Uttar Pradesh', 10], ['West Bengal', 12], ['Orissa', 14], ['Chhattisgarh', 16]];
      shapeCols.forEach(function (sc) {
        var pts = [];
        for (var rr = 9; rr < MDm.length; rr++) { var x = MDm[rr][sc[1]], y = MDm[rr][sc[1] + 1]; if (isNum(x) && isNum(y)) pts.push([x, y]); }
        D.geo.shapes.push({ name: sc[0], pts: pts });
      });
      for (var rr2 = 9; rr2 < MDm.length; rr2++) { var lx = MDm[rr2][19], ly = MDm[rr2][20], lt = MDm[rr2][21]; if (isNum(lx) && isNum(ly) && isStr(lt)) D.geo.labels.push([lx, ly, lt]); }
      for (var rr3 = 2; rr3 <= 7 && rr3 < MDm.length; rr3++) { if (isStr(MDm[rr3][0]) && MDm[rr3][0]) D.geo.states.push(MDm[rr3][0]); }
    }
    if (!D.geo.states.length) D.geo.states = ['Bihar', 'Jharkhand'];

    finalizeMaster(D);
    return D;
  }

  // recompute Has PV / Has EV flags (COUNTIFS(DATA!I, code&"*", DATA!H, seg) > 0)
  function finalizeMaster(D) {
    D.master.forEach(function (m) {
      var pv = false, ev = false; var pre = m.code.toLowerCase();
      for (var i = 0; i < D.data.length; i++) {
        var r = D.data[i]; if (!isStr(r[6]) || r[6].toLowerCase().indexOf(pre) !== 0) continue;
        if (mEq(r[5], 'PV')) pv = true; if (mEq(r[5], 'EV')) ev = true; if (pv && ev) break;
      }
      if (m.pv === undefined) m.pv = pv ? 'Y' : 'N';
      if (m.ev === undefined) m.ev = ev ? 'Y' : 'N';
      m.label = m.name + '  [' + m.code + ']';
    });
  }

  // ---------- generic SUMIFS over aggregated tables ----------
  // DATA row: [fy, mon, mno, region, div, seg, code, ...32 measures, ANcnt]
  var DK = 7; // number of key columns in DATA/TWO/CMP
  function dataIdx(D, letter) { return DK + D.dataCols.indexOf(letter); }

  function match(r, f, layout) {
    // layout: indexes of fy, mon, mno, region, div, seg, code in row (or -1)
    if (f.fy !== undefined && !mEq(r[layout.fy], f.fy)) return false;
    if (f.mon !== undefined && !mEq(r[layout.mon], f.mon)) return false;
    if (f.mle !== undefined) { var m = r[layout.mno]; if (!isNum(m) || m > f.mle) return false; }
    if (f.region !== undefined && !mStar(r[layout.region], f.region)) return false;
    if (f.seg !== undefined && !mStar(r[layout.seg], f.seg)) return false;
    if (f.code !== undefined && !mPrefix(r[layout.code], f.code)) return false;
    if (f.div !== undefined && !mEq(r[layout.div], f.div)) return false;
    return true;
  }
  var L_DATA = { fy: 0, mon: 1, mno: 2, region: 3, div: 4, seg: 5, code: 6 };
  var L_RET = { fy: 0, mon: 1, mno: 2, region: 3, seg: 4, code: 5 };
  function aggT(rows, layout, f, from, n) {
    var out = new Array(n).fill(0);
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i]; if (!match(r, f, layout)) continue;
      for (var j = 0; j < n; j++) out[j] += r[from + j];
    }
    return out;
  }
  // Cached aggregator per dataset (memoize by filter key)
  function Agg(D) {
    var cache = new Map();
    var nData = D.dataCols.length + 1;
    function key(t, f) { return t + '|' + [f.fy, f.mon, f.mle, f.region, f.seg, f.code, f.div].join('|'); }
    function get(t, f) {
      var k = key(t, f); var v = cache.get(k); if (v) return v;
      if (t === 'data') v = aggT(D.data, L_DATA, f, DK, nData);
      else if (t === 'ret') v = aggT(D.ret, L_RET, f, 6, 2);
      else if (t === 'two') v = aggT(D.two, L_DATA, f, DK, 2);
      else if (t === 'cmp') v = aggT(D.cmp, L_DATA, f, DK, 6);
      cache.set(k, v); return v;
    }
    var api = {
      data: function (f) { var v = get('data', f); var o = {}; D.dataCols.forEach(function (c, i) { o[c] = v[i]; }); o.ANcnt = v[nData - 1]; return o; },
      ret: function (f) { var v = get('ret', f); return { I: v[0], J: v[1] }; },
      two: function (f) { var v = get('two', f); return { J: v[0], K: v[1] }; },
      cmp: function (f) { var v = get('cmp', f); return { K: v[0], L: v[1], M: v[2], N: v[3], tot: v[0] + v[1] + v[2] + v[3], sat: v[4], nr: v[5] }; }
    };
    return api;
  }

  function psfN(d) { return d.AD + d.AE + d.AF + d.AG + d.AH + d.AI + d.AJ + d.AK + d.AL + d.AM; }

  // ---------- common lookups ----------
  function masterBy(D, code) { for (var i = 0; i < D.master.length; i++) if (D.master[i].code.toLowerCase() === String(code).toLowerCase()) return D.master[i]; return null; }
  function priorFY(D, fy) { return D.fyPrior[fy] !== undefined ? D.fyPrior[fy] : ''; }
  function monthNo(D, mon) { var v = D.monthOrder[String(mon).toLowerCase()]; return isNum(v) ? v : 0; }
  function sarLookup(D, name, col) { // VLOOKUP(name, SAR!A:V, col, 0), 1/(1/x)
    if (blank(name)) return '';
    for (var i = 0; i < D.sar.length; i++) {
      if (D.sar[i][0].toLowerCase() === name.toLowerCase()) {
        var v = col === 19 ? D.sar[i][1] : col === 21 ? D.sar[i][2] : D.sar[i][3];
        return isNum(v) && v !== 0 ? v : '';
      }
    }
    return '';
  }
  function adarshAvg(D, code, idx) { var s = 0, c = 0; D.adarsh.forEach(function (r) { if (mQPrefix(r[0], code) && isNum(r[idx])) { s += r[idx]; c++; } }); return c ? s / c : null; }
  function adarshScore(D, code) { var a = adarshAvg(D, code, 1), b = adarshAvg(D, code, 2); return (a === null || b === null || b === 0) ? '' : a / b; }
  function adarshPart(D, code, idx) { var a = adarshAvg(D, code, idx); return a === null ? '' : a / 100; }
  function safetyBy(D, pred) { var sm = 0, cm = 0, sn = 0, cn = 0; D.safety.forEach(function (r) { if (!pred(r)) return; if (isNum(r[2])) { sm += r[2]; cm++; } if (isNum(r[3])) { sn += r[3]; cn++; } }); if (!cm || !cn) return ''; var b = sn / cn; return b === 0 ? '' : (sm / cm) / b; }
  function ketBays(D, pred, seg) { // AD (PV mech) unless EV, AG (EV) unless PV
    var s = 0; D.ket.forEach(function (k) { if (!pred(k)) return; if (seg !== 'EV') s += N(k.ad); if (seg !== 'PV') s += N(k.ag); }); return s;
  }
  function ketCount(D, pred) { var c = 0; D.ket.forEach(function (k) { if (pred(k)) c++; }); return c; }
  function crSum(D, pred) { var e = 0, f = 0; D.cr.forEach(function (r) { if (pred(r)) { e += r[3]; f += r[4]; } }); return [e, f]; }
  function vasSum(D, pred) { var s = 0; D.vas.forEach(function (r) { if (pred(r)) s += r[5]; }); return s; }
  function accSum(D, fy, mon, name) { var s = 0; D.acc.forEach(function (r) { if (mEq(r[0], fy) && mEq(r[1], mon) && mEq(r[2], name)) s += r[3]; }); return s; }
  function mpCount(D, pred) { var c = 0; D.mp.forEach(function (r) { if (pred(r)) c += r[8]; }); return c; }
  // spares column value (1-based INDEX column number) for a row set, weight fn
  var NA = '#N/A';
  function sparesSum(rows, col, wfn, errCols) { if (errCols && errCols.indexOf(col) >= 0) return NA; var s = 0; rows.forEach(function (r) { var w = wfn(r); if (!w) return; var v = r.v[col - 3]; if (isNum(v)) s += w * v; }); return s; }
  function sparesNZ(rows, col, wfn) { var c = 0; rows.forEach(function (r) { var w = wfn(r); if (!w) return; var v = r.v[col - 3]; if ((isNum(v) && v !== 0) || v === 'T') c += w; }); return c; }

  // Dealer_Master flags for a (region, seg) selection
  function segOk(m, seg) { return seg === 'PV+EV' ? (m.pv === 'Y' || m.ev === 'Y') : seg === 'PV' ? m.pv === 'Y' : m.ev === 'Y'; }
  function regionOk(m, region) { return region === 'ALL REGIONS' || m.region.toLowerCase() === String(region).toLowerCase(); }
  function dealerList(D, region, seg) { return D.master.filter(function (m) { return regionOk(m, region) && segOk(m, seg); }); }

  // ---------- section builders shared by Regional & Dealerwise ----------
  // ctx: {L, Q, P, X, crit (filter part identifying scope: {region} or {code}), retCrit same for RET, bays}
  function businessSection(D, A, ctx) {
    var rows = [], f = ctx.crit;
    for (var i = 1; i <= 12; i++) {
      var mon = MONTHS[i - 1]; var on = i <= ctx.P;
      var cy = A.data(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var ly = A.data(Object.assign({ fy: ctx.Q, mon: mon, seg: ctx.X }, f));
      var rc = A.ret(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var rl = A.ret(Object.assign({ fy: ctx.Q, mon: mon, seg: ctx.X }, f));
      var row = { i: i, mon: mon };
      row.C = on ? rc.I : '';
      row.D = N(row.C) === 0 ? '' : growth(row.C, rl.I);
      row.E = on ? cy.O : ''; row.F = N(row.E) === 0 ? '' : growth(row.E, ly.O);
      row.G = on ? cy.M : ''; row.H = N(row.G) === 0 ? '' : growth(row.G, ly.M);
      row.I = on ? cy.N : ''; row.J = N(row.I) === 0 ? '' : growth(row.I, ly.N);
      row.K = div(row.I, row.E);
      row.L = on ? growth(cy.P, ly.P) : '';
      row.M = on ? growth(cy.AO, ly.AO) : '';
      row.N = on ? cy.T / 1e5 : ''; row.O = N(row.N) === 0 ? '' : growth(row.N, ly.T / 1e5);
      row.Pv = on ? cy.U / 1e5 : ''; row.Q = N(row.Pv) === 0 ? '' : growth(row.Pv, ly.U / 1e5);
      row.R = on ? div(cy.W, row.G) : ''; row.S = on ? div(cy.X, row.G) : '';
      row.T = on ? div(cy.V, row.I) : ''; row.U = on ? div(cy.Y, row.I) : '';
      rows.push(row);
    }
    var ycy = A.data(Object.assign({ fy: ctx.L, mle: ctx.P, seg: ctx.X }, f));
    var yly = A.data(Object.assign({ fy: ctx.Q, mle: ctx.P, seg: ctx.X }, f));
    var yrl = A.ret(Object.assign({ fy: ctx.Q, mle: ctx.P, seg: ctx.X }, f));
    var t = { mon: 'YTD TOTAL' };
    t.C = sumArr(rows.map(function (r) { return r.C; })); t.D = N(t.C) === 0 ? '' : growth(t.C, yrl.I);
    t.E = sumArr(rows.map(function (r) { return r.E; })); t.F = N(t.E) === 0 ? '' : growth(t.E, yly.O);
    t.G = sumArr(rows.map(function (r) { return r.G; })); t.H = N(t.G) === 0 ? '' : growth(t.G, yly.M);
    t.I = sumArr(rows.map(function (r) { return r.I; })); t.J = N(t.I) === 0 ? '' : growth(t.I, yly.N);
    t.K = div(t.I, t.E);
    t.L = growth(ycy.P, yly.P); t.M = growth(ycy.AO, yly.AO);
    t.N = sumArr(rows.map(function (r) { return r.N; })); t.O = N(t.N) === 0 ? '' : growth(t.N, yly.T / 1e5);
    t.Pv = sumArr(rows.map(function (r) { return r.Pv; })); t.Q = N(t.Pv) === 0 ? '' : growth(t.Pv, yly.U / 1e5);
    t.R = div(ycy.W, t.G); t.S = div(ycy.X, t.G); t.T = div(ycy.V, t.I); t.U = div(ycy.Y, t.I);
    return { rows: rows, total: t, ycy: ycy, yly: yly, yrl: yrl };
  }

  function cxSection(D, A, ctx, biz, opts) {
    var f = ctx.crit, rows = [];
    for (var i = 1; i <= 12; i++) {
      var mon = MONTHS[i - 1]; var on = i <= ctx.P; var b = biz.rows[i - 1];
      var cy = A.data(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var tw = A.two(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var cm = A.cmp(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var rc = A.ret(Object.assign({ fy: ctx.L, mon: mon, seg: ctx.X }, f));
      var r = { i: i, mon: mon };
      r.C = on ? div(cy.R, b.G) : '';
      r.D = on ? div(tw.J, tw.J + tw.K) : '';
      r.E = on ? div(cy.Q, b.E) : '';
      r.F = on ? div(div(b.G, D.norms.H6), ctx.bays) : '';
      r.G = on ? cm.tot : '';
      r.H = (r.G === '' || N(b.E) === 0) ? '' : r.G * 1000 / b.E;
      r.I = on ? div(cm.sat, cm.nr) : '';
      r.J = on ? div(cm.M, cm.K + cm.L + cm.M) : '';
      r.K = on ? div(psfN(cy), cy.AB) : '';
      r.L = on ? div(cy.AC, cy.AB) : '';
      r.M = on ? div(opts.vasMonth(mon), b.G) : '';
      r.N = on ? (cy.ANcnt ? cy.AN / cy.ANcnt : '') : '';
      r.O = on ? div(cy.Z, cy.AA) : '';
      r.P = on ? rc.J : '';
      r.Q = (r.P === '' || N(b.C) === 0) ? '' : r.P / b.C;
      r.R = on ? cy.J : '';
      r.S = (r.R === '' || N(b.G) === 0) ? '' : r.R / b.G;
      r.T = '';
      r.U = on ? opts.retentionMonth(mon) : '';
      rows.push(r);
    }
    var ycy = biz.ycy, bt = biz.total;
    var tw2 = A.two(Object.assign({ fy: ctx.L, mle: ctx.P, seg: ctx.X }, f));
    var cm2 = A.cmp(Object.assign({ fy: ctx.L, mle: ctx.P, seg: ctx.X }, f));
    var t = { mon: 'YTD TOTAL' };
    t.C = div(ycy.R, bt.G);
    t.D = div(tw2.J, tw2.J + tw2.K);
    t.E = div(ycy.Q, bt.E);
    t.F = div(div(bt.G, D.norms.H6 * ctx.P), ctx.bays);
    t.G = sumArr(rows.map(function (r) { return r.G; }));
    t.H = div(t.G * 1000, bt.E);
    t.I = div(cm2.sat, cm2.nr);
    t.J = div(cm2.M, cm2.K + cm2.L + cm2.M);
    t.K = div(psfN(ycy), ycy.AB);
    t.L = div(ycy.AC, ycy.AB);
    t.M = div(opts.vasYtd(), bt.G);
    t.N = ycy.ANcnt ? ycy.AN / ycy.ANcnt : '';
    t.O = div(ycy.Z, ycy.AA);
    t.P = sumArr(rows.map(function (r) { return r.P; }));
    t.Q = div(t.P, bt.C);
    t.R = sumArr(rows.map(function (r) { return r.R; }));
    t.S = div(t.R, bt.G);
    t.T = '';
    t.U = opts.retentionYtd();
    return { rows: rows, total: t };
  }

  function sparesSection(D, ctx, biz, cx, rowsSel, wfn, accMonth) {
    var rows = [], W = [];
    for (var i = 1; i <= 12; i++) {
      var on = i <= ctx.P; var off = i - 1; var b = biz.rows[i - 1], c = cx.rows[i - 1];
      var r = { i: i, mon: MONTHS[off] };
      var S = function (base) { return sparesSum(rowsSel, base + off, wfn, D.sparesErrCols); };
      var avgNZ = function (base) { var s = S(base); if (s === NA) return ''; var n = sparesNZ(rowsSel, base + off, wfn); return n ? s / n : ''; };
      r.C = on ? S(3) : ''; r.D = on ? S(16) : ''; r.E = on ? S(29) : '';
      r.F = on ? div(r.D, r.E) : '';
      r.G = on ? S(42) : ''; r.H = on ? S(55) : '';
      r.I = on ? avgNZ(68) : ''; r.J = on ? avgNZ(81) : '';
      r.K = on ? S(94) : ''; r.L = on ? S(107) : ''; r.M = on ? S(120) : '';
      r.Nf = '';
      var w = on ? accMonth(MONTHS[off]) : 0; W.push(w);
      r.O = on ? div(w, b.E) : '';
      r.P = on ? (N(b.G) * D.norms.H2 - N(c.R)) * D.norms.H3 / 1e5 : '';
      r.Q = on ? (N(b.C) * D.norms.H4 - N(c.P)) * D.norms.H5 / 1e5 : '';
      r.R = '';
      rows.push(r);
    }
    var col = function (k) { return rows.map(function (r) { return r[k]; }); };
    var idx = function (k) { var v = ctx.P >= 1 && ctx.P <= 12 ? rows[ctx.P - 1][k] : ''; return isNum(v) ? v : ''; };
    var t = { mon: 'YTD TOTAL' };
    var sumE = function (k) { var a = col(k); return a.indexOf(NA) >= 0 ? NA : sumArr(a); };
    t.C = sumE('C'); t.D = sumE('D'); t.E = sumE('E'); t.F = div(t.D, t.E);
    t.G = sumE('G'); t.H = sumE('H');
    t.I = idx('I'); var avgE = function (k) { var a = col(k); return a.indexOf(NA) >= 0 ? '' : avgPos(a); };
    t.J = avgE('J'); t.K = avgE('K'); t.L = (rows[ctx.P - 1] && rows[ctx.P - 1].L === NA) ? '' : idx('L'); t.M = avgE('M');
    t.Nf = ''; t.O = div(sumArr(W), biz.total.E); t.P = sumArr(col('P')); t.Q = sumArr(col('Q')); t.R = '';
    return { rows: rows, total: t };
  }

  // division-level YTD figures (DATA!G = division, no segment/code filter)
  function divisionFigures(D, A, divName, L, Q, P) {
    var cy = A.data({ fy: L, mle: P, div: divName }), ly = A.data({ fy: Q, mle: P, div: divName });
    var tw = A.two({ fy: L, mle: P, div: divName }), cm = A.cmp({ fy: L, mle: P, div: divName });
    return { cy: cy, ly: ly, tw: tw, cm: cm };
  }
  function ketMatchDiv(D, divName) { for (var i = 0; i < D.ket.length; i++) if (mEq(D.ket[i].div, divName)) return D.ket[i]; return null; }

  // CALC_DIV row metrics
  function divRow(D, A, dv, L, Q, P) {
    var m = masterBy(D, dv.code5);
    var region = m ? m.region : '';
    var k = ketMatchDiv(D, dv.div);
    var state = k ? k.state : (m ? m.state : '');
    return { div: dv.div, seg: dv.seg, code5: dv.code5, region: region, state: state, ket: k };
  }
  function staffNorms(D, mMonthly, bMonthly) {
    var n = D.norms; var z = mMonthly, a = bMonthly;
    return {
      SA: z === 0 ? 0 : (z < n.H10 ? n.H11 : roundup(z / n.H12)),
      CRO: z === 0 ? 0 : (z < n.H13 ? 1 : roundup(z / n.H13)),
      SMO: z < n.H13 ? 0 : roundup(z / n.H13),
      JC: (z === 0 ? 0 : (z < n.H14 ? 1 : roundup(z / n.H14))) + (z < n.H13 ? 0 : roundup(z / n.H13)),
      L1: z / n.H15, L2: z / n.H16,
      BPSA: roundup(a / n.H17), BODY: roundup(a / n.H18), PAINT: roundup(a / n.H19)
    };
  }

  var MP_ROLES = [
    { k: 'SM', p: ['SM'] }, { k: 'CRM', p: ['CRM'] }, { k: 'SA', p: ['SA'] }, { k: 'CRO', p: ['CRO'] }, { k: 'SMO', p: ['SMO'] }, { k: 'DET', p: ['DET'] },
    { k: 'SCM', p: ['SCM'] }, { k: 'QI', p: ['QI'] }, { k: 'JC & TL', p: ['JC', 'TL'] }, { k: 'SPM', p: ['SPM'] },
    { k: 'TECH L1', p: ['Technician'], tP: 'L1 Trained' }, { k: 'TECH L2', p: ['Technician'], tP: 'L2 Trained' },
    { k: 'BSM', p: ['BSM'], bp: 'BSM L-1 Certified' }, { k: 'BPSA', p: ['BPSA'], bp: 'BPSA L-1 Certified' },
    { k: 'BODY TECH', p: ['Body Tech'], bp: 'BL-1 Certified' }, { k: 'PAINT TECH', p: ['Paint Tech'], bp: 'PL-1 Certified' },
    { k: 'WASHING SUPERVISOR', p: ['WS'] }, { k: 'PDI IN-CHARGE', p: ['PDI In Charge'] }
  ];
  function manpowerRows(D, scopePred, divCrit) {
    // mp row: [B code, C region, E div, H profile, P training status, Q L1 training, R L1 cert, X B&P L1, count]
    function divOk(r) { return divCrit === '*' ? isStr(r[2]) : mPrefix(r[2], divCrit.replace('*', '')); }
    var avail = [], trained = [], cert = [];
    MP_ROLES.forEach(function (role) {
      var base = function (r) { return scopePred(r) && divOk(r) && role.p.some(function (p) { return mEq(r[3], p); }) && (!role.tP || mEq(r[4], role.tP)); };
      avail.push(mpCount(D, base));
      if (role.bp) {
        var c = mpCount(D, function (r) { return base(r) && mEq(r[7], role.bp); }); trained.push(c); cert.push(c);
      } else {
        trained.push(mpCount(D, function (r) { return base(r) && mEq(r[5], 'Trained'); }));
        cert.push(mpCount(D, function (r) { return base(r) && mEq(r[6], 'Certified'); }));
      }
    });
    return { avail: avail, trained: trained, cert: cert };
  }
  function pctRow(num, req) { return num.map(function (v, i) { return N(req[i]) === 0 ? '' : Math.min(1, v / req[i]); }); }

  function ctxFor(D, fy, mon, seg) {
    var P = monthNo(D, mon);
    return { L: fy, Q: priorFY(D, fy), P: P, X: seg === 'PV+EV' ? '*' : seg, Y: seg === 'PV' ? '3*' : seg === 'EV' ? '5*' : '*', seg: seg, mon: mon };
  }

  // ======================= DEALERWISE =======================
  function computeDealer(D, sel, bench) {
    // sel: {region, seg, code, fy, mon}
    var A = D._agg || (D._agg = Agg(D));
    var ctx = ctxFor(D, sel.fy, sel.mon, sel.seg);
    var m = masterBy(D, sel.code);
    var T4 = m ? m.code : '';
    ctx.crit = { code: T4 ? T4 : '#none#' };
    ctx.bays = ketBays(D, function (k) { return k.code5.toLowerCase() === T4.toLowerCase(); }, sel.seg);
    var res = { sel: sel, ctx: ctx, master: m };
    var biz = businessSection(D, A, ctx);
    var aliases = m ? [m.a1, m.a2, m.a3] : [];
    var cx = cxSection(D, A, ctx, biz, {
      vasMonth: function (mon) { var s = 0; aliases.forEach(function (al) { if (!blank(al)) s += vasSum(D, function (r) { return mEq(r[0], ctx.L) && mEq(r[1], mon) && mEq(r[4], al); }); }); return s; },
      vasYtd: function () { var s = 0; aliases.forEach(function (al) { if (!blank(al)) s += vasSum(D, function (r) { return mEq(r[0], ctx.L) && isNum(r[2]) && r[2] <= ctx.P && mEq(r[4], al); }); }); return s; },
      retentionMonth: function (mon) { var v = crSum(D, function (r) { return r[2].toLowerCase() === T4.toLowerCase() && mEq(r[0], mon); }); return div(v[0], v[1]); },
      retentionYtd: function () { var ms = D.ytdMonths.slice(0, Math.max(1, ctx.P)).map(lc); var v = crSum(D, function (r) { return r[2].toLowerCase() === T4.toLowerCase() && isStr(r[0]) && ms.indexOf(r[0].toLowerCase()) >= 0; }); return div(v[0], v[1]); }
    });
    var spRows = D.spares.filter(function (r) { return T4 && r.code5.toLowerCase() === T4.toLowerCase(); });
    var spares = sparesSection(D, ctx, biz, cx, spRows, function () { return 1; }, function (mon) { return (m && !blank(m.vas)) ? accSum(D, ctx.L, mon, m.vas) : 0; });
    res.biz = biz; res.cx = cx; res.spares = spares;

    // KPI cards
    var yrl = biz.yrl, yly = biz.yly;
    var k = {};
    k.retail = biz.total.C; k.retailLY = yrl.I; k.retailG = biz.total.D;
    k.sar = m ? sarLookup(D, m.sar, 21) : ''; k.sbe = m ? sarLookup(D, m.sar, 22) : ''; k.roi = m ? sarLookup(D, m.sar, 19) : '';
    k.adarsh = T4 ? adarshScore(D, T4) : '';
    k.safety = m ? safetyBy(D, function (r) { return mEq(r[1], m.label); }) : '';
    k.infra = T4 ? adarshPart(D, T4, 3) : ''; k.process = T4 ? adarshPart(D, T4, 4) : ''; k.hk = T4 ? adarshPart(D, T4, 5) : '';
    k.retention = cx.total.U;
    fillKpiRow2(k, biz, cx, yly, A, ctx);
    res.kpi = k;

    // division summary
    var dwDivs = D.divs.filter(function (dv) { return T4 && dv.code5.toLowerCase() === T4.toLowerCase() && (sel.seg === 'PV+EV' || mEq(dv.seg, sel.seg)); });
    res.divisions = dwDivs.slice(0, 12).map(function (dv) {
      var fg = divisionFigures(D, A, dv.div, ctx.L, ctx.Q, ctx.P); var cy = fg.cy, ly = fg.ly;
      var ket = ketMatchDiv(D, dv.div);
      var isEV = dv.div.charAt(0) === '5';
      var bays = ket ? (isEV ? ket.ag : ket.ad) : null;
      return {
        seg: isEV ? 'EV' : 'PV', div: dv.div,
        E: cy.M, F: growth(cy.M, ly.M), G: cy.N, H: growth(cy.N, ly.N), I: growth(cy.P, ly.P), J: growth(cy.AO, ly.AO),
        K: div(fg.tw.J, fg.tw.J + fg.tw.K), L: div(cy.R, cy.M), M: div(cy.Q, cy.O),
        N: ket ? div(div(cy.M, D.norms.H6 * ctx.P), N(bays)) : '',
        O: div(fg.cm.tot * 1000, cy.O), P: div(psfN(cy), cy.AB), Q: div(cy.AC, cy.AB),
        R: div(cy.W, cy.M), S: div(cy.X, cy.M), T: div(cy.V, cy.N), U: div(cy.Y, cy.N)
      };
    });
    res.divTotal = { E: biz.total.G, F: biz.total.H, G: biz.total.I, H: biz.total.J, I: biz.total.L, J: biz.total.M, K: cx.total.D, L: cx.total.C, M: cx.total.E, N: cx.total.F, O: cx.total.H, P: cx.total.K, Q: cx.total.L, R: biz.total.R, S: biz.total.S, T: biz.total.T, U: biz.total.U };

    // manpower
    var allDw = D.divs.filter(function (dv) { return T4 && dv.code5.toLowerCase() === T4.toLowerCase() && (sel.seg === 'PV+EV' || mEq(dv.seg, sel.seg)); });
    var sums = { SA: 0, CRO: 0, SMO: 0, JC: 0, L1: 0, L2: 0, BPSA: 0, BODY: 0, PAINT: 0 };
    allDw.forEach(function (dv) {
      var mech = A.data({ fy: ctx.L, mle: ctx.P, div: dv.div }).M, bp = A.data({ fy: ctx.L, mle: ctx.P, div: dv.div }).N;
      var nn = staffNorms(D, mech / Math.max(1, ctx.P), bp / Math.max(1, ctx.P)); Object.keys(sums).forEach(function (kk) { sums[kk] += nn[kk]; });
    });
    var codeKet = function (k) { return T4 && k.code5.toLowerCase() === T4.toLowerCase(); };
    var wsBays = ketCount(D, function (k) { return codeKet(k) && (sel.seg === 'EV' ? N(k.ag) > 0 : N(k.ad) > 0); });
    var bsBays = ketCount(D, function (k) { return codeKet(k) && N(k.aj) > 0; });
    var req = [wsBays, wsBays, roundup(sums.SA * D.norms.H7), sums.CRO, sums.SMO, sums.CRO, wsBays, sums.SMO, sums.JC, wsBays, roundup(sums.L1 * D.norms.H8), roundup(sums.L2 * D.norms.H8), bsBays, sums.BPSA, sums.BODY, sums.PAINT, wsBays, T4 ? 1 : 0];
    var mp = manpowerRows(D, function (r) { return T4 && mQPrefix(r[0], T4); }, ctx.Y);
    res.manpower = { roles: MP_ROLES.map(function (r) { return r.k; }), req: req, avail: mp.avail, availP: pctRow(mp.avail, req), trained: mp.trained, trainedP: pctRow(mp.trained, req), cert: mp.cert, certP: pctRow(mp.cert, req) };

    // benchmark
    res.bench = benchmarkFor(D, sel, k, bench);

    // rolling 12 months (Graphs sheet)
    res.roll = rolling12(D, A, ctx, T4);
    return res;
  }

  function fillKpiRow2(k, biz, cx, yly, A, ctx) {
    var bt = biz.total, ct = cx.total;
    k.ov = bt.E; k.ovLY = yly.O; k.ovG = bt.F;
    k.mech = bt.G; k.mechLY = yly.M; k.mechG = bt.H;
    k.bp = bt.I; k.bpLY = yly.N; k.bpG = bt.J;
    k.lab = bt.N; k.labLY = yly.T / 1e5; k.labG = bt.O;
    k.sp = bt.Pv; k.spLY = yly.U / 1e5; k.spG = bt.Q;
    var lyTwo = A.cmp(Object.assign({ fy: ctx.Q, mle: ctx.P, seg: ctx.X }, ctx.crit));
    k.sdd = ct.C; k.sddLY = div(yly.R, yly.M); k.sddD = (isNum(ct.C) && isNum(k.sddLY)) ? (ct.C - k.sddLY) * 100 : '';
    k.rv = ct.E; k.rvLY = div(yly.Q, yly.O); k.rvD = (isNum(ct.E) && isNum(k.rvLY)) ? (ct.E - k.rvLY) * 100 : '';
    k.cptv = ct.H; k.cptvLY = div(lyTwo.tot * 1000, yly.O); k.cptvD = (isNum(ct.H) && isNum(k.cptvLY)) ? ct.H - k.cptvLY : '';
    k.psf = ct.K; k.psfLY = div(psfN(yly), yly.AB); k.psfD = (isNum(ct.K) && isNum(k.psfLY)) ? ct.K - k.psfLY : '';
    k.tb = ct.L; k.tbLY = div(yly.AC, yly.AB); k.tbD = (isNum(ct.L) && isNum(k.tbLY)) ? (ct.L - k.tbLY) * 100 : '';
  }

  // CALC_DW figures for one code (YTD)
  function dwFigures(D, A, code, L, Q, P, X) {
    var f = { code: code, seg: X };
    var cy = A.data(Object.assign({ fy: L, mle: P }, f)), ly = A.data(Object.assign({ fy: Q, mle: P }, f));
    var rc = A.ret(Object.assign({ fy: L, mle: P }, f)), rl = A.ret(Object.assign({ fy: Q, mle: P }, f));
    var cm = A.cmp(Object.assign({ fy: L, mle: P }, f));
    var r = { D: cy.O, E: ly.O, F: cy.M, G: ly.M, H: cy.N, I: ly.N, J: cy.T, K: ly.T, L: cy.U, M: ly.U, N: rc.I, O: rl.I, P: cy.R, Q: cy.Q, R: cy.AB, S: cy.AC, T: psfN(cy), U: cm.tot };
    r.kpi = [growth(r.D, r.E), growth(r.F, r.G), growth(r.H, r.I), growth(r.J, r.K), growth(r.L, r.M), growth(r.N, r.O), div(r.P, r.F), div(r.Q, r.D), div(r.U * 1000, r.D), div(r.T, r.R), div(r.S, r.R)];
    return r;
  }
  var BENCH = [
    { name: 'Overall Inflow Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.D, s.E); } },
    { name: 'Mech Inflow Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.F, s.G); } },
    { name: 'B&P Inflow Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.H, s.I); } },
    { name: 'Labour Revenue Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.J, s.K); } },
    { name: 'Spares Revenue Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.L, s.M); } },
    { name: 'Retail Growth', fmt: 'gpct', mult: 100, lower: false, reg: function (s) { return growth(s.N, s.O); } },
    { name: 'SDD %', fmt: 'pct1', mult: 100, lower: false, reg: function (s) { return div(s.P, s.F); } },
    { name: 'RV %  (lower is better)', fmt: 'pct1', mult: 100, lower: true, reg: function (s) { return div(s.Q, s.D); } },
    { name: 'CPTV  (lower is better)', fmt: 'dec1', mult: 1, lower: true, reg: function (s) { return div(s.U * 1000, s.D); } },
    { name: 'PSF CSI', fmt: 'dec2', mult: 1, lower: false, reg: function (s) { return div(s.T, s.R); } },
    { name: 'Top Box %', fmt: 'pct1', mult: 100, lower: false, reg: function (s) { return div(s.S, s.R); } }
  ];
  // full CALC_DW for a region/seg/fy/month → {codes:[], figs:[], region:[11], counts:[11]}
  function calcDW(D, A, region, seg, fy, P) {
    var L = fy, Q = priorFY(D, fy), X = seg === 'PV+EV' ? '*' : seg;
    var list = dealerList(D, region, seg).slice(0, 120);
    var figs = list.map(function (m) { return dwFigures(D, A, m.code, L, Q, P, X); });
    var s = {}; 'DEFGHIJKLMNOPQRSTU'.split('').forEach(function (c) { s[c] = 0; figs.forEach(function (f) { s[c] += f[c]; }); });
    var region11 = BENCH.map(function (b) { return b.reg(s); });
    return { codes: list.map(function (m) { return m.code; }), figs: figs, region: region11 };
  }
  function rankOf(vals, v, lower) { var c = 0, n = 0; vals.forEach(function (x) { if (isNum(x)) { n++; if (lower ? x < v : x > v) c++; } }); return { rank: c + 1, count: n }; }

  function benchmarkFor(D, sel, k, bench) {
    var A = D._agg || (D._agg = Agg(D));
    var P = monthNo(D, sel.mon);
    var rows;
    if (bench) { // precomputed (dealer login)
      var key = sel.seg + '|' + sel.fy + '|' + P;
      var mm = masterBy(D, sel.code);
      var b = bench.byCode && bench.byCode[sel.code] && bench.byCode[sel.code][key];
      var rg = mm && bench.byRegion && bench.byRegion[mm.region] && bench.byRegion[mm.region][key];
      var own = dwFigures(D, A, sel.code, sel.fy, priorFY(D, sel.fy), P, sel.seg === 'PV+EV' ? '*' : sel.seg).kpi;
      rows = BENCH.map(function (bm, i) {
        var F = b ? own[i] : ''; var H = rg ? rg.v[i] : '';
        var rk = b && b.r[i] ? { rank: b.r[i], count: rg ? rg.n[i] : '' } : null;
        return benchRow(bm, F, H, rk);
      });
    } else {
      var dw = calcDW(D, A, sel.region, sel.seg, sel.fy, P);
      var idx = dw.codes.map(lc).indexOf(lc(sel.code));
      rows = BENCH.map(function (bm, i) {
        var vals = dw.figs.map(function (f) { return f.kpi[i]; });
        var F = idx >= 0 ? vals[idx] : ''; var H = dw.region[i];
        var rk = isNum(F) ? rankOf(vals, F, bm.lower) : null;
        return benchRow(bm, F, H, rk);
      });
    }
    return rows;
  }
  function benchRow(bm, F, H, rk) {
    var J = (F === '' || H === '' || !isNum(F) || !isNum(H)) ? '' : (F - H) * bm.mult;
    var status = J === '' ? '' : ((bm.lower ? -J : J) >= 0 ? 'better' : 'below');
    return { name: bm.name, fmt: bm.fmt, lower: bm.lower, mult: bm.mult, F: isNum(F) ? F : '', H: isNum(H) ? H : '', J: J, rank: (isNum(F) && rk) ? ('#' + rk.rank + '  of  ' + rk.count) : '', status: status };
  }

  // Precompute ranks for dealer logins: for every region × seg × FY × month
  function precomputeBench(D, onProgress) {
    var A = D._agg || (D._agg = Agg(D));
    var regions = D.regions.filter(function (r) { return r !== 'ALL REGIONS'; });
    var out = {}; // region -> {byRegion:{key:{v,n}}, byCode:{code:{key:{r:[]}}}}
    var total = regions.length * D.segments.length * D.fyList.length * 12, done = 0;
    regions.forEach(function (rg) {
      var o = { byRegion: {}, byCode: {} };
      D.segments.forEach(function (seg) {
        D.fyList.forEach(function (fy) {
          for (var P = 1; P <= 12; P++) {
            var key = seg + '|' + fy + '|' + P;
            var dw = calcDW(D, A, rg, seg, fy, P);
            var counts = BENCH.map(function (bm, i) { var n = 0; dw.figs.forEach(function (f) { if (isNum(f.kpi[i])) n++; }); return n; });
            o.byRegion[key] = { v: dw.region.map(function (x) { return isNum(x) ? x : ''; }), n: counts };
            dw.codes.forEach(function (code, ci) {
              var ranks = BENCH.map(function (bm, i) { var v = dw.figs[ci].kpi[i]; if (!isNum(v)) return 0; return rankOf(dw.figs.map(function (f) { return f.kpi[i]; }), v, bm.lower).rank; });
              (o.byCode[code] = o.byCode[code] || {})[key] = { r: ranks };
            });
            done++; if (onProgress && done % 12 === 0) onProgress(done / total);
          }
        });
      });
      out[rg] = o;
    });
    return out;
  }

  function rolling12(D, A, ctx, code) {
    var rows = [];
    var E14 = ctx.P; var Es = []; var e = E14;
    for (var i = 0; i < 12; i++) { Es.unshift(e); e = (e - 1) === 0 ? 12 : e - 1; }
    Es.forEach(function (E) {
      var F = E <= E14 ? ctx.L : ctx.Q; var Dp = priorFY(D, F); var G = D.monthNameOf[E] || MONTHS[E - 1];
      var f = { code: code, seg: ctx.X };
      var cy = A.data(Object.assign({ fy: F, mon: G }, f)), ly = A.data(Object.assign({ fy: Dp, mon: G }, f));
      var cm = A.cmp(Object.assign({ fy: F, mon: G }, f));
      var lab = isStr(F) && F.length >= 7 ? (G.substr(0, 3) + ' ' + (E >= 10 ? F.substr(F.length - 2) : F.substr(2, 2))) : G.substr(0, 3);
      rows.push({ label: lab, mech: cy.M, mechG: growth(cy.M, ly.M), bp: cy.N, bpG: growth(cy.N, ly.N), ov: cy.O, ovG: growth(cy.O, ly.O), share: div(cy.N, cy.O), cmp: cm.tot, cptv: div(cm.tot * 1000, cy.O), lab: cy.T / 1e5, labG: growth(cy.T / 1e5, ly.T / 1e5), sp: cy.U / 1e5, spG: growth(cy.U / 1e5, ly.U / 1e5) });
    });
    return rows;
  }

  // ======================= REGIONAL =======================
  function calcRG(D, A, sel, ctx) {
    var list = dealerList(D, sel.region, sel.seg).slice(0, 120);
    var L = ctx.L, Q = ctx.Q, P = ctx.P, X = ctx.X, N4 = sel.mon;
    var ms = D.ytdMonths.slice(0, Math.max(1, P)).map(lc);
    var rows = list.map(function (m, si) {
      var f = { code: m.code, seg: X };
      var cy = A.data(Object.assign({ fy: L, mle: P }, f)), ly = A.data(Object.assign({ fy: Q, mle: P }, f));
      var tw = A.two(Object.assign({ fy: L, mle: P }, f));
      var rc = A.ret(Object.assign({ fy: L, mle: P }, f)), rl = A.ret(Object.assign({ fy: Q, mle: P }, f));
      var mrc = A.ret(Object.assign({ fy: L, mon: N4 }, f)), mrl = A.ret(Object.assign({ fy: Q, mon: N4 }, f));
      var md = A.data(Object.assign({ fy: L, mon: N4 }, f)); var mtw = A.two(Object.assign({ fy: L, mon: N4 }, f));
      var cm = A.cmp(Object.assign({ fy: L, mle: P }, f)), mcm = A.cmp(Object.assign({ fy: L, mon: N4 }, f));
      var bays = ketBays(D, function (k) { return k.code5.toLowerCase() === m.code.toLowerCase(); }, sel.seg);
      var sar = blank(m.sar) ? '' : sarLookup(D, m.sar, 21), sbe = blank(m.sar) ? '' : sarLookup(D, m.sar, 22), roi = blank(m.sar) ? '' : sarLookup(D, m.sar, 19);
      var ret = crSum(D, function (r) { return r[2].toLowerCase() === m.code.toLowerCase() && isStr(r[0]) && ms.indexOf(r[0].toLowerCase()) >= 0; });
      var o = {
        slot: si + 1, code: m.code, label: m.label,
        mechC: cy.M, mechL: ly.M, bpC: cy.N, bpL: ly.N, ovC: cy.O, ovL: ly.O, fsC: cy.P, fsL: ly.P, oilC: cy.AO, oilL: ly.AO, labC: cy.T, labL: ly.T, spC: cy.U, spL: ly.U,
        sdd: cy.R, rv: cy.Q, swM: cy.W, lwM: cy.X, sbP: cy.V, lbP: cy.Y, surv: cy.AB, tb: cy.AC, twoA: tw.J, twoW: tw.K, retC: rc.I, retL: rl.I,
        m_retC: mrc.I, m_retL: mrl.I, m_ov: md.O, m_lab: md.T, m_sp: md.U, m_ew: mrc.J, m_amc: md.J, m_sdd: md.R, m_mech: md.M, m_twoW: mtw.K, m_twoA: mtw.J,
        psfN: psfN(cy), cmp: cm.tot, m_cmp: mcm.tot, m_csnN: mcm.sat, m_csnD: mcm.nr, bays: bays,
        sar: sar, sbe: sbe, roi: roi, adarsh: adarshScore(D, m.code), safety: safetyBy(D, function (r) { return mQPrefix(r[0], m.code); }),
        infra: adarshPart(D, m.code, 3), process: adarshPart(D, m.code, 4), hk: adarshPart(D, m.code, 5), retnN: ret[0], retnD: ret[1]
      };
      // summary S1..S17
      o.S = [o.mechC, growth(o.mechC, o.mechL), o.bpC, growth(o.bpC, o.bpL), growth(o.fsC, o.fsL), growth(o.oilC, o.oilL), div(o.twoA, o.twoA + o.twoW), div(o.sdd, o.mechC), div(o.rv, o.ovC),
        div(div(o.mechC, D.norms.H6 * P), o.bays), div(o.cmp * 1000, o.ovC), div(o.psfN, o.surv), div(o.tb, o.surv), div(o.swM, o.mechC), div(o.lwM, o.mechC), div(o.sbP, o.bpC), div(o.lbP, o.bpC)];
      o.R = [o.m_retC, o.m_retL, growth(o.m_retC, o.m_retL), o.m_ov, o.m_lab / 1e5, o.m_sp / 1e5, o.m_ew, o.m_amc, o.m_cmp, div(o.m_sdd, o.m_mech), div(o.m_twoW, o.m_twoW + o.m_twoA), div(o.m_csnN, o.m_csnD), o.retC, o.ovC, o.labC / 1e5, o.retL, growth(o.retC, o.retL)];
      o.H = [o.sar, o.sbe, o.roi, o.adarsh, o.safety, o.infra, o.process, o.hk, div(o.retnN, o.retnD), growth(o.ovC, o.ovL), growth(o.labC, o.labL), growth(o.spC, o.spL)];
      o.key = N(o.ovC) + (100 - o.slot) / 10000;
      return o;
    });
    rows.forEach(function (o) { o.rank = rows.filter(function (x) { return x.key > o.key; }).length + 1; });
    var ordered = rows.slice().sort(function (a, b) { return a.rank - b.rank; });
    return { rows: rows, ordered: ordered };
  }
  // CALC_RG column number -> value (for Geo Map KPI selection)
  function rgCol(o, col) {
    // BF=58..BV=74 (S1..S17), BW=75..CM=91 (R1..R17), CN=92..CY=103 (H1..H12)
    if (col >= 58 && col <= 74) return o.S[col - 58];
    if (col >= 75 && col <= 91) return o.R[col - 75];
    if (col >= 92 && col <= 103) return o.H[col - 92];
    return '';
  }

  function computeRegional(D, sel) {
    var A = D._agg || (D._agg = Agg(D));
    var ctx = ctxFor(D, sel.fy, sel.mon, sel.seg);
    var W = sel.region === 'ALL REGIONS' ? '*' : sel.region;
    ctx.crit = { region: W };
    ctx.bays = ketBays(D, function (k) { return mStar(k.region, W); }, sel.seg);
    var res = { sel: sel, ctx: ctx, W: W };
    var biz = businessSection(D, A, ctx);
    var cx = cxSection(D, A, ctx, biz, {
      vasMonth: function (mon) { return vasSum(D, function (r) { return mEq(r[0], ctx.L) && mEq(r[1], mon) && mStar(r[3], W); }); },
      vasYtd: function () { return vasSum(D, function (r) { return mEq(r[0], ctx.L) && isNum(r[2]) && r[2] <= ctx.P && mStar(r[3], W); }); },
      retentionMonth: function (mon) { var v = crSum(D, function (r) { return mEq(r[0], mon) && mStar(r[1], W); }); return div(v[0], v[1]); },
      retentionYtd: function () { var e = 0, f = 0; for (var i = 1; i <= 12; i++) { if (i > ctx.P) continue; var v = crSum(D, function (r) { return mEq(r[0], MONTHS[i - 1]) && mStar(r[1], W); }); e += v[0]; f += v[1]; } return div(e, f); }
    });
    var rOnly = D.master.filter(function (m) { return regionOk(m, sel.region); });
    var rCodes = {}; rOnly.forEach(function (m) { var k2 = m.code.toLowerCase(); rCodes[k2] = (rCodes[k2] || 0) + 1; });
    var spares = sparesSection(D, ctx, biz, cx, D.spares, function (r) { return rCodes[r.code5.toLowerCase()] || 0; }, function (mon) {
      var s = 0; rOnly.forEach(function (m) { if (!blank(m.vas)) s += accSum(D, ctx.L, mon, m.vas); }); return s;
    });
    res.biz = biz; res.cx = cx; res.spares = spares;

    var rg = calcRG(D, A, sel, ctx); res.rg = rg;
    // CALC_DIV
    var divs = D.divs.map(function (dv) { return divRow(D, A, dv, ctx.L, ctx.Q, ctx.P); });
    divs.forEach(function (dr) {
      dr.flag = ((sel.region === 'ALL REGIONS' || mEq(dr.region, sel.region)) && (sel.seg === 'PV+EV' || mEq(dr.seg, sel.seg))) ? 1 : 0;
      if (!dr.flag) { dr.fig = null; return; }
      var fg = divisionFigures(D, A, dr.div, ctx.L, ctx.Q, ctx.P);
      dr.fig = { mechC: fg.cy.M, bpC: fg.cy.N, mechL: fg.ly.M, bpL: fg.ly.N, ovC: fg.cy.O, ovL: fg.ly.O, labC: fg.cy.T, labL: fg.ly.T, spC: fg.cy.U, spL: fg.ly.U, sdd: fg.cy.R, rv: fg.cy.Q, cmp: fg.cm.tot, psfN: psfN(fg.cy), surv: fg.cy.AB, tb: fg.cy.AC, twoA: fg.tw.J, twoW: fg.tw.K };
      dr.bays = dr.ket ? (N(dr.ket.ad) * (dr.seg === 'PV' ? 1 : 0) + N(dr.ket.ag) * (dr.seg === 'EV' ? 1 : 0)) : 0;
      dr.norm = staffNorms(D, dr.fig.mechC / Math.max(1, ctx.P), dr.fig.bpC / Math.max(1, ctx.P));
    });
    res.divs = divs;

    // KPI cards
    var k = {};
    k.retail = biz.total.C; k.retailLY = biz.yrl.I; k.retailG = biz.total.D;
    k.dealers = rg.rows.length;
    k.pvDealers = rOnly.filter(function (m) { return m.pv === 'Y'; }).length; k.evDealers = rOnly.filter(function (m) { return m.ev === 'Y'; }).length;
    k.tasc = ketCount(D, function (kk) { return mStar(kk.region, W) && mEq(kk.cat, 'TASC'); });
    k.dealerWs = ketCount(D, function (kk) { return mStar(kk.region, W) && mEq(kk.cat, 'Dealer'); });
    var act = divs.filter(function (d) { return d.flag && d.fig && d.fig.ovC > 0; });
    k.activeDiv = act.length; k.activePV = act.filter(function (d) { return mEq(d.seg, 'PV'); }).length; k.activeEV = act.filter(function (d) { return mEq(d.seg, 'EV'); }).length;
    var sars = rg.rows.map(function (o) { return o.sar; });
    k.sarLow = sars.filter(function (v) { return isNum(v) && v < 0.6; }).length;
    k.sarMid = sars.filter(function (v) { return isNum(v) && v >= 0.6 && v <= 0.8; }).length;
    k.sarHigh = sars.filter(function (v) { return isNum(v) && v > 0.8; }).length;
    k.safetyAvg = avgNum(rg.rows.map(function (o) { return o.safety; }));
    k.adarshAvg = avgNum(rg.rows.map(function (o) { return o.adarsh; }));
    k.hkAvg = avgNum(rg.rows.map(function (o) { return o.hk; }));
    fillKpiRow2(k, biz, cx, biz.yly, A, ctx);
    res.kpi = k;

    // region totals for dealer-wise summary table
    res.rgTotal = { E: biz.total.G, F: biz.total.H, G: biz.total.I, H: biz.total.J, I: biz.total.L, J: biz.total.M, K: cx.total.D, L: cx.total.C, M: cx.total.E, N: cx.total.F, O: cx.total.H, P: cx.total.K, Q: cx.total.L, R: biz.total.R, S: biz.total.S, T: biz.total.T, U: biz.total.U };
    var Rsum = function (i) { return sumArr(rg.ordered.map(function (o) { return o.R[i]; })); };
    var P = ctx.P;
    var pick = function (arr, k2) { var v = P >= 1 && P <= 12 ? arr[P - 1][k2] : ''; return v; };
    var tE = Rsum(0), tF = Rsum(1), tQ = Rsum(12), tT = Rsum(15);
    var d236 = pick(cx.rows, 'D');
    res.rankTotal = [tE, tF, div(tE, tF) === '' ? '' : tE / tF - 1, Rsum(3), Rsum(4), Rsum(5), Rsum(6), Rsum(7), Rsum(8), pick(cx.rows, 'C'), isNum(d236) ? 1 - d236 : '', pick(cx.rows, 'I'), tQ, Rsum(13), Rsum(14), tT, div(tQ, tT) === '' ? '' : tQ / tT - 1];

    // manpower
    var sums = { SA: 0, CRO: 0, SMO: 0, JC: 0, L1: 0, L2: 0, BPSA: 0, BODY: 0, PAINT: 0 };
    divs.forEach(function (d) { if (d.flag && d.norm) Object.keys(sums).forEach(function (kk) { sums[kk] += d.norm[kk]; }); });
    var regKet = function (kk) { return mStar(kk.region, W); };
    var ws = ketCount(D, function (kk) { return regKet(kk) && (sel.seg === 'EV' ? N(kk.ag) > 0 : N(kk.ad) > 0); });
    var bs = ketCount(D, function (kk) { return regKet(kk) && N(kk.aj) > 0; });
    var req = [ws, ws, roundup(sums.SA * D.norms.H7), sums.CRO, sums.SMO, sums.CRO, ws, sums.SMO, sums.JC, ws, roundup(sums.L1 * D.norms.H8), roundup(sums.L2 * D.norms.H8), bs, sums.BPSA, sums.BODY, sums.PAINT, ws, rg.rows.length];
    var mp = manpowerRows(D, function (r) { return mStar(r[1], W); }, ctx.Y);
    res.manpower = { roles: MP_ROLES.map(function (r) { return r.k; }), req: req, avail: mp.avail, availP: pctRow(mp.avail, req), trained: mp.trained, trainedP: pctRow(mp.trained, req), cert: mp.cert, certP: pctRow(mp.cert, req) };
    return res;
  }

  // ======================= GEO MAP =======================
  function computeGeo(D, sel, kpiName, reg) {
    reg = reg || computeRegional(D, sel);
    var kidx = D.mapKpis.findIndex(function (x) { return x.name === kpiName; }); if (kidx < 0) kidx = 0;
    var kp = D.mapKpis[kidx] || { name: '', dir: 1, type: 'l', col: 101 };
    var bt = reg.biz.total, ct = reg.cx.total;
    var regionVals = [bt.F, bt.H, bt.J, bt.O, bt.Q, ct.C, ct.E, ct.H, ct.K, ct.L, ct.F, ct.D];
    var J1 = isNum(regionVals[kidx]) ? regionVals[kidx] : '';
    var band = D.norms.H9;
    function status(v) { if (v === '' || !isNum(v) || J1 === '') return 'N'; var d = (v - J1) * kp.dir; if (d >= 0) return 'G'; if (d > -(kp.type === 'g' ? band : band * Math.abs(J1))) return 'A'; return 'R'; }
    var states = D.geo.states.map(function (st) {
      var s = { ovC: 0, ovL: 0, mechC: 0, mechL: 0, bpC: 0, bpL: 0, labC: 0, labL: 0, spC: 0, spL: 0, sdd: 0, rv: 0, cmp: 0, psfN: 0, surv: 0, tb: 0, twoA: 0, twoW: 0, bays: 0 };
      reg.divs.forEach(function (d) { if (d.flag && d.fig && mEq(d.state, st)) { Object.keys(s).forEach(function (kk) { if (kk === 'bays') s.bays += d.bays; else s[kk] += d.fig[kk]; }); } });
      var kpis = [growth(s.ovC, s.ovL), growth(s.mechC, s.mechL), growth(s.bpC, s.bpL), growth(s.labC, s.labL), growth(s.spC, s.spL), div(s.sdd, s.mechC), div(s.rv, s.ovC), div(s.cmp * 1000, s.ovC), div(s.psfN, s.surv), div(s.tb, s.surv), div(div(s.mechC, D.norms.H6 * reg.ctx.P), s.bays), div(s.twoA, s.twoA + s.twoW)];
      var dealers = D.master.filter(function (m) { return mEq(m.state, st) && regionOk(m, sel.region) && segOk(m, sel.seg); }).length;
      var wshops = ketCount(D, function (kk) { return mEq(kk.state, st) && mStar(kk.region, reg.W); });
      var val = kpis[kidx];
      return { state: st, dealers: dealers, workshops: wshops, ov: s.ovC, ovG: kpis[0], lab: s.labC / 1e5, sp: s.spC / 1e5, sdd: kpis[5], cptv: kpis[7], psf: kpis[8], value: isNum(val) ? val : '', status: status(val) };
    });
    var rgBy = {}; reg.rg.rows.forEach(function (o) { rgBy[o.code.toLowerCase()] = o; });
    var shops = [];
    D.ket.forEach(function (kk) {
      if (kk.row > 205) return;
      if (kk.code5 === '' || !isNum(kk.lat)) return;
      if (!(sel.region === 'ALL REGIONS' || mEq(kk.region, sel.region))) return;
      var o = rgBy[kk.code5.toLowerCase()];
      var v = o ? rgCol(o, kp.col) : ''; v = isNum(v) ? v : '';
      shops.push({ name: kk.name, city: kk.city, state: kk.state, code: kk.code5, type: kk.cat || '', lat: kk.lat, lon: kk.lon, value: v, status: status(v) });
    });
    var counts = { G: 0, A: 0, R: 0, N: 0 }; shops.forEach(function (s) { counts[s.status]++; });
    var ranked = reg.rg.rows.map(function (o) { var v = rgCol(o, kp.col); return { label: o.label, value: isNum(v) ? v : '', adj: isNum(v) ? v * kp.dir - o.slot / 1e9 : null }; }).filter(function (x) { return x.adj !== null; });
    var top = ranked.slice().sort(function (a, b) { return b.adj - a.adj; }).slice(0, 5);
    var bottom = ranked.slice().sort(function (a, b) { return a.adj - b.adj; }).slice(0, 5);
    var regionRow = { dealers: reg.rg.rows.length, workshops: ketCount(D, function (kk) { return mStar(kk.region, reg.W); }) + (reg.W === '*' ? D.ketHeaderRegionText : 0), ov: bt.E, ovG: bt.F, lab: bt.N, sp: bt.Pv, sdd: ct.C, cptv: ct.H, psf: ct.K, value: J1 };
    return { kpi: kp, kpiIndex: kidx, regionValue: J1, band: band, states: states, regionRow: regionRow, shops: shops, counts: counts, top: top, bottom: bottom, shapes: D.geo.shapes, labels: D.geo.labels };
  }

  // ======================= SCOPING (what each login may receive) =======================
  function subsetForCodes(D, codes, bench) {
    var set = {}; codes.forEach(function (c) { set[c.toLowerCase()] = 1; });
    var ms = D.master.filter(function (m) { return set[m.code.toLowerCase()]; });
    var divs = D.divs.filter(function (d) { return set[d.code5.toLowerCase()]; });
    var divSet = {}; divs.forEach(function (d) { divSet[d.div.toLowerCase()] = 1; });
    function codeHit(v) { if (!isStr(v)) return false; var l = v.toLowerCase(); for (var c in set) if (l.indexOf(c) === 0) return true; return false; }
    function qHit(v) { if (!isStr(v)) return false; var l = v.toLowerCase(); for (var c in set) if (l.substr(1, c.length) === c) return true; return false; }
    var aliasSet = {}, vasSet = {}, sarSet = {}, labelSet = {};
    ms.forEach(function (m) { [m.a1, m.a2, m.a3].forEach(function (a) { if (!blank(a)) aliasSet[a.toLowerCase()] = 1; }); if (!blank(m.vas)) vasSet[m.vas.toLowerCase()] = 1; if (!blank(m.sar)) sarSet[m.sar.toLowerCase()] = 1; labelSet[m.label.toLowerCase()] = 1; });
    var S = {
      v: D.v, meta: D.meta, months: D.months, fyPrior: D.fyPrior, fyList: D.fyList, monthOrder: D.monthOrder, monthNameOf: D.monthNameOf, ytdMonths: D.ytdMonths,
      segments: D.segments, regions: D.regions, norms: D.norms, mapKpis: [], dataCols: D.dataCols, master: ms, divs: divs,
      data: D.data.filter(function (r) { return codeHit(r[6]) || (isStr(r[4]) && divSet[r[4].toLowerCase()]); }),
      ret: D.ret.filter(function (r) { return codeHit(r[5]); }),
      two: D.two.filter(function (r) { return codeHit(r[6]) || (isStr(r[4]) && divSet[r[4].toLowerCase()]); }),
      cmp: D.cmp.filter(function (r) { return codeHit(r[6]) || (isStr(r[4]) && divSet[r[4].toLowerCase()]); }),
      cr: D.cr.filter(function (r) { return set[String(r[2]).toLowerCase()]; }),
      vas: D.vas.filter(function (r) { return isStr(r[4]) && aliasSet[r[4].toLowerCase()]; }),
      acc: D.acc.filter(function (r) { return isStr(r[2]) && vasSet[r[2].toLowerCase()]; }),
      spares: D.spares.filter(function (r) { return set[r.code5.toLowerCase()]; }), sparesErrCols: D.sparesErrCols || [],
      sar: D.sar.filter(function (r) { return sarSet[r[0].toLowerCase()]; }),
      adarsh: D.adarsh.filter(function (r) { return qHit(r[0]); }),
      safety: D.safety.filter(function (r) { return (isStr(r[1]) && labelSet[r[1].toLowerCase()]) || qHit(r[0]); }),
      ket: D.ket.filter(function (k) { return set[k.code5.toLowerCase()] || (isStr(k.div) && divSet[k.div.toLowerCase()]); }),
      mp: D.mp.filter(function (r) { return qHit(r[0]); }),
      geo: { shapes: [], labels: [], states: [] }, ketHeaderRegionText: 0
    };
    if (bench) {
      S.bench = { byCode: {}, byRegion: {} };
      ms.forEach(function (m) {
        var rb = bench[m.region]; if (!rb) return;
        if (rb.byCode[m.code]) S.bench.byCode[m.code] = rb.byCode[m.code];
        S.bench.byRegion[m.region] = rb.byRegion;
      });
    }
    return S;
  }
  function subsetForRegion(D, region) {
    var codes = D.master.filter(function (m) { return mEq(m.region, region); }).map(function (m) { return m.code; });
    var S = subsetForCodes(D, codes, null);
    // add every raw row tagged with that region (Regional view sums by raw Region column)
    function addRows(tbl, regIdx) { var have = new Set(S[tbl]); D[tbl].forEach(function (r) { if (!have.has(r) && mEq(r[regIdx], region)) S[tbl].push(r); }); }
    addRows('data', 3); addRows('ret', 3); addRows('two', 3); addRows('cmp', 3);
    var haveCr = new Set(S.cr); D.cr.forEach(function (r) { if (!haveCr.has(r) && mEq(r[1], region)) S.cr.push(r); });
    var haveV = new Set(S.vas); D.vas.forEach(function (r) { if (!haveV.has(r) && mEq(r[3], region)) S.vas.push(r); });
    var haveK = new Set(S.ket); D.ket.forEach(function (k) { if (!haveK.has(k) && mEq(k.region, region)) S.ket.push(k); });
    var haveM = new Set(S.mp); D.mp.forEach(function (r) { if (!haveM.has(r) && mEq(r[1], region)) S.mp.push(r); });
    S.regions = ['ALL REGIONS', region].filter(function (r) { return D.regions.indexOf(r) >= 0 || r === region; });
    S.mapKpis = D.mapKpis; S.geo = D.geo; S.ketHeaderRegionText = 0;
    // keep the region's own divisions (all, for CALC_DIV)
    return S;
  }
  // merge several code subsets (a dealer group) into one dataset
  function mergeSubsets(list) {
    if (list.length === 1) return list[0];
    var M = Object.assign({}, list[0]);
    ['master', 'divs', 'data', 'ret', 'two', 'cmp', 'cr', 'vas', 'acc', 'spares', 'sar', 'adarsh', 'safety', 'ket', 'mp'].forEach(function (k) {
      var seen = new Set(), out = [];
      list.forEach(function (S) { (S[k] || []).forEach(function (r) { var id = JSON.stringify(r); if (!seen.has(id)) { seen.add(id); out.push(r); } }); });
      M[k] = out;
    });
    M.bench = { byCode: {}, byRegion: {} };
    list.forEach(function (S) { if (S.bench) { Object.assign(M.bench.byCode, S.bench.byCode); Object.assign(M.bench.byRegion, S.bench.byRegion); } });
    return M;
  }
  function prepare(D) { delete D._agg; finalizeMaster(D); return D; }

  var api = {
    MONTHS: MONTHS, BENCH: BENCH, MP_ROLES: MP_ROLES,
    parseWorkbook: parseWorkbook, prepare: prepare,
    computeDealer: computeDealer, computeRegional: computeRegional, computeGeo: computeGeo,
    precomputeBench: precomputeBench, subsetForCodes: subsetForCodes, subsetForRegion: subsetForRegion, mergeSubsets: mergeSubsets,
    dealerList: dealerList, masterBy: masterBy, monthNo: monthNo, priorFY: priorFY, isNum: isNum
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Engine = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
