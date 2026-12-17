// 錢跡：個人理財帳本（Story #1–#7、#10–#15）
// 使用者輸入一律用 textContent 顯示，不用 innerHTML；金額一律用整數元。計算都在 calc.js。

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import {
  ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER, EXPENSE_CATEGORIES, INCOME_CATEGORIES, TX_TYPES,
  money, signedMoney, monthOf, validateAccount, validateTransaction, parseBudget,
  balances, txCountByAccount, overview, monthReport, budgetStatus, authErrorText,
  MOODS, hoursOf, parseWage, moodStats, compoundFV, compoundSeries, validateSimulation, latteFactors,
  priceToCents, centsText, holdingsFrom, validateTrade, portfolio, healthScore,
  validateWish, coolingLeft, savedByCooling, COOLING_DAYS
} from './calc.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

const VIEWS = ['overview', 'tx', 'report', 'budget', 'invest', 'health', 'sim', 'wish', 'accounts'];
const WEEKDAYS = '日一二三四五六';

// ================= 狀態 =================

let user = null;
let accounts = [];
let txs = [];
let budgets = {};          // { 分類: 金額 }
let trades = [];           // Story #7
let prices = {};           // { 代號: { priceCents, asOf } }
let wishes = [];           // Story #14
let wage = null;           // Story #13：時薪
let pendingWishId = null;  // 從想買清單按「買了」帶到記帳表單
let loaded = { accounts: false, txs: false, budgets: false, trades: false, wishes: false };
let unsubs = [];

// ================= 小工具 =================

function $(id) { return document.getElementById(id); }

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function localToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function shortDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return m + '/' + d + '（' + WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + '）';
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return y + ' 年 ' + m + ' 月';
}

function showError(box, message, field) {
  box.textContent = message;
  box.hidden = false;
  if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
}

function clearError(box, form) {
  box.hidden = true;
  if (form) form.querySelectorAll('[aria-invalid]').forEach(function (f) { f.removeAttribute('aria-invalid'); });
}

let toastTimer = null;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { box.hidden = true; }, 2500);
}

// Firestore 錯誤 → 看得懂的中文；不認得的只留在開發者工具
function dbError(e) {
  const code = (e && e.code) || '';
  if (code === 'permission-denied') return '沒有權限：請重新登入，或確認 Firestore 規則已經發布';
  if (code === 'unavailable') return '連不上資料庫，請檢查網路後再試';
  if (code === 'timeout') return '連線很慢，這筆可能稍後才會出現，請先看列表，不要重複新增';
  console.error(e);
  return '發生錯誤，請再試一次';
}

// 斷線時 Firestore 會一直排隊；8 秒沒回應先放開按鈕
async function save(promise) {
  if (!navigator.onLine) throw { code: 'unavailable' };
  let timer;
  const timeout = new Promise(function (_, reject) { timer = setTimeout(function () { reject({ code: 'timeout' }); }, 8000); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}

function userCol(name) {
  return collection(db, 'users', user.uid, name);
}

function accountName(id) {
  const a = accounts.find(function (x) { return x.id === id; });
  return a ? a.name : '已刪除的帳戶';
}

function isLiability(a) {
  return ACCOUNT_TYPES[a.type] && ACCOUNT_TYPES[a.type].liability;
}

// ================= Story #1：登入 =================

$('google-btn').addEventListener('click', async function () {
  const btn = $('google-btn');
  btn.disabled = true;
  clearError($('login-error'));
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked') {
      try { await signInWithRedirect(auth, provider); return; } catch (e2) { e = e2; }
    }
    showError($('login-error'), authErrorText(e.code), null);
  } finally {
    btn.disabled = false;
  }
});

getRedirectResult(auth).catch(function (e) { showError($('login-error'), authErrorText(e.code), null); });

async function emailAuth(register) {
  const box = $('login-error');
  clearError(box, $('email-form'));
  const email = $('email').value.trim();
  const password = $('password').value;
  if (email === '') return showError(box, '請輸入 Email', $('email'));
  if (password.length < 6) return showError(box, '密碼至少要 6 個字', $('password'));
  const buttons = [$('email-login-btn'), $('email-register-btn')];
  buttons.forEach(function (b) { b.disabled = true; });
  try {
    if (register) await createUserWithEmailAndPassword(auth, email, password);
    else await signInWithEmailAndPassword(auth, email, password);
    $('password').value = '';
  } catch (e) {
    showError(box, authErrorText(e.code), null);
  } finally {
    buttons.forEach(function (b) { b.disabled = false; });
  }
}

$('email-form').addEventListener('submit', function (event) { event.preventDefault(); emailAuth(false); });
$('email-register-btn').addEventListener('click', function () { emailAuth(true); });

