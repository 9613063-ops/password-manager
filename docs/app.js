'use strict';
// ID は ClaudeWork の SRS_PasswordGenerator の要求番号（980PassGen_R-xxx）
const VERSION = '1.0.1'; // 1.0.1: コピー後の案内文を変更 / 1.0.0: 生成だけの版。画面にバージョンを表示（980PassGen_R-180）
const $ = id => document.getElementById(id);
const KINDS = ['lower', 'upper', 'digit', 'sym', 'noAmb'], PREFS = 'pwgen.prefs', CLIP_MS = 30e3;

/* ---------- 生成 ---------- */
// iPhone の英語キーボードで「123」を押した最初の画面にあり、
// パソコンの英字配列（US）と日本語配列（JIS）で同じキーから打てる記号のうち、
// サイトに断られにくい4つだけ
const SYMBOLS = '!?$-';
function randInt(n) { // 980PassGen_R-160: 偏りをなくすため、端数の範囲は捨てて引き直す
  const lim = Math.floor(2 ** 32 / n) * n, a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= lim);
  return a[0] % n;
}
function generate(len, o) { // 980PassGen_R-040、R-050、R-060
  let sets = [o.lower && 'abcdefghijklmnopqrstuvwxyz', o.upper && 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', o.digit && '0123456789', o.sym && SYMBOLS].filter(Boolean);
  if (o.noAmb) sets = sets.map(s => s.replace(/[0O1lI]/g, ''));
  if (!sets.length) return '';
  const all = sets.join('');
  for (;;) { // 選んだ種類がすべて入るまで全体を引き直す
    let p = ''; for (let i = 0; i < len; i++) p += all[randInt(all.length)];
    if (sets.every(s => [...p].some(c => s.includes(c)))) return p;
  }
}

/* ---------- 画面 ---------- */
let toastT;
function toast(m) { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 5000); }

function regen() { // 980PassGen_R-010、R-020、R-030、R-070
  const p = generate(+$('len').value, Object.fromEntries(KINDS.map(k => [k, $(k).checked])));
  $('lenV').textContent = $('len').value;
  $('out').textContent = p || '文字の種類を1つ以上選んでください。'; $('copy').disabled = $('again').disabled = !p;
}
// 980PassGen_R-100、R-140: 覚えておくのは長さと文字種の設定だけ。パスワードは保存しない。
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify({ len: $('len').value, ...Object.fromEntries(KINDS.map(k => [k, $(k).checked])) })); } catch {} }
try {
  const p = JSON.parse(localStorage.getItem(PREFS));
  if (p) { $('len').value = p.len; for (const k of KINDS) $(k).checked = p[k] === true; }
} catch {}
for (const id of ['len', ...KINDS]) $(id).oninput = () => { regen(); savePrefs(); };
$('again').onclick = regen;

/* ---------- コピー（980PassGen_R-080、R-090） ---------- */
let clipDue = 0, clipTap = false; // iPhone は操作の瞬間しか消去を許可しないので、次のタップを待つ
$('copy').onclick = async () => {
  clipDue = Date.now() + CLIP_MS; clipTap = false;
  try { await navigator.clipboard.writeText($('out').textContent); toast('コピーしました。30秒経過後にこの画面がアクティブとなったタイミングでクリップボードがクリアされます。'); }
  catch { clipDue = 0; toast('コピーできませんでした。文字を選んでコピーしてください。'); }
};
async function clearClip() {
  clipDue = 0;
  try { await navigator.clipboard.writeText(''); clipTap = false; toast('クリップボードを消しました。'); } catch { if (!clipDue) clipTap = true; }
}
const tick = () => { if (clipDue && Date.now() > clipDue && document.hasFocus()) clearClip(); };
setInterval(tick, 1000); addEventListener('focus', tick);
document.addEventListener('click', () => { if (clipTap) clearClip(); });

/* ---------- 前の版のデータ（980PassGen_R-130） ---------- */
const OLD = ['pwmanager.vault', 'pwmanager.sync', 'pwmanager.unbacked'];
try { $('old').hidden = !OLD.some(k => localStorage.getItem(k)); } catch {}
$('oldDel').onclick = () => {
  if ($('oldDel').dataset.sure) { OLD.forEach(k => localStorage.removeItem(k)); $('old').hidden = true; return toast('消しました。'); }
  $('oldDel').dataset.sure = '1'; $('oldDel').textContent = '本当に消す（元に戻せません）';
};

$('ver').textContent = 'v' + VERSION; // 980PassGen_R-180
regen();
if ('serviceWorker' in navigator && isSecureContext && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
