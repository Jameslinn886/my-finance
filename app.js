// 錢跡：個人理財帳本（基本功能 Story #1–#6）
// 使用者輸入一律用 textContent 顯示，不用 innerHTML；金額一律用整數元。計算都在 calc.js。

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, addDoc, setDoc, deleteDoc, onSnapshot, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import {
  ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER, EXPENSE_CATEGORIES, INCOME_CATEGORIES, TX_TYPES,
  money, signedMoney, monthOf, validateAccount, validateTransaction, parseBudget,
  balances, txCountByAccount, overview, monthReport, budgetStatus, authErrorText
} from './calc.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

const VIEWS = ['overview', 'tx', 'report', 'budget', 'accounts'];
const WEEKDAYS = '日一二三四五六';

// ================= 狀態 =================

let user = null;
let accounts = [];
let txs = [];
let budgets = {};          // { 分類: 金額 }
let loaded = { accounts: false, txs: false, budgets: false };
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
  loaded = { accounts: false, txs: false, budgets: false };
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
  resetForms();
  route();
});

function onListenError(e) {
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
  if (v === 'accounts') renderAccounts();
}

function resetForms() {
  const month = monthOf(localToday());
  $('tx-date').value = localToday();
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
    main.append(el('div', 'title', title), el('div', 'meta', meta + (t.note ? '・' + t.note : '')));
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
  $('ov-net').textContent = money(o.net) + ' 元';
  $('ov-net').classList.toggle('negative', o.net < 0);
  $('ov-assets').textContent = money(o.assets);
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