$('logout-btn').addEventListener('click', function () {
  // 共用電腦換人時，不留下前一個人的畫面與輸入
  history.replaceState(null, '', location.pathname + location.search);
  ['tx-form', 'account-form', 'budget-form', 'email-form'].forEach(function (id) { $(id).reset(); });
  signOut(auth);
});

function stopListeners() {
  unsubs.forEach(function (u) { u(); });
  unsubs = [];
  accounts = [];
  txs = [];
  budgets = {};
  trades = [];
  prices = {};
  wishes = [];
  wage = null;
  pendingWishId = null;
  loaded = { accounts: false, txs: false, budgets: false, trades: false, wishes: false };
}

onAuthStateChanged(auth, function (u) {
  user = u;
  stopListeners();
  $('loading-view').hidden = true;
  $('user-bar').hidden = !u;
  $('login-view').hidden = !!u;
  $('app-view').hidden = !u;
  if (!u) return;
  $('user-email').textContent = u.email || '';
  clearError($('login-error'));

  listenRetries = 0;
  startListeners(u);
  resetForms();
  route();
});

function startListeners(u) {
  unsubs.forEach(function (x) { x(); });
  unsubs = [];
  // 所有資料都在 users/{uid} 底下，只抓自己的
  const byCreated = function (a, b) { return (a.createdAt || '').localeCompare(b.createdAt || ''); };
  unsubs.push(onSnapshot(userCol('accounts'), function (snap) {
    accounts = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }).sort(byCreated);
    loaded.accounts = true;
    render();
  }, onListenError));
  unsubs.push(onSnapshot(userCol('transactions'), function (snap) {
    txs = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
    loaded.txs = true;
    render();
  }, onListenError));
  unsubs.push(onSnapshot(userCol('budgets'), function (snap) {
    budgets = {};
    snap.docs.forEach(function (d) { budgets[d.id] = d.data().amount; });
    loaded.budgets = true;
    render();
  }, onListenError));
  unsubs.push(onSnapshot(userCol('trades'), function (snap) {
    trades = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
    loaded.trades = true;
    render();
  }, onListenError));
  unsubs.push(onSnapshot(userCol('prices'), function (snap) {
    prices = {};
    snap.docs.forEach(function (d) { prices[d.id] = d.data(); });
    render();
  }, onListenError));
  unsubs.push(onSnapshot(userCol('wishlist'), function (snap) {
    wishes = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); })
      .sort(function (a, b) { return (b.addedAt || '').localeCompare(a.addedAt || ''); });
    loaded.wishes = true;
    render();
  }, onListenError));
  unsubs.push(onSnapshot(doc(db, 'users', user.uid, 'settings', 'profile'), function (snap) {
    wage = snap.exists() && Number.isInteger(snap.data().hourlyWage) ? snap.data().hourlyWage : null;
    if (document.activeElement !== $('wage')) $('wage').value = wage ? String(wage) : '';
    render();
  }, onListenError));
}

// 監聽被拒（例如規則剛更新、還沒生效）時，Firestore 會停止監聽；隔幾秒重新連一次，最多 3 次
let listenRetries = 0;
let retryTimer = null;
function onListenError(e) {
  if (e && e.code === 'permission-denied' && listenRetries < 3 && user && !retryTimer) {
    listenRetries += 1;
    const u = user;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (user === u) startListeners(u);
    }, 5000);
    return;
  }
  toast(dbError(e));
}

// ================= 畫面切換 =================

function currentView() {
  const v = location.hash.replace('#', '');
  return VIEWS.includes(v) ? v : 'overview';
}

