'use strict';
const $ = id => document.getElementById(id);
const VAULT = 'pwmanager.vault', DIRTY = 'pwmanager.unbacked', SYNC = 'pwmanager.sync';
const ITER = 600000, MIN_MP = 12, IDLE_MS = 5 * 60e3, CLIP_MS = 30e3;
const te = new TextEncoder(), td = new TextDecoder();

/* ---------- 暗号 ---------- */
const b64 = u8 => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));
const aad = e => te.encode(JSON.stringify(['pwmanager', e.version, e.iterations, e.salt]));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', te.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(value, k) {
  const e = { format: 'pwmanager', version: 1, iterations: k.iterations, salt: b64(k.salt) };
  const iv = rand(12); // 保存のたびに新しい値を使う
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(e) }, k.key, te.encode(JSON.stringify(value)));
  return JSON.stringify({ ...e, iv: b64(iv), data: b64(new Uint8Array(ct)) });
}
function parseVault(text) {
  const e = JSON.parse(text);
  if (e.format !== 'pwmanager' || e.version !== 1 || !Number.isInteger(e.iterations) || e.iterations < 100000 || e.iterations > 1e7
    || ![e.salt, e.iv, e.data].every(x => typeof x === 'string')) throw new Error('format');
  return e;
}
async function unsealWith(text, k) {
  const e = parseVault(text);
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv), additionalData: aad(e) }, k.key, unb64(e.data))));
}
// 最初の試作版は項目の配列だけを保存していた
const asVault = v => Array.isArray(v) ? { entries: v, deleted: {} } : v;
async function unseal(text, password) {
  const e = parseVault(text), salt = unb64(e.salt);
  const k = { key: await deriveKey(password, salt, e.iterations), salt, iterations: e.iterations };
  return { vault: asVault(await unsealWith(text, k)), k };
}
async function newKey(password) {
  const salt = rand(16);
  return { key: await deriveKey(password, salt, ITER), salt, iterations: ITER };
}

/* ---------- 生成 ---------- */
function randInt(n) { // 偏りをなくすため、端数の範囲は捨てて引き直す
  const lim = Math.floor(2 ** 32 / n) * n, a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= lim);
  return a[0] % n;
}
function generate(len, o) {
  let sets = [o.lower && 'abcdefghijklmnopqrstuvwxyz', o.upper && 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', o.digit && '0123456789', o.sym && '!@#$%^&*-_=+?'].filter(Boolean);
  if (o.noAmb) sets = sets.map(s => s.replace(/[0O1lI]/g, ''));
  if (!sets.length) return '';
  const all = sets.join('');
  for (;;) { // 選んだ種類がすべて入るまで全体を引き直す
    let p = ''; for (let i = 0; i < len; i++) p += all[randInt(all.length)];
    if (sets.every(s => [...p].some(c => s.includes(c)))) return p;
  }
}

/* ---------- 状態 ---------- */
let st = null;       // { vault:{entries,deleted}, k, raw, sync } 開いている間だけ存在する
let pending = null;  // 復元しようとしているバックアップの中身
let editing = null, genTarget = false, lastActive = 0, clipDue = 0, toastT;

function toast(m) { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 5000); }

// 書き込みは1つずつ順番に行う。同期と編集が重なっても、どちらの変更も失わない。
let queue = Promise.resolve();
function update(change, newK) {
  const s = st;
  const job = queue.then(async () => {
    const gone = () => { if (st !== s) throw new Error('ロックされたため保存できませんでした'); };
    gone();
    const vault = change(s.vault), k = newK ?? s.k;
    if (vault === s.vault && k === s.k) return;
    const raw = await seal(vault, k), sync = s.sync && k !== s.k ? await seal(s.sync, k) : null;
    gone();
    if (localStorage.getItem(VAULT) !== s.raw) { lock(); throw new Error('別のタブで変更されました'); }
    localStorage.setItem(DIRTY, '1'); localStorage.setItem(VAULT, raw);
    if (sync) localStorage.setItem(SYNC, sync);
    Object.assign(s, { vault, k, raw }); render();
  });
  queue = job.catch(() => {});
  return job;
}