function route() {
  if (!user) return;
  const v = currentView();
  VIEWS.forEach(function (name) { $('view-' + name).hidden = name !== v; });
  document.querySelectorAll('.tabs a').forEach(function (a) {
    a.classList.toggle('active', a.dataset.view === v);
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  render();
}

window.addEventListener('hashchange', function () { route(); window.scrollTo(0, 0); });

function render() {
  if (!user) return;
  const v = currentView();
  if (v === 'overview') renderOverview();
  if (v === 'tx') { refreshTxSelects(); renderTxList(); }
  if (v === 'report') renderReport();
  if (v === 'budget') renderBudgets();
  if (v === 'invest') renderInvest();
  if (v === 'health') renderHealth();
  if (v === 'wish') renderWishes();
  if (v === 'accounts') renderAccounts();
}

function investValue() {
  return portfolio(holdingsFrom(trades), prices).value;
}

function resetForms() {
  const month = monthOf(localToday());
  $('tx-date').value = localToday();
  $('trade-date').value = localToday();
  $('tx-month').value = month;
  $('report-month').value = month;
}

// ================= Story #2：帳戶 =================

$('acc-type').addEventListener('change', function () {
  $('acc-opening-label').textContent = $('acc-type').value === 'credit' ? '目前已刷未繳（元）' : '目前餘額（元）';
});

$('account-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('account-error');
  clearError(box, $('account-form'));
  const result = validateAccount({ name: $('acc-name').value, type: $('acc-type').value, opening: $('acc-opening').value }, accounts);
  if (result.error) {
    return showError(box, result.error, { name: $('acc-name'), type: $('acc-type'), opening: $('acc-opening') }[result.field]);
  }
  const btn = $('account-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await save(addDoc(userCol('accounts'), Object.assign({}, result.value, { createdAt: new Date().toISOString() })));
    $('acc-name').value = '';
    $('acc-opening').value = '';
    toast('已新增帳戶：' + result.value.name);
  } catch (e) {
    showError(box, dbError(e), null);
  } finally {
    btn.disabled = false;
  }
});

function renderAccounts() {
  const list = $('acc-list');
  list.replaceChildren();
  $('acc-empty').hidden = !loaded.accounts || accounts.length > 0;
  const bal = balances(accounts, txs);
  accounts.forEach(function (a) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', a.name),
      el('div', 'meta', ACCOUNT_TYPES[a.type].label + (isLiability(a) ? '・負債' : '') + '・期初 ' + money(a.opening)));
    const right = el('div', 'right');
    right.append(el('span', 'amount' + (isLiability(a) ? ' neg' : ''), money(bal.get(a.id))));
    if (isLiability(a)) right.prepend(el('span', 'tag', '負債'));
    const del = el('button', 'link-btn danger', '刪除');
    del.type = 'button';
    del.addEventListener('click', function () {
      const n = txCountByAccount(txs, a.id);
      if (n > 0) return showError($('account-error'), '這個帳戶還有 ' + n + ' 筆記帳，請先刪除或改到其他帳戶', null);
      if (!confirm('要刪除帳戶「' + a.name + '」嗎？')) return;
      deleteDoc(doc(db, 'users', user.uid, 'accounts', a.id))
        .then(function () { toast('已刪除帳戶'); })
        .catch(function (e) { showError($('account-error'), dbError(e), null); });
    });
    right.append(del);
    li.append(main, right);
    list.append(li);
  });
}

// ================= Story #3：記帳 =================

function txType() {
  return $('tx-form').querySelector('input[name="tx-type"]:checked').value;
}

function fillSelect(select, options, keep) {
  const prev = select.value;
  select.replaceChildren();
  options.forEach(function (o) {
    const opt = el('option', '', o.label);
    opt.value = o.value;
    select.append(opt);
  });
  if (keep && options.some(function (o) { return o.value === prev; })) select.value = prev;
}

function refreshTxSelects() {
  const type = txType();
  const accOptions = accounts.map(function (a) { return { value: a.id, label: a.name }; });
  fillSelect($('tx-account'), accOptions, true);
  fillSelect($('tx-to'), accOptions, true);
  if (type === 'transfer' && $('tx-to').value === $('tx-account').value && accOptions.length > 1) {
    $('tx-to').selectedIndex = $('tx-account').selectedIndex === 0 ? 1 : 0;
  }
  const cats = type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  fillSelect($('tx-category'), cats.map(function (c) { return { value: c, label: c }; }), true);
  $('tx-account-label').textContent = type === 'transfer' ? '轉出帳戶' : '帳戶';
  $('tx-to-wrap').hidden = type !== 'transfer';
  $('tx-cat-wrap').hidden = type === 'transfer';
  $('tx-mood-wrap').hidden = type !== 'expense';
}

$('tx-type').addEventListener('change', refreshTxSelects);

$('tx-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('tx-error');
  clearError(box, $('tx-form'));
  if (accounts.length === 0) return showError(box, '請先到「帳戶」新增至少一個帳戶', null);
  const result = validateTransaction({
    type: txType(), amount: $('tx-amount').value, date: $('tx-date').value,
    accountId: $('tx-account').value, toAccountId: $('tx-to').value,
    category: $('tx-category').value, item: $('tx-item').value, note: $('tx-note').value
  }, accounts);
  if (result.error) {
    const fields = { amount: $('tx-amount'), date: $('tx-date'), account: $('tx-account'), toAccount: $('tx-to'), category: $('tx-category') };
    return showError(box, result.error, fields[result.field] || null);
  }
  const t = result.value;
  // Story #15：支出記下心情（預設日常）
  if (t.type === 'expense') t.mood = $('tx-form').querySelector('input[name="tx-mood"]:checked').value;
  const wishId = pendingWishId;
  // Story #6：這一筆讓分類超支時，提示一起說。要在存檔前算：存檔後即時同步會先把這筆加進 txs
  let note = '';
  if (t.type === 'expense') {
    const s = budgetStatus(budgets, txs.concat([t]), monthOf(t.date)).find(function (b) { return b.category === t.category; });
    if (s && s.level === 'over') note = '，' + s.category + '已超支 ' + money(s.over) + ' 元';
  }
  const btn = $('tx-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await save(addDoc(userCol('transactions'), Object.assign({}, t, { createdAt: new Date().toISOString() })));
    $('tx-amount').value = '';
    $('tx-item').value = '';
    $('tx-note').value = '';
    $('tx-form').querySelector('input[name="tx-mood"][value="normal"]').checked = true;
    // Story #14：從想買清單來的，記完帳才把那一項標成「買了」
    if (wishId) {
      pendingWishId = null;
      updateDoc(doc(db, 'users', user.uid, 'wishlist', wishId), { status: 'bought', endedAt: localToday() })
        .catch(function (e) { toast(dbError(e)); });
    }
    toast('已新增' + TX_TYPES[t.type] + ' ' + money(t.amount) + ' 元' + note);
    $('tx-month').value = monthOf(t.date);
    renderTxList();
  } catch (e) {
    showError(box, dbError(e), null);
  } finally {
    btn.disabled = false;
  }
});

$('tx-month').addEventListener('change', renderTxList);

function renderTxList() {
  const month = $('tx-month').value || monthOf(localToday());
  const list = $('tx-list');
  list.replaceChildren();
  const rows = txs.filter(function (t) { return monthOf(t.date) === month; })
    .sort(function (a, b) { return b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''); });
  $('tx-empty').hidden = !loaded.txs || rows.length > 0;
  let lastDay = '';
  rows.forEach(function (t) {
    if (t.date !== lastDay) {
      lastDay = t.date;
      list.append(el('li', 'day', shortDate(t.date)));
    }
    const li = el('li');
    const main = el('div', 'main');
    const title = t.item || (t.type === 'transfer' ? '轉帳' : t.category);
    const meta = t.type === 'transfer'
      ? accountName(t.accountId) + ' → ' + accountName(t.toAccountId)
      : t.category + '・' + accountName(t.accountId);
    const extra = [];
    if (t.note) extra.push(t.note);
    if (t.type === 'expense' && t.mood && t.mood !== 'normal') extra.push(MOODS[t.mood]);
    const hrs = t.type === 'expense' ? hoursOf(t.amount, wage) : null;
    if (hrs !== null) extra.push('≈ ' + hrs + ' 小時');
    main.append(el('div', 'title', title), el('div', 'meta', meta + (extra.length ? '・' + extra.join('・') : '')));
    const right = el('div', 'right');
    const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '';
    right.append(el('span', 'amount' + (t.type === 'income' ? ' pos' : t.type === 'expense' ? ' neg' : ''), sign + money(t.amount)));
    const del = el('button', 'link-btn danger', '刪除');
    del.type = 'button';
    del.addEventListener('click', function () {
      if (!confirm('要刪除「' + title + '」' + money(t.amount) + ' 元嗎？')) return;
      deleteDoc(doc(db, 'users', user.uid, 'transactions', t.id))
        .then(function () { toast('已刪除'); })
        .catch(function (e) { toast(dbError(e)); });
    });
    right.append(del);
    li.append(main, right);
    list.append(li);
  });
}

// ================= Story #4：資產總覽 =================

function renderOverview() {
  const o = overview(accounts, txs);
  const inv = investValue();
  const net = o.net + inv;
  $('ov-net').textContent = money(net) + ' 元';
  $('ov-net').classList.toggle('negative', net < 0);
  $('ov-assets').textContent = money(o.assets + inv);
  $('ov-split').hidden = inv === 0;
  $('ov-split').textContent = '現金類 ' + money(o.assets) + '＋投資 ' + money(inv);
  $('ov-liabilities').textContent = money(o.liabilities);
  $('ov-empty').hidden = !loaded.accounts || accounts.length > 0;
  const box = $('ov-groups');
  box.replaceChildren();
  ACCOUNT_TYPE_ORDER.forEach(function (type) {
    const group = accounts.filter(function (a) { return a.type === type; });
    if (group.length === 0) return;
    const sum = group.reduce(function (s, a) { return s + o.balances.get(a.id); }, 0);
    box.append(el('p', 'group-title', ACCOUNT_TYPES[type].label + (ACCOUNT_TYPES[type].liability ? '（負債）' : '') + '　' + money(sum)));
    const panel = el('div', 'panel');
    const ul = el('ul', 'ledger');
    group.forEach(function (a) {
      const li = el('li');
      li.append(el('span', 'title', a.name), el('span', 'amount' + (isLiability(a) ? ' neg' : ''), money(o.balances.get(a.id))));
      ul.append(li);
    });
    panel.append(ul);
    box.append(panel);
  });
}