/* ---------- 同期 ---------- */
// 項目ごとに新しい方を残す。削除も時刻つきで記録し、別の端末から復活しないようにする。
function merge(a, b) {
  const deleted = { ...a.deleted }, by = new Map(a.entries.map(e => [e.id, e]));
  for (const [id, t] of Object.entries(b.deleted)) if (!(deleted[id] >= t)) deleted[id] = t;
  for (const e of b.entries) { const x = by.get(e.id); if (!x || e.updated > x.updated || (e.updated === x.updated && JSON.stringify(e) > JSON.stringify(x))) by.set(e.id, e); }
  return { entries: [...by.values()].filter(e => !(deleted[e.id] >= e.updated)), deleted };
}
const canon = v => JSON.stringify([[...v.entries].sort((a, b) => a.id < b.id ? -1 : 1).map(e => Object.entries(e).sort()), Object.entries(v.deleted).sort()]);
const same = (a, b) => canon(a) === canon(b);
const stamp = old => { const n = new Date().toISOString(); return old && n <= old ? new Date(Date.parse(old) + 1).toISOString() : n; };

class SyncError extends Error {}
async function gh(sync, path, init = {}) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${sync.repo}${path}`, { ...init, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + sync.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  } catch { throw new SyncError('GitHubにつながりません'); }
  if (r.status === 401) throw new SyncError('トークンが無効か、期限切れです。「設定」で同期をやめて、新しいトークンでつなぎ直してください');
  if (r.status === 403 || r.status === 429) throw new SyncError('GitHubに拒否されました。トークンの権限（Contents: Read and write）を確かめるか、しばらく待ってください');
  return r;
}
async function pull(sync) {
  const r = await gh(sync, '/contents/vault.json');
  if (r.status === 404) return null;
  if (!r.ok) throw new SyncError('GitHubのエラー ' + r.status);
  const j = await r.json();
  if (j.encoding !== 'base64') throw new SyncError('データが大きすぎて同期できません');
  return { sha: j.sha, raw: td.decode(unb64(j.content.replace(/\s/g, ''))) };
}
async function push(sync, raw, sha) { // 他の端末が先に書いていたら false
  const r = await gh(sync, '/contents/vault.json', { method: 'PUT', body: JSON.stringify({ message: 'update', content: b64(te.encode(raw)), ...(sha && { sha }) }) });
  if (r.status === 409 || r.status === 422) return false;
  if (r.status === 404) throw new SyncError('リポジトリが見つからないか、トークンに書き込み権限がありません');
  if (!r.ok) throw new SyncError('GitHubのエラー ' + r.status);
  return true;
}
const sameKey = (raw, k) => { const e = parseVault(raw); return e.salt === b64(k.salt) && e.iterations === k.iterations; };

// 1回分の同期。newPw を渡すと、全体を新しいマスターパスワードで暗号化し直す。
async function syncOnce(newPw) {
  const s = st, sync = s.sync, nk = newPw ? await newKey(newPw) : null;
  for (let i = 0; i < 4; i++) {
    const remote = await pull(sync);
    if (st !== s) return;
    if (remote) {
      if (!sameKey(remote.raw, s.k)) { s.needPw = true; throw new SyncError('別の端末でマスターパスワードが変わりました。「設定」で新しいマスターパスワードを入力してください'); }
      const rv = asVault(await unsealWith(remote.raw, s.k));
      if (st !== s) return;
      await update(v => { const m = merge(v, rv); return same(m, v) ? v : m; });
      if (!nk && same(s.vault, rv)) return;
    }
    const sent = s.vault;
    if (!await push(sync, await seal(sent, nk ?? s.k), remote?.sha)) continue;
    if (st !== s) return;
    if (nk) await update(v => v, nk);
    if (s.vault !== sent) continue; // 送信中に編集された分をもう一度送る
    return;
  }
  throw new SyncError('ほかの端末と更新が重なりました。もう一度試してください');
}
let syncing = null, syncT;
function runSync(newPw) {
  if (!st?.sync) return Promise.resolve();
  if (syncing) return newPw ? syncing.catch(() => {}).then(() => runSync(newPw)) : (syncing.again = true, syncing);
  const s = st; setSync('同期しています…');
  const p = syncing = (async () => {
    try {
      await syncOnce(newPw); s.needPw = false;
      if (st === s && s.sync) { localStorage.removeItem(DIRTY); render(); setSync('同期済み ' + new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })); }
    } catch (e) {
      if (st === s) setSync((e instanceof SyncError ? e.message : '同期できませんでした: ' + e.message) + '。変更はこの端末に保存されています。');
      throw e;
    } finally { syncing = null; if (p.again && st === s) syncSoon(); }
  })();
  return p;
}
const syncSoon = (ms = 800) => { clearTimeout(syncT); if (st?.sync) syncT = setTimeout(() => runSync().catch(() => {}), ms); };
const setSync = m => $('syncText').textContent = m;
$('syncNow').onclick = () => runSync().catch(() => {});
addEventListener('online', () => syncSoon(0));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { tick(); syncSoon(0); } });

async function connect() {
  const s = st, sync = { repo: $('syRepo').value.trim(), token: $('syToken').value.trim() };
  if (!/^[\w.-]+\/[\w.-]+$/.test(sync.repo)) throw new SyncError('リポジトリは「ユーザー名/リポジトリ名」の形で入力してください');
  const r = await gh(sync, '');
  if (!r.ok) throw new SyncError('リポジトリが見つからないか、トークンの対象に入っていません');
  if ((await r.json()).private !== true) throw new SyncError('公開リポジトリには保存できません。非公開にしてください');
  const remote = await pull(sync);
  if (remote && !sameKey(remote.raw, s.k)) {
    // もう一方の端末と同じ鍵にそろえる
    if (!$('syPw').value) { $('syPwWrap').hidden = false; $('syPw').focus(); throw new SyncError('GitHubに保存済みのデータがあります。そのマスターパスワードを入力してください。以後はこの端末でもそれを使います'); }
    const u = await unseal(remote.raw, $('syPw').value);
    if (st !== s) return;
    await update(v => merge(v, u.vault), u.k);
  }
  const sealed = await seal(sync, s.k);
  if (st !== s) return;
  localStorage.setItem(SYNC, sealed); s.sync = sync; s.needPw = false;
  await runSync();
}

/* ---------- 入口の画面 ---------- */
function showGate() {
  const mode = pending ? 'restore' : localStorage.getItem(VAULT) ? 'open' : 'new';
  $('gate').dataset.mode = mode;
  $('gateTitle').textContent = { restore: 'バックアップから復元', open: 'パスワード管理', new: 'マスターパスワードを決める' }[mode];
  $('gateLead').textContent = {
    restore: 'バックアップを保存した時点のマスターパスワードを入力してください。' + (localStorage.getItem(VAULT) ? '今の内容はバックアップの内容に置き換わります。置き換える前に、今の内容も暗号化ファイルとして保存します。同期は解除されます。' : ''),
    open: 'マスターパスワードを入力してください。',
    new: '保存した内容を開くための、ただ一つのパスワードです（12文字以上）。忘れると誰にも復元できません。紙に書いて安全な場所に保管してください。' }[mode];
  $('gateGo').textContent = { restore: '復元する', open: '開く', new: 'はじめる' }[mode];
  $('mp2Wrap').hidden = mode !== 'new'; $('gateCancel').hidden = mode !== 'restore'; $('gateImport').hidden = mode === 'restore'; $('gateHint').hidden = mode !== 'new';
  $('mp').value = $('mp2').value = ''; $('gateErr').textContent = '';
  $('app').hidden = true; $('gate').hidden = false; $('mp').focus();
}
async function enter(vault, k, raw) {
  let sync = null;
  try { sync = await unsealWith(localStorage.getItem(SYNC), k); } catch { localStorage.removeItem(SYNC); }
  st = { vault, k, raw, sync }; pending = null; lastActive = Date.now();
  $('mp').value = $('mp2').value = ''; $('gate').hidden = true; $('app').hidden = false; $('q').value = ''; setSync(''); render(); syncSoon(0);
}
function lock() {
  st = null; editing = null; pending = null;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  document.querySelectorAll('dialog input:not([type=checkbox]):not([type=range]),dialog textarea,#q').forEach(i => i.value = '');
  $('genOut').textContent = ''; $('list').replaceChildren(); showGate();
}
$('gate').onsubmit = async ev => {
  ev.preventDefault();
  const mode = $('gate').dataset.mode, pw = $('mp').value, err = m => $('gateErr').textContent = m;
  if (mode === 'new') {
    if (pw.length < MIN_MP) return err(`${MIN_MP}文字以上にしてください。`);
    if (pw !== $('mp2').value) return err('2つの入力が一致しません。');
  }
  $('gateGo').disabled = true; err('確認しています…');
  try {
    if (mode === 'new') {
      const k = await newKey(pw), vault = { entries: [], deleted: {} }, raw = await seal(vault, k);
      if (localStorage.getItem(VAULT)) { showGate(); return; } // 別タブで先に作られた
      localStorage.setItem(VAULT, raw); await enter(vault, k, raw);
    } else {
      const raw = mode === 'restore' ? pending : localStorage.getItem(VAULT);
      const r = await unseal(raw, pw);
      if (mode === 'restore') {
        const old = localStorage.getItem(VAULT);
        if (old && old !== raw && !await download(old, '復元前')) throw new Error('今の内容を保存しなかったため、復元をやめました');
        localStorage.removeItem(SYNC);
        localStorage.setItem(VAULT, raw); localStorage.removeItem(DIRTY);
      }
      await enter(r.vault, r.k, raw);
    }
  } catch (e) {
    err(e.name === 'OperationError' ? 'マスターパスワードが違うか、データが壊れています。' : '処理できませんでした: ' + e.message);
    $('mp').select();
  } finally { $('gateGo').disabled = false; }
};
$('gateCancel').onclick = () => { pending = null; showGate(); };
$('gateImport').onclick = $('setImport').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = ''; if (!f) return;
  const text = await f.text();
  try { parseVault(text); } catch { return toast('このアプリのバックアップファイルではありません。'); }
  if (st) lock();
  pending = text; showGate();
};

/* ---------- 一覧 ---------- */
const btn = (t, f, label) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; if (label) b.setAttribute('aria-label', label); return b; };
function render() {
  const q = $('q').value.trim().toLowerCase();
  const hit = st.vault.entries.filter(e => [e.title, e.user, e.url, e.note].some(x => x.toLowerCase().includes(q))).sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  $('list').replaceChildren(...hit.map(e => {
    const li = document.createElement('li'), who = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span');
    who.className = 'who'; b.textContent = e.title; s.className = 'sub'; s.textContent = e.user; who.append(b, s); li.append(who);
    if (/^https?:\/\//i.test(e.url)) li.append(btn('サイト', () => window.open(e.url, '_blank', 'noopener,noreferrer'), e.title + 'のサイトを開く'));
    if (e.user) li.append(btn('ID', () => copy(e.user, false), e.title + 'のIDをコピー'));
    if (e.pass) li.append(btn('パスワード', () => copy(e.pass, true), e.title + 'のパスワードをコピー'));
    li.append(btn('編集', () => openEdit(e), e.title + 'を編集'));
    return li;
  }));
  $('list').hidden = !hit.length; $('empty').hidden = !!hit.length;
  $('empty').textContent = st.vault.entries.length ? '一致するものがありません。' : '「追加」から最初のパスワードを登録してください。';
  $('backupNote').hidden = !!st.sync || !localStorage.getItem(DIRTY); $('syncLine').hidden = !st.sync;
  $('syncOn').hidden = !st.sync || !!st.needPw; $('syncForm').hidden = !!st.sync && !st.needPw; $('syncInfo').textContent = st.sync ? st.sync.repo + ' と同期しています。' : '';
}
$('q').oninput = render;

async function copy(text, secret) {
  clipDue = secret ? Date.now() + CLIP_MS : 0; clipTap = false;
  try { await navigator.clipboard.writeText(text); } catch { return toast('コピーできませんでした。'); }
  toast(secret ? 'コピーしました。30秒たつと、この画面に戻って操作したときまでに消します。' : 'コピーしました。');
}
let clipTap = false;  // iPhone は操作の瞬間しか消去を許可しないので、次のタップを待つ
async function clearClip() {
  clipDue = 0;
  try { await navigator.clipboard.writeText(''); clipTap = false; toast('クリップボードを消しました。'); } catch { if (!clipDue) clipTap = true; }
}
async function tick() {
  if (st && Date.now() - lastActive > IDLE_MS) lock();
  if (clipDue && Date.now() > clipDue && document.hasFocus()) await clearClip(); // 画面が前面にないと許可されない
}
document.addEventListener('click', () => { if (clipTap) clearClip(); });
setInterval(tick, 1000); addEventListener('focus', tick);
// 放置後の最初の操作で時計が戻らないよう、期限を先に確かめる
for (const t of ['pointerdown', 'keydown', 'input', 'wheel']) addEventListener(t, () => { if (st && Date.now() - lastActive > IDLE_MS) lock(); lastActive = Date.now(); }, { capture: true, passive: true });
addEventListener('storage', e => { if (e.key === VAULT || e.key === null) { if (st && localStorage.getItem(VAULT) !== st.raw) { lock(); toast('別のタブで変更されたためロックしました。'); } else if (!st && !pending) showGate(); } });

/* ---------- 編集 ---------- */
function openEdit(e) {
  editing = e; $('editTitle').textContent = e ? '編集' : '追加';
  $('fTitle').value = e?.title ?? ''; $('fUser').value = e?.user ?? ''; $('fPass').value = e?.pass ?? ''; $('fUrl').value = e?.url ?? ''; $('fNote').value = e?.note ?? '';
  showPass(false); $('del').hidden = !e; $('del').textContent = '削除'; $('editErr').textContent = ''; $('editDlg').showModal();
}
const showPass = on => { $('fPass').type = on ? 'text' : 'password'; $('fShow').textContent = on ? '隠す' : '表示'; };
$('fShow').onclick = () => showPass($('fPass').type === 'password');
$('add').onclick = () => openEdit(null);
async function commit(change, msg) {
  try { await update(change); syncSoon(); $('editDlg').close(); toast(msg); }
  catch (e) { st ? $('editErr').textContent = '保存できませんでした: ' + e.message : toast(e.message + '。'); }
}
$('editForm').onsubmit = ev => {
  ev.preventDefault();
  const e = { id: editing?.id ?? crypto.randomUUID(), title: $('fTitle').value.trim(), user: $('fUser').value.trim(), pass: $('fPass').value, url: $('fUrl').value.trim(), note: $('fNote').value, updated: stamp(editing?.updated) };
  if (!e.title) return $('editErr').textContent = 'サービス名を入力してください。';
  commit(v => ({ ...v, entries: [...v.entries.filter(x => x.id !== e.id), e] }), '保存しました。');
};
$('del').onclick = () => {
  if ($('del').textContent === '削除') return $('del').textContent = '本当に削除する';
  const { id, updated } = editing;
  commit(v => ({ entries: v.entries.filter(x => x.id !== id), deleted: { ...v.deleted, [id]: stamp(updated) } }), '削除しました。');
};
$('editDlg').onclose = () => document.querySelectorAll('#editForm input,#editForm textarea').forEach(i => i.value = '');

/* ---------- 生成画面 ---------- */
function regen() {
  $('genLenV').textContent = $('genLen').value;
  const p = generate(+$('genLen').value, { lower: $('gLower').checked, upper: $('gUpper').checked, digit: $('gDigit').checked, sym: $('gSym').checked, noAmb: $('gAmb').checked });
  $('genOut').textContent = p || '文字の種類を1つ以上選んでください。'; $('genCopy').disabled = $('genUse').disabled = !p;
}
function openGen(forEdit) { genTarget = forEdit; $('genUse').hidden = !forEdit; regen(); $('genDlg').showModal(); }
$('openGen').onclick = () => openGen(false); $('fGen').onclick = () => openGen(true);
$('genAgain').onclick = regen; $('genDlg').querySelectorAll('input').forEach(i => i.oninput = regen);
$('genCopy').onclick = () => copy($('genOut').textContent, true);
$('genUse').onclick = () => { $('fPass').value = $('genOut').textContent; showPass(true); $('genDlg').close(); };
$('genDlg').onclose = () => $('genOut').textContent = '';

/* ---------- 設定 ---------- */
async function download(raw, tag = '') { // 利用者がやめたら false
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const name = `パスワード管理_${tag ? tag + '_' : ''}${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.json`;
  const file = new File([raw], name, { type: 'application/json' });
  if (navigator.maxTouchPoints > 1 && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3); return true;
}
async function backup() {
  const raw = st.raw;
  if (!await download(raw)) return;
  if (st?.raw === raw) { localStorage.removeItem(DIRTY); render(); }
  toast('バックアップを書き出しました。保存されたか確認してください。');
}
$('noteBackup').onclick = $('setBackup').onclick = backup;
const owner = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : '';
$('tokenLink').href = 'https://github.com/settings/personal-access-tokens/new?name=password-manager&contents=write&expires_in=366' + (owner && '&target_name=' + owner);
$('syncForm').onsubmit = async ev => {
  ev.preventDefault(); $('syGo').disabled = true; $('syErr').textContent = 'つないでいます…';
  try { await connect(); $('syErr').textContent = ''; if (st) { $('setDlg').close(); toast('同期を始めました。'); } }
  catch (e) { $('syErr').textContent = (e.name === 'OperationError' ? 'マスターパスワードが違います' : e.message) + '。'; if (st?.sync) render(); }
  finally { $('syGo').disabled = false; }
};
$('syncOff').onclick = () => { clearTimeout(syncT); localStorage.removeItem(SYNC); st.sync = null; render(); $('syRepo').value = owner && owner + '/password-vault'; };
$('openSet').onclick = () => { render(); $('syRepo').value = st.sync?.repo ?? (owner && owner + '/password-vault'); $('syToken').value = st.sync?.token ?? ''; $('syPwWrap').hidden = !st.needPw; $('syErr').textContent = ''; $('chErr').textContent = ''; $('setDlg').showModal(); };
$('setDlg').onclose = () => { $('chForm').reset(); $('syncForm').reset(); };
$('chForm').onsubmit = async ev => {
  ev.preventDefault();
  const err = m => $('chErr').textContent = m, a = $('ch0').value, b = $('ch1').value;
  if (b.length < MIN_MP) return err(`新しいマスターパスワードは${MIN_MP}文字以上にしてください。`);
  if (b !== $('ch2').value) return err('新しいマスターパスワードが一致しません。');
  $('chGo').disabled = true; err('変更しています…');
  try {
    await unseal(st.raw, a);
    if (!st) return;
    // 同期中は、GitHub側の書き換えに成功してからこの端末を切り替える
    if (st.sync) await runSync(b); else await update(v => v, await newKey(b));
    if (!st) return;
    $('setDlg').close(); toast('マスターパスワードを変更しました。');
  } catch (e) { err(e.name === 'OperationError' ? '今のマスターパスワードが違います。' : '変更できませんでした: ' + e.message); }
  finally { $('chGo').disabled = false; }
};
$('lock').onclick = lock;
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

/* ---------- 起動 ---------- */
let ok = false;
try { localStorage.setItem('pwmanager.test', '1'); localStorage.removeItem('pwmanager.test'); ok = !!crypto.subtle; } catch {}
if (ok) showGate(); else $('unsupported').hidden = false;
if ('serviceWorker' in navigator && isSecureContext && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