// ================= Story #5：月報表 =================

$('report-month').addEventListener('change', renderReport);

function renderReport() {
  const month = $('report-month').value || monthOf(localToday());
  const r = monthReport(txs, month);
  const empty = r.count === 0;
  $('report-empty').textContent = '這個月還沒有記帳。';
  $('report-empty').hidden = !empty;
  $('report-body').hidden = empty;
  if (empty) return;
  $('rp-income').textContent = money(r.income);
  $('rp-expense').textContent = money(r.expense);
  $('rp-net').textContent = signedMoney(r.net);
  $('rp-net').className = r.net < 0 ? 'neg' : 'pos';
  let compare;
  if (r.prevExpense === 0) compare = '上個月沒有支出紀錄，無法比較';
  else if (r.diff === 0) compare = '支出和上個月一樣';
  else compare = (r.diff > 0 ? '比上個月多花 ' : '比上個月少花 ') + money(Math.abs(r.diff)) + '（' + (r.diffPct > 0 ? '+' : '') + r.diffPct + '%）';
  $('rp-compare').textContent = compare;
  // Story #13
  const hrs = hoursOf(r.expense, wage);
  $('rp-hours').hidden = hrs === null;
  if (hrs !== null) $('rp-hours').textContent = '本月支出 ' + money(r.expense) + '，等於工作 ' + hrs + ' 小時';
  // Story #15
  const ms = moodStats(txs, month);
  $('rp-mood').textContent = ms.count === 0 ? '這個月沒有衝動消費'
    : '衝動消費 ' + ms.count + ' 筆、' + money(ms.amount) + ' 元，占支出 ' + ms.pct + '%；最容易衝動的是' + ms.topDay;
  const ul = $('rp-cats');
  ul.replaceChildren();
  if (r.categories.length === 0) ul.append(el('li', 'muted', '這個月沒有支出'));
  r.categories.forEach(function (c) {
    const li = el('li');
    const bar = el('span', 'bar');
    const fill = el('span');
    fill.style.width = c.pct + '%';
    bar.append(fill);
    li.append(el('span', '', c.category), bar, el('span', 'num', money(c.amount) + '（' + c.pct + '%）'));
    ul.append(li);
  });
}

// ================= Story #6：預算 =================

function renderBudgets() {
  const month = monthOf(localToday());
  $('budget-title').textContent = '本月預算（' + monthLabel(month) + '）';
  const status = budgetStatus(budgets, txs, month);
  const ul = $('budget-list');
  // 正在輸入時不要重畫，避免打字打到一半被清掉
  if (ul.contains(document.activeElement)) return;
  ul.replaceChildren();
  EXPENSE_CATEGORIES.forEach(function (c) {
    const li = el('li');
    const row = el('div', 'budget-row');
    const id = 'budget-' + EXPENSE_CATEGORIES.indexOf(c);
    const label = el('label', '', c);
    label.htmlFor = id;
    const input = el('input');
    input.id = id;
    input.type = 'text';
    input.inputMode = 'numeric';
    input.placeholder = '不設預算';
    input.dataset.category = c;
    input.value = budgets[c] ? String(budgets[c]) : '';
    row.append(label, input);
    li.append(row);
    const s = status.find(function (x) { return x.category === c; });
    if (s) {
      const box = el('div', 'budget-status ' + s.level);
      const bar = el('div', 'bar');
      const fill = el('span');
      fill.style.width = Math.min(100, s.pct) + '%';
      bar.append(fill);
      const text = s.level === 'over'
        ? '超支 ' + money(s.over) + ' 元（' + s.pct + '%）'
        : '已用 ' + money(s.spent) + ' / ' + money(s.budget) + '（' + s.pct + '%）';
      box.append(bar, el('span', '', text));
      li.append(box);
    }
    ul.append(li);
  });
}

$('budget-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('budget-error');
  clearError(box, $('budget-form'));
  const inputs = Array.from($('budget-list').querySelectorAll('input'));
  const batch = writeBatch(db);
  for (const input of inputs) {
    const r = parseBudget(input.value);
    if (r.error) return showError(box, input.dataset.category + '：' + r.error, input);
    const ref = doc(db, 'users', user.uid, 'budgets', input.dataset.category);
    if (r.value === null) batch.delete(ref);
    else batch.set(ref, { amount: r.value });
  }
  const btn = $('budget-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await save(batch.commit());
    document.activeElement.blur();
    toast('已儲存預算');
    renderBudgets();
  } catch (e) {
    showError(box, dbError(e), null);
  } finally {
    btn.disabled = false;
  }
});

// ================= Story #13：時薪設定 =================

$('wage-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('wage-error');
  clearError(box, $('wage-form'));
  const r = parseWage($('wage').value);
  if (r.error) return showError(box, r.error, $('wage'));
  try {
    await save(setDoc(doc(db, 'users', user.uid, 'settings', 'profile'), { hourlyWage: r.value }));
    $('wage').blur();
    toast(r.value ? '已儲存時薪 ' + money(r.value) + ' 元' : '已取消時薪換算');
  } catch (e) {
    showError(box, dbError(e), null);
  }
});

// ================= Story #7：投資組合 =================

function tradeSide() {
  return $('trade-form').querySelector('input[name="trade-side"]:checked').value;
}

$('trade-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('trade-error');
  clearError(box, $('trade-form'));
  const result = validateTrade({
    code: $('trade-code').value, name: $('trade-name').value, side: tradeSide(), date: $('trade-date').value,
    shares: $('trade-shares').value, price: $('trade-price').value
  }, holdingsFrom(trades));
  if (result.error) {
    const fields = { code: $('trade-code'), name: $('trade-name'), date: $('trade-date'), shares: $('trade-shares'), price: $('trade-price') };
    return showError(box, result.error, fields[result.field] || null);
  }
  const btn = $('trade-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await save(addDoc(userCol('trades'), Object.assign({}, result.value, { createdAt: new Date().toISOString() })));
    ['trade-shares', 'trade-price'].forEach(function (id) { $(id).value = ''; });
    toast('已記錄' + (result.value.side === 'buy' ? '買進 ' : '賣出 ') + result.value.name + ' ' + result.value.shares + ' 股');
  } catch (e) {
    showError(box, dbError(e), null);
  } finally {
    btn.disabled = false;
  }
});

function gainClass(n) {
  return n > 0 ? 'pos' : n < 0 ? 'neg' : '';
}

function pctText(p) {
  return p === null ? '' : '（' + (p > 0 ? '+' : '') + p.toFixed(2) + '%）';
}

function renderInvest() {
  const pf = portfolio(holdingsFrom(trades), prices);
  $('inv-empty').hidden = !loaded.trades || pf.rows.length > 0;
  $('inv-summary').hidden = pf.rows.length === 0;
  $('inv-value').textContent = money(pf.value);
  $('inv-cost').textContent = money(pf.cost);
  $('inv-gain').textContent = signedMoney(pf.gain) + pctText(pf.gainPct);
  $('inv-gain').className = gainClass(pf.gain);
  const list = $('inv-list');
  if (list.contains(document.activeElement)) return;   // 正在輸入現價時不要重畫
  list.replaceChildren();
  pf.rows.forEach(function (r) {
    const li = el('li', 'holding');
    const head = el('div', 'holding-head');
    head.append(el('span', 'title', r.code + ' ' + r.name), el('span', 'amount', money(r.value)));
    const meta = el('div', 'meta', r.shares.toLocaleString('en-US') + ' 股・平均成本 ' + centsText(r.avgCents) +
      (r.hasPrice ? '・現價 ' + centsText(r.priceCents) + (r.asOf ? '（' + r.asOf + '）' : '') : '・尚未設定現價'));
    const gain = el('div', 'gain ' + gainClass(r.gain), '未實現損益 ' + signedMoney(r.gain) + pctText(r.gainPct));
    const form = el('form', 'price-form');
    form.noValidate = true;
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.placeholder = '輸入現價';
    input.setAttribute('aria-label', r.code + ' 現價');
    const btn = el('button', 'link-btn', '更新現價');
    btn.type = 'submit';
    form.append(input, btn);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      const cents = priceToCents(input.value);
      if (cents === null) { toast('現價要大於 0，最多 2 位小數'); input.focus(); return; }
      save(setDoc(doc(db, 'users', user.uid, 'prices', r.code), { priceCents: cents, asOf: localToday(), method: 'manual', updatedAt: new Date().toISOString() }))
        .then(function () { input.value = ''; input.blur(); toast(r.code + ' 現價更新為 ' + centsText(cents)); })
        .catch(function (e) { toast(dbError(e)); });
    });
    li.append(head, meta, gain, form);
    list.append(li);
  });

  const tl = $('trade-list');
  tl.replaceChildren();
  const sorted = trades.slice().sort(function (a, b) { return b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''); });
  $('trade-empty').hidden = !loaded.trades || sorted.length > 0;
  sorted.forEach(function (t) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', (t.side === 'buy' ? '買進 ' : '賣出 ') + t.code + ' ' + t.name),
      el('div', 'meta', shortDate(t.date) + '・' + t.shares.toLocaleString('en-US') + ' 股 × ' + centsText(t.priceCents)));
    const right = el('div', 'right');
    right.append(el('span', 'amount', money(Math.round(t.shares * t.priceCents / 100))));
    const del = el('button', 'link-btn danger', '刪除');
    del.type = 'button';
    del.addEventListener('click', function () {
      // 刪掉買進後，如果之後的賣出變成超賣，就不讓刪
      const rest = trades.filter(function (x) { return x.id !== t.id; });
      const ok = rest.filter(function (x) { return x.code === t.code; }).sort(function (a, b) { return a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''); })
        .reduce(function (acc, x) { if (acc.bad) return acc; acc.shares += x.side === 'buy' ? x.shares : -x.shares; if (acc.shares < 0) acc.bad = true; return acc; }, { shares: 0, bad: false });
      if (ok.bad) return toast('刪掉這筆買進會讓之後的賣出超過持股，請先刪除那筆賣出');
      if (!confirm('要刪除這筆交易嗎？')) return;
      deleteDoc(doc(db, 'users', user.uid, 'trades', t.id))
        .then(function () { toast('已刪除交易'); })
        .catch(function (e) { toast(dbError(e)); });
    });
    right.append(del);
    li.append(main, right);
    tl.append(li);
  });
}

// ================= Story #10、#11：財務健康 =================

function itemValueText(item) {
  if (item.value === null) return '沒有收入資料';
  if (item.value === Infinity) return item.key === 'emergency' ? '沒有支出' : '—';
  if (item.key === 'emergency') return (Math.round(item.value * 10) / 10) + ' 個月';
  if (item.key === 'invest' && item.value === 0) return '沒有投資';
  return (Math.round(item.value * 10) / 10) + '%';
}

function renderHealth() {
  const hs = healthScore(accounts, txs, investValue(), localToday());
  const empty = txs.length === 0;
  $('hs-empty').hidden = !empty;
  $('hs-body').hidden = empty;
  if (!empty) {
    $('hs-total').textContent = hs.total;
    $('hs-note').textContent = hs.months >= 3
      ? '用最近 3 個完整月份計算：收入 ' + money(hs.income) + '、支出 ' + money(hs.expense) + '（平均每月 ' + money(hs.avgExpense) + '）'
      : '資料只有 ' + hs.months + ' 個月，分數僅供參考';
    const ul = $('hs-items');
    ul.replaceChildren();
    hs.items.forEach(function (i) {
      const li = el('li');
      li.append(el('span', 'title', i.label), el('span', 'muted', itemValueText(i)), el('span', 'pts s' + i.score, i.score + ' 分'));
      ul.append(li);
    });
    $('hs-tip').textContent = hs.tip;
  }
  const lf = latteFactors(txs, localToday());
  const ll = $('latte-list');
  ll.replaceChildren();
  if (lf.length === 0) ll.append(el('li', 'muted', '近 30 天沒有發現重複的小額消費'));
  lf.forEach(function (g) {
    const li = el('li');
    li.append(el('div', 'title', g.item + '：30 天 ' + g.count + ' 次、' + money(g.total) + ' 元'),
      el('div', 'meta', '一年約 ' + money(g.yearly) + ' 元；若每月 ' + money(g.total) + ' 元投資，年化 5%，10 年後約 ' + money(g.fv10) + ' 元'));
    ll.append(li);
  });
}

// ================= Story #12：定期定額模擬 =================

const SIM_RATES = [3, 6, 8];

$('sim-form').addEventListener('submit', function (event) {
  event.preventDefault();
  const box = $('sim-error');
  clearError(box, $('sim-form'));
  const r = validateSimulation($('sim-monthly').value, $('sim-years').value);
  if (r.error) { $('sim-result').hidden = true; return showError(box, r.error, null); }
  const { monthly, years } = r.value;
  $('sim-result').hidden = false;
  $('sim-principal').textContent = '每月 ' + money(monthly) + ' 元、' + years + ' 年，投入本金 ' + money(monthly * years * 12) + ' 元';
  const ul = $('sim-rows');
  ul.replaceChildren();
  SIM_RATES.forEach(function (rate, i) {
    const li = el('li');
    li.append(el('span', 'swatch c' + i), el('span', '', '年化 ' + rate + '%'), el('span', 'amount', '約 ' + money(compoundFV(monthly, rate, years)) + ' 元'));
    ul.append(li);
  });
  drawChart($('sim-chart'), SIM_RATES.map(function (rate) { return compoundSeries(monthly, rate, years); }), years);
});

// 用 SVG 畫三條成長曲線（不用 innerHTML）
function drawChart(box, series, years) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 600, H = 260, L = 8, R = 8, T = 12, B = 28;
  const max = Math.max.apply(null, series.map(function (s) { return s[s.length - 1]; })) || 1;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  const x = function (i) { return L + (W - L - R) * i / years; };
  const y = function (v) { return T + (H - T - B) * (1 - v / max); };
  [0.25, 0.5, 0.75, 1].forEach(function (f) {
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', L); line.setAttribute('x2', W - R);
    line.setAttribute('y1', y(max * f)); line.setAttribute('y2', y(max * f));
    line.setAttribute('class', 'grid');
    svg.append(line);
  });
  series.forEach(function (s, i) {
    const pl = document.createElementNS(NS, 'polyline');
    pl.setAttribute('points', s.map(function (v, k) { return x(k) + ',' + y(v); }).join(' '));
    pl.setAttribute('class', 'line c' + i);
    svg.append(pl);
  });
  [0, Math.round(years / 2), years].forEach(function (k) {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', x(k)); t.setAttribute('y', H - 8);
    t.setAttribute('text-anchor', k === 0 ? 'start' : k === years ? 'end' : 'middle');
    t.textContent = '第 ' + k + ' 年';
    svg.append(t);
  });
  box.replaceChildren(svg);
}

// ================= Story #14：想買清單＋冷靜期 =================

$('wish-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('wish-error');
  clearError(box, $('wish-form'));
  const r = validateWish({ name: $('wish-name').value, price: $('wish-price').value });
  if (r.error) return showError(box, r.error, { name: $('wish-name'), price: $('wish-price') }[r.field]);
  try {
    await save(addDoc(userCol('wishlist'), Object.assign({}, r.value, { addedAt: localToday(), status: 'waiting', endedAt: null })));
    $('wish-name').value = '';
    $('wish-price').value = '';
    toast('已加入想買清單，冷靜 ' + COOLING_DAYS + ' 天後再決定');
  } catch (e) {
    showError(box, dbError(e), null);
  }
});

function setWish(w, status) {
  return updateDoc(doc(db, 'users', user.uid, 'wishlist', w.id), { status: status, endedAt: localToday() })
    .catch(function (e) { toast(dbError(e)); });
}

function renderWishes() {
  const saved = savedByCooling(wishes);
  $('wish-saved').textContent = '靠冷靜期省下 ' + money(saved) + ' 元';
  const list = $('wish-list');
  list.replaceChildren();
  $('wish-empty').hidden = !loaded.wishes || wishes.length > 0;
  wishes.forEach(function (w) {
    const li = el('li');
    const main = el('div', 'main');
    const right = el('div', 'right');
    let meta;
    if (w.status === 'waiting') {
      const left = coolingLeft(w.addedAt, localToday());
      meta = left > 0 ? '冷靜期還剩 ' + left + ' 天' : '還想買嗎？';
      if (left > 0) {
        const skip = el('button', 'link-btn', '放棄');
        skip.type = 'button';
        skip.addEventListener('click', function () { setWish(w, 'skipped').then(function () { toast('省下 ' + money(w.price) + ' 元'); }); });
        right.append(skip);
      } else {
        const buy = el('button', 'link-btn', '買了');
        buy.type = 'button';
        buy.addEventListener('click', function () {
          // 打開記帳表單並帶入，確認後才新增；記完帳才標成「買了」
          pendingWishId = w.id;
          location.hash = '#tx';
          document.querySelector('input[name="tx-type"][value="expense"]').checked = true;
          refreshTxSelects();
          $('tx-amount').value = String(w.price);
          $('tx-item').value = w.name;
          $('tx-date').value = localToday();
          $('tx-category').value = '購物';
          toast('已帶入，確認帳戶與分類後按「新增」');
        });
        const no = el('button', 'link-btn', '不買了');
        no.type = 'button';
        no.addEventListener('click', function () { setWish(w, 'skipped').then(function () { toast('省下 ' + money(w.price) + ' 元'); }); });
        right.append(buy, no);
      }
    } else {
      meta = (w.status === 'bought' ? '買了' : '沒有買') + '（' + w.endedAt + '）';
    }
    main.append(el('div', 'title', w.name), el('div', 'meta', '加入於 ' + w.addedAt + '・' + meta));
    right.prepend(el('span', 'amount', money(w.price)));
    if (w.status !== 'waiting') {
      const del = el('button', 'link-btn danger', '刪除');
      del.type = 'button';
      del.addEventListener('click', function () {
        if (!confirm('要從清單刪除「' + w.name + '」嗎？')) return;
        deleteDoc(doc(db, 'users', user.uid, 'wishlist', w.id)).catch(function (e) { toast(dbError(e)); });
      });
      right.append(del);
    }
    li.classList.toggle('done', w.status !== 'waiting');
    li.append(main, right);
    list.append(li);
  });
}
