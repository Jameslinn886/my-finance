// 記一筆：個人理財帳本。Story 編號見 docs/PRD.md。
// 使用者輸入與 AI 回傳一律用 textContent 顯示，不用 innerHTML；台幣金額一律用整數元。
// 計算在 calc.js、AI 提示詞與結果檢查在 ai.js、圖表在 charts.js，這裡只管登入、同步與畫面。

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, query, where, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import {
  ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER, EXPENSE_CATEGORIES, INCOME_CATEGORIES, TX_TYPES,
  money, signedMoney, monthOf, defaultMonth, validateAccount, validateTransaction, parseBudget,
  balances, txCountByAccount, monthReport, budgetStatus, authErrorText,
  MOODS, hoursOf, parseWage, moodStats, compoundFV, compoundSeries, validateSimulation, latteFactors,
  MARKETS, priceToCents, centsText, holdingsFrom, sharesNeverNegative, validateTrade, portfolio,
  CURRENCIES, CURRENCY_ORDER, ratesFromUsdTable, validateFx, fxNeverNegative, fxHoldings, fxSummary,
  validateInstallment, installmentPlan, installmentStatus, installmentsRemaining, assetSummary,
  dailyExpense, monthTrend, filterTxs, toCsv, txCsvRows, ROLES, shareId, validateShare,
  healthScore, validateWish, coolingLeft, savedByCooling, COOLING_DAYS
} from './calc.js';
import {
  AI_MODEL, sentencePrompt, SENTENCE_SCHEMA, parseSentence, checkPhoto, receiptPrompt, RECEIPT_SCHEMA, parseReceipt,
  defaultQuoteUrl, isHttpsUrl, quotePrompt, parseQuote, reviewStats, reviewPrompt, REVIEW_SCHEMA, parseReview,
  groupDigits, isRateLimited, RATE_LIMIT_TEXT
} from './ai.js';
import { columnChart, lineChart, segmentBar } from './charts.js';
import { IMPORT_MAX_BYTES, decodeCsv, readImport, sampleRows } from './csv.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

const VIEWS = ['overview', 'tx', 'report', 'budget', 'invest', 'sim', 'health', 'wish', 'accounts', 'share'];
const WEEKDAYS = '日一二三四五六';
const TX_AI_HINT = '由 Gemini 辨識，會傳送這句話和帳戶名稱，或這張照片；照片不保存。結果填進下面的表單，確認後按「新增」才會存。';
const REVIEW_HINT = '只會把這個月的統計數字傳給 Gemini，不傳項目名稱、備註或帳戶名稱。';

// ================= 狀態 =================

let user = null;
let ledger = null;         // 正在看的帳本 { uid, email, role }；role 是 owner／editor／viewer
let ledgerChosen = false;  // 使用者自己選過帳本之後，就不再自動切換
let accounts, txs, budgets, trades, prices, fxList, installments, wishes, reviews, wage, loaded;
let myShares = [];         // 我分享給別人的
let sharedToMe = [];       // 別人分享給我的
let rates = null;          // 1 單位外幣等於多少台幣 { USD: "32.5000", … }
let ratesDate = '';
let pendingWishId = null;  // 從想買清單按「買了」帶到記帳表單
let txSource = 'manual';   // 這筆記帳是手動填的，還是 AI 填的
let quotes = [];           // AI 讀到、還沒按確認的股價
let insInput = null;       // 最近一次分期試算的條件
let unsubs = [];
let shareUnsubs = [];

function clearLedgerData() {
  accounts = []; txs = []; budgets = {}; trades = []; prices = {}; fxList = []; installments = []; wishes = []; reviews = {};
  wage = null;
  loaded = {};
  pendingWishId = null;
  txSource = 'manual';
  quotes = [];
}
clearLedgerData();

// ================= 小工具 =================

function $(id) { return document.getElementById(id); }

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(className, text, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function localToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function slashDate(dateStr) {   // 畫面上的日期一律寫成 2026/12/27
  return String(dateStr || '').replace(/-/g, '/');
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
  toastTimer = setTimeout(function () { box.hidden = true; }, 3000);
}

// Firestore 錯誤 → 看得懂的中文；不認得的只留在開發者工具
function dbError(e) {
  const code = (e && e.code) || '';
  if (code === 'permission-denied') return '沒有權限做這件事，請重新登入再試一次';
  if (code === 'unavailable') return '暫時連不上，請檢查網路後再試';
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

// 帳本資料都在 users/{帳本主人的 uid} 底下
function ledgerCol(name) {
  return collection(db, 'users', ledger.uid, name);
}
function ledgerDoc(name, id) {
  return doc(db, 'users', ledger.uid, name, id);
}
function now() {
  return new Date().toISOString();
}

// 送出表單的共同流程：按鈕先停用，失敗時顯示原因
async function submit(form, box, work) {
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await work();
  } catch (e) {
    showError(box, dbError(e), null);
  } finally {
    btn.disabled = false;
  }
}

function removeAfterConfirm(question, name, id, done) {
  if (!confirm(question)) return;
  deleteDoc(ledgerDoc(name, id)).then(function () { toast(done || '已刪除'); }).catch(function (e) { toast(dbError(e)); });
}

function accountName(id) {
  const a = accounts.find(function (x) { return x.id === id; });
  return a ? a.name : '已刪除的帳戶';
}

function isLiability(a) {
  return ACCOUNT_TYPES[a.type] && ACCOUNT_TYPES[a.type].liability;
}

function radio(form, name) {
  return $(form).querySelector('input[name="' + name + '"]:checked').value;
}

// ================= Story #1：登入 =================

$('google-btn').addEventListener('click', async function () {
  const btn = $('google-btn');
  btn.disabled = true;
  clearError($('login-error'));
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    showError($('login-error'), authErrorText(e.code), null);
  } finally {
    btn.disabled = false;
  }
});

// Email 表單按了才出現
$('email-toggle').addEventListener('click', function () {
  const box = $('email-box');
  if (box.childElementCount > 0) { box.replaceChildren(); return; }
  const form = el('form');
  form.noValidate = true;
  const field = function (label, id, type, autocomplete) {
    const wrap = el('label', 'field');
    const input = el('input');
    input.id = id;
    input.type = type;
    input.autocomplete = autocomplete;
    wrap.append(el('span', '', label), input);
    form.append(wrap);
    return input;
  };
  const email = field('Email', 'email', 'email', 'email');
  const password = field('這個網站的密碼（至少 6 個字）', 'password', 'password', 'current-password');
  const login = el('button', 'primary', '登入');
  login.type = 'submit';
  const register = button('secondary', '註冊新帳號', function () { run(true); });
  const actions = el('div', 'actions');
  actions.append(login, register);
  form.append(actions);
  form.addEventListener('submit', function (event) { event.preventDefault(); run(false); });
  box.append(form);
  email.focus();

  async function run(isNew) {
    const err = $('login-error');
    clearError(err, form);
    const address = email.value.trim();
    if (address === '') return showError(err, '請輸入 Email', email);
    if (password.value.length < 6) return showError(err, '密碼至少要 6 個字', password);
    login.disabled = register.disabled = true;
    try {
      if (isNew) {
        const cred = await createUserWithEmailAndPassword(auth, address, password.value);
        auth.languageCode = 'zh-TW';
        sendEmailVerification(cred.user).then(function () { toast('已寄出驗證信到 ' + address); }).catch(function (e) { console.error(e); });
      } else {
        await signInWithEmailAndPassword(auth, address, password.value);
      }
      box.replaceChildren();
    } catch (e) {
      showError(err, authErrorText(e.code), null);
    } finally {
      login.disabled = register.disabled = false;
    }
  }
});

$('logout-btn').addEventListener('click', function () {
  // 共用電腦換人時，不留下前一個人的畫面與輸入
  history.replaceState(null, '', location.pathname + location.search);
  document.querySelectorAll('form').forEach(function (f) { f.reset(); });
  $('email-box').replaceChildren();
  $('ins-result').hidden = true;
  $('sim-result').hidden = true;
  signOut(auth);
});

onAuthStateChanged(auth, function (u) {
  if (user && !u) { location.replace(location.pathname); return; }   // 登出就重新載入，頁面上不留前一個人的資料
  user = u;
  stopLedger();
  stopShares();
  $('loading-view').hidden = true;
  $('user-bar').hidden = !u;
  $('login-view').hidden = !!u;
  $('app-view').hidden = !u;
  $('ledger-bar').hidden = true;
  document.body.classList.remove('readonly');
  ledger = null;
  if (!u) return;
  $('user-email').textContent = u.email || '';
  clearError($('login-error'));
  ledgerChosen = false;
  startShares(u);
  switchLedger(u.uid);
  loadRates();
  if (!u.emailVerified) checkVerified().catch(function (e) { console.error(e); });
});

// ================= 即時同步 =================

function stopLedger() {
  unsubs.forEach(function (f) { f(); });
  unsubs = [];
  clearTimeout(retryTimer);
  retryTimer = null;
  clearLedgerData();
}

function listen(name, apply) {
  unsubs.push(onSnapshot(ledgerCol(name), function (snap) {
    apply(snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }));
    loaded[name] = true;
    openSharedIfMineIsEmpty();
    render();
  }, onListenError));
}

function startLedger() {
  unsubs.forEach(function (f) { f(); });
  unsubs = [];
  const byCreated = function (a, b) { return (a.createdAt || '').localeCompare(b.createdAt || ''); };
  const byId = function (docs) { return Object.fromEntries(docs.map(function (d) { return [d.id, d]; })); };
  listen('accounts', function (docs) { accounts = docs.sort(byCreated); });
  listen('transactions', function (docs) {
    txs = docs;
    if (!loaded.transactions) setMonths(defaultMonth(txs, localToday()));   // 剛打開帳本
  });
  listen('budgets', function (docs) { budgets = Object.fromEntries(docs.map(function (d) { return [d.id, d.amount]; })); });
  listen('trades', function (docs) { trades = docs; });
  listen('prices', function (docs) { prices = byId(docs); });
  listen('fx', function (docs) { fxList = docs; });
  listen('installments', function (docs) { installments = docs.sort(byCreated); });
  listen('wishlist', function (docs) { wishes = docs.sort(function (a, b) { return (b.addedAt || '').localeCompare(a.addedAt || ''); }); });
  listen('reviews', function (docs) { reviews = byId(docs); });
  unsubs.push(onSnapshot(ledgerDoc('settings', 'profile'), function (snap) {
    wage = snap.exists() && Number.isInteger(snap.data().hourlyWage) ? snap.data().hourlyWage : null;
    if (document.activeElement !== $('wage')) $('wage').value = wage ? String(wage) : '';
    render();
  }, onListenError));
}

// 監聽被拒（例如規則剛更新、還沒生效）時，Firestore 會停止監聽；隔 5 秒全部重連，最多 3 次
let listenRetries = 0;
let retryTimer = null;
function onListenError(e) {
  if (e && e.code === 'permission-denied') {
    if (retryTimer) return;   // 好幾個監聽同時被拒，只安排一次重連
    if (listenRetries < 3) {
      listenRetries += 1;
      retryTimer = setTimeout(function () { retryTimer = null; if (ledger) startLedger(); }, 5000);
      return;
    }
    if (ledger && ledger.role !== 'owner') {
      toast('讀不到這本帳本，可能已經停止分享');
      switchLedger(user.uid);
      return;
    }
  }
  toast(dbError(e));
}

// ================= Story #19：共用帳本 =================

function canWrite() {
  return !!ledger && ledger.role !== 'viewer';
}

// 開啟某個人的帳本；找不到分享紀錄就開自己的
function switchLedger(uid) {
  const s = sharedToMe.find(function (x) { return x.ownerUid === uid; });
  ledger = s ? { uid: s.ownerUid, email: s.ownerEmail, role: s.role } : { uid: user.uid, email: user.email || '', role: 'owner' };
  stopLedger();
  listenRetries = 0;
  startLedger();
  resetForms();
  renderLedgerBar();
  route();
}

function renderLedgerBar() {
  // 只能看的時候，所有新增、修改、刪除的按鈕與表單都不顯示（firestore.rules 也會擋）
  document.body.classList.toggle('readonly', !canWrite());
  $('ledger-bar').hidden = sharedToMe.length === 0;
  const options = [{ value: user.uid, label: '我的帳本' }].concat(sharedToMe.map(function (s) {
    return { value: s.ownerUid, label: s.ownerEmail + ' 的帳本' };
  }));
  fillSelect($('ledger-select'), options);
  $('ledger-select').value = ledger.uid;
  $('ledger-role').textContent = ledger.role === 'owner' ? '' : ledger.role === 'viewer' ? '可讀：只能看' : '可寫';
  $('ledger-role').className = 'role ' + ledger.role;
}

$('ledger-select').addEventListener('change', function () {
  ledgerChosen = true;
  switchLedger($('ledger-select').value);
});

// 自己還沒記過帳、又有人分享帳本給我，就直接打開那一本
function openSharedIfMineIsEmpty() {
  if (ledgerChosen || !ledger || ledger.role !== 'owner' || sharedToMe.length === 0) return;
  if (!loaded.accounts || !loaded.transactions || !loaded.trades || !loaded.fx) return;
  if (accounts.length + txs.length + trades.length + fxList.length > 0) return;
  ledgerChosen = true;
  switchLedger(sharedToMe[0].ownerUid);
  toast('已打開 ' + ledger.email + ' 分享給你的帳本');
}

function stopShares() {
  shareUnsubs.forEach(function (f) { f(); });
  shareUnsubs = [];
  myShares = [];
  sharedToMe = [];
}

function startShares(u) {
  stopShares();
  const byEmail = function (a, b) { return (a.createdAt || '').localeCompare(b.createdAt || ''); };
  const rows = function (snap) { return snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }).sort(byEmail); };
  const fail = function (e) { console.error(e); };
  shareUnsubs.push(onSnapshot(query(collection(db, 'shares'), where('ownerUid', '==', u.uid)), function (snap) {
    myShares = rows(snap);
    render();
  }, fail));
  if (!u.emailVerified || !u.email) return;   // Email 沒驗證，規則不會讓他讀
  shareUnsubs.push(onSnapshot(query(collection(db, 'shares'), where('email', '==', u.email.toLowerCase())), function (snap) {
    sharedToMe = rows(snap);
    if (!ledger) return;
    if (ledger.role !== 'owner') {
      const s = sharedToMe.find(function (x) { return x.ownerUid === ledger.uid; });
      if (!s) { toast('對方已經停止分享這本帳本'); switchLedger(user.uid); return; }
      ledger.role = s.role;
    }
    renderLedgerBar();
    openSharedIfMineIsEmpty();
    render();
  }, fail));
}

// 點過驗證信之後，要重新整理帳號狀態與登入憑證，規則才認得
async function checkVerified() {
  const u = auth.currentUser;
  if (!u) return false;
  await u.reload();
  if (!u.emailVerified) return false;
  await u.getIdToken(true);
  clearError($('share-error'), $('share-form'));
  startShares(u);
  render();
  return true;
}

$('verify-btn').addEventListener('click', async function () {
  const btn = $('verify-btn');
  btn.disabled = true;
  try {
    auth.languageCode = 'zh-TW';
    await sendEmailVerification(auth.currentUser);
    $('verify-msg').textContent = '已寄到 ' + auth.currentUser.email + '，請點信裡的連結（也看一下垃圾郵件）。';
  } catch (e) {
    $('verify-msg').textContent = authErrorText(e.code);
  } finally {
    btn.disabled = false;
  }
});

$('verify-check').addEventListener('click', async function () {
  try {
    if (await checkVerified()) toast('Email 已驗證');
    else $('verify-msg').textContent = '還沒驗證，請先點信裡的連結。';
  } catch (e) {
    $('verify-msg').textContent = authErrorText(e.code);
  }
});

$('share-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('share-error');
  clearError(box, $('share-form'));
  if (!user.emailVerified) return showError(box, '請先驗證你的 Email，才能分享帳本', null);
  const r = validateShare({ email: $('share-email').value, role: $('share-role').value }, user.email, myShares);
  if (r.error) return showError(box, r.error, { email: $('share-email'), role: $('share-role') }[r.field]);
  await submit($('share-form'), box, async function () {
    await save(setDoc(doc(db, 'shares', shareId(user.uid, r.value.email)), {
      ownerUid: user.uid, ownerEmail: user.email, email: r.value.email, role: r.value.role, createdAt: now()
    }));
    $('share-email').value = '';
    toast('已分享給 ' + r.value.email + '（' + ROLES[r.value.role] + '）');
  });
});

function renderShare() {
  const others = ledger && ledger.role !== 'owner';   // 正在看別人的帳本時，這一頁管的還是自己的
  $('share-owner').hidden = !others;
  $('share-owner').textContent = others ? '上面開著的是 ' + ledger.email + ' 的帳本，這一頁設定的是你自己的帳本。' : '';
  $('verify-panel').hidden = user.emailVerified;
  $('share-empty').hidden = myShares.length > 0;
  $('share-list').replaceChildren.apply($('share-list'), myShares.map(function (s) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', s.email), el('div', 'meta', s.role === 'viewer' ? '只能看，不能新增、修改、刪除' : '可以新增和刪除，但不能管理分享'));
    const select = el('select', 'inline-select');
    select.setAttribute('aria-label', s.email + ' 的權限');
    fillSelect(select, Object.keys(ROLES).map(function (k) { return { value: k, label: ROLES[k] }; }));
    select.value = s.role;
    select.addEventListener('change', function () {
      save(updateDoc(doc(db, 'shares', s.id), { role: select.value }))
        .then(function () { toast(s.email + ' 改成' + ROLES[select.value]); })
        .catch(function (e) { toast(dbError(e)); });
    });
    const right = el('div', 'right');
    right.append(select, button('link-btn danger', '取消分享', function () {
      if (!confirm('要停止分享給 ' + s.email + ' 嗎？')) return;
      deleteDoc(doc(db, 'shares', s.id)).then(function () { toast('已取消分享'); }).catch(function (e) { toast(dbError(e)); });
    }));
    li.append(main, right);
    return li;
  }));
  $('shared-empty').hidden = sharedToMe.length > 0;
  $('shared-list').replaceChildren.apply($('shared-list'), sharedToMe.map(function (s) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', s.ownerEmail + ' 的帳本'), el('div', 'meta', ROLES[s.role]));
    if (ledger && ledger.uid === s.ownerUid) li.append(main, el('span', 'muted', '正在看'));
    else li.append(main, button('link-btn', '打開', function () { ledgerChosen = true; location.hash = '#overview'; switchLedger(s.ownerUid); }));
    return li;
  }));
}

// ================= Story #17：匯率（ExchangeRate-API 免費版，不用金鑰，每天更新一次） =================

const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
const RATE_KEY = 'fxRates';

// 同一天只查一次；連不上就用上次存的，並標示日期
async function loadRates() {
  const today = localToday();
  try {
    const cached = JSON.parse(localStorage.getItem(RATE_KEY));
    if (cached && cached.rates && cached.date) { rates = cached.rates; ratesDate = cached.date; render(); }
  } catch (e) { /* 讀不到就重新查 */ }
  if (rates && ratesDate === today) return;
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, 6000);
  try {
    const res = await fetch(RATE_URL, { signal: controller.signal });
    const data = res.ok ? await res.json() : null;
    const next = data && data.result === 'success' ? ratesFromUsdTable(data.rates) : null;
    if (next) {
      rates = next;
      ratesDate = today;
      try { localStorage.setItem(RATE_KEY, JSON.stringify({ rates: rates, date: today })); } catch (e) { /* 存不了也沒關係 */ }
    }
  } catch (e) {
    console.error('取不到匯率', e);
  } finally {
    clearTimeout(timer);
    render();
  }
}

// 每一組「1 美元＝33 元」放在自己的 span，換行時不會被拆開
function showRates(box, currencies) {
  if (currencies.length === 0) return box.replaceChildren();
  if (!rates) return box.replaceChildren('匯率暫缺，外幣和美股先不換算。');
  const parts = ['匯率：'];
  currencies.filter(function (c) { return rates[c]; }).forEach(function (c, i) {
    if (i > 0) parts.push('、');
    parts.push(el('span', 'nowrap', '1 ' + CURRENCIES[c] + '＝' + rates[c] + ' 元'));
  });
  parts.push(el('span', 'nowrap', '（' + slashDate(ratesDate) + ' 取得）'));
  box.replaceChildren.apply(box, parts);
}

// ================= 畫面切換 =================

function currentView() {
  const v = location.hash.replace('#', '');
  return VIEWS.includes(v) ? v : 'overview';
}

function route() {
  if (!user || !ledger) return;
  const v = currentView();
  if (v !== 'tx') pendingWishId = null;   // 離開記帳頁，就不再把下一筆當成想買清單的那一項
  VIEWS.forEach(function (name) { $('view-' + name).hidden = name !== v; });
  document.querySelectorAll('.tabs a').forEach(function (a) {
    a.classList.toggle('active', a.dataset.view === v);
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  render();
}

window.addEventListener('hashchange', function () { route(); window.scrollTo(0, 0); });

let resizeTimer = null;
window.addEventListener('resize', function () {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function () { render(); if (currentView() === 'sim') drawSimulation(); }, 200);
});

function render() {
  if (!user || !ledger) return;
  const v = currentView();
  if (v === 'overview') renderOverview();
  if (v === 'tx') { refreshTxSelects(); renderTxList(); renderImport(); }
  if (v === 'report') renderReport();
  if (v === 'budget') renderBudgets();
  if (v === 'invest') renderInvest();
  if (v === 'sim') renderInstallments();
  if (v === 'health') renderHealth();
  if (v === 'wish') renderWishes();
  if (v === 'accounts') renderAccounts();
  if (v === 'share') renderShare();
}

// 記帳、月報、預算看同一個月
function setMonths(month) {
  ['tx-month', 'report-month', 'budget-month'].forEach(function (id) { $(id).value = month; });
}

function resetForms() {
  ['tx-date', 'trade-date', 'fx-date', 'ins-first'].forEach(function (id) { $(id).value = localToday(); });
  setMonths(monthOf(localToday()));
  $('ai-tx-msg').textContent = TX_AI_HINT;
  $('review-msg').textContent = REVIEW_HINT;
  $('quote-msg').hidden = true;
  closeImport();
}

function fillSelect(select, options) {
  const prev = select.value;
  select.replaceChildren();
  options.forEach(function (o) {
    const opt = el('option', '', o.label);
    opt.value = o.value;
    select.append(opt);
  });
  if (options.some(function (o) { return o.value === prev; })) select.value = prev;
}

fillSelect($('fx-currency'), CURRENCY_ORDER.map(function (c) { return { value: c, label: CURRENCIES[c] + '（' + c + '）' }; }));

// ================= 資產的共同計算 =================

function stockNow() { return portfolio(holdingsFrom(trades), prices, rates); }
function fxNow() { return fxSummary(fxHoldings(fxList), rates); }
function installmentsLeft() { return installmentsRemaining(installments, localToday()); }

// ================= Story #2：帳戶 =================

$('acc-type').addEventListener('change', function () {
  $('acc-opening-label').textContent = $('acc-type').value === 'credit' ? '目前已刷未繳（元）' : '目前餘額（元）';
});

$('account-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('account-error');
  clearError(box, $('account-form'));
  const r = validateAccount({ name: $('acc-name').value, type: $('acc-type').value, opening: $('acc-opening').value }, accounts);
  if (r.error) return showError(box, r.error, { name: $('acc-name'), type: $('acc-type'), opening: $('acc-opening') }[r.field]);
  await submit($('account-form'), box, async function () {
    await save(addDoc(ledgerCol('accounts'), Object.assign({}, r.value, { createdAt: now() })));
    $('acc-name').value = '';
    $('acc-opening').value = '';
    toast('已新增帳戶：' + r.value.name);
  });
});

function renderAccounts() {
  const list = $('acc-list');
  list.replaceChildren();
  $('acc-empty').hidden = !loaded.accounts || accounts.length > 0;
  const bal = balances(accounts, txs);
  accounts.forEach(function (a) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', a.name), el('div', 'meta', ACCOUNT_TYPES[a.type].label + '・期初 ' + money(a.opening)));
    const right = el('div', 'right');
    if (isLiability(a)) right.append(el('span', 'tag', '負債'));
    right.append(el('span', 'amount' + (isLiability(a) ? ' neg' : ''), money(bal.get(a.id))));
    right.append(button('link-btn danger write', '刪除', function () {
      const n = txCountByAccount(txs, a.id);
      if (n > 0) return showError($('account-error'), '這個帳戶還有 ' + n + ' 筆紀錄，要先刪掉才能刪帳戶', null);
      removeAfterConfirm('要刪除帳戶「' + a.name + '」嗎？', 'accounts', a.id, '已刪除帳戶');
    }));
    li.append(main, right);
    list.append(li);
  });
}

// ================= Story #3：記帳 =================

function accountOptions(select, options) {
  const fresh = select.options.length <= 1;
  fillSelect(select, [{ value: '', label: '請選擇' }].concat(options));
  if (fresh && options.length > 0) select.value = options[0].value;   // 第一次載入時預設第一個帳戶
}

function refreshTxSelects() {
  const type = radio('tx-form', 'tx-type');
  const options = accounts.map(function (a) { return { value: a.id, label: a.name }; });
  accountOptions($('tx-account'), options);
  accountOptions($('tx-to'), options);
  if (type === 'transfer' && $('tx-to').value !== '' && $('tx-to').value === $('tx-account').value && options.length > 1) {
    $('tx-to').value = options.find(function (o) { return o.value !== $('tx-account').value; }).value;
  }
  const cats = type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  fillSelect($('tx-category'), cats.map(function (c) { return { value: c, label: c }; }));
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
  const r = validateTransaction({
    type: radio('tx-form', 'tx-type'), amount: $('tx-amount').value, date: $('tx-date').value,
    accountId: $('tx-account').value, toAccountId: $('tx-to').value,
    category: $('tx-category').value, item: $('tx-item').value, note: $('tx-note').value
  }, accounts);
  if (r.error) {
    const fields = { amount: $('tx-amount'), date: $('tx-date'), account: $('tx-account'), toAccount: $('tx-to'), category: $('tx-category') };
    return showError(box, r.error, fields[r.field] || null);
  }
  const t = r.value;
  t.source = txSource;
  if (t.type === 'expense') t.mood = radio('tx-form', 'tx-mood');   // Story #15
  // Story #14：從想買清單帶來的，品名沒改才把那一項標成「買了」
  const wish = wishes.find(function (w) { return w.id === pendingWishId && t.type === 'expense' && t.item === w.name; });
  // Story #6：這一筆讓分類超支時，提示一起說。要在存檔前算：存檔後即時同步會先把這筆加進 txs
  let note = '';
  if (t.type === 'expense') {
    const s = budgetStatus(budgets, txs.concat([t]), monthOf(t.date)).find(function (b) { return b.category === t.category; });
    if (s && s.level === 'over') note = '，' + s.category + '已超支 ' + money(s.over) + ' 元';
  }
  await submit($('tx-form'), box, async function () {
    await save(addDoc(ledgerCol('transactions'), Object.assign({}, t, { createdAt: now() })));
    ['tx-amount', 'tx-item', 'tx-note', 'ai-text'].forEach(function (id) { $(id).value = ''; });
    $('tx-form').querySelector('input[name="tx-mood"][value="normal"]').checked = true;
    txSource = 'manual';
    pendingWishId = null;
    $('ai-tx-msg').textContent = TX_AI_HINT;
    if (wish) {
      updateDoc(ledgerDoc('wishlist', wish.id), { status: 'bought', endedAt: localToday() }).catch(function (e) { toast(dbError(e)); });
    }
    toast('已新增' + TX_TYPES[t.type] + ' ' + money(t.amount) + ' 元' + note);
    setMonths(monthOf(t.date));
    renderTxList();
  });
});

// ---------- Story #20：搜尋、篩選、匯出 ----------

['tx-month', 'tx-all', 'tx-filter-cat', 'tx-filter-acc'].forEach(function (id) { $(id).addEventListener('change', renderTxList); });
$('tx-query').addEventListener('input', renderTxList);

function txFilter() {
  return {
    month: $('tx-all').checked ? null : ($('tx-month').value || monthOf(localToday())),
    query: $('tx-query').value, category: $('tx-filter-cat').value, accountId: $('tx-filter-acc').value
  };
}

function downloadCsv(rows, fileName) {
  // 開頭的 BOM 讓 Excel 認得是 UTF-8，中文才不會變亂碼
  const blob = new Blob(['\ufeff' + toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
}

$('tx-export').addEventListener('click', function () {
  const f = txFilter();
  const rows = filterTxs(txs, f);
  if (rows.length === 0) return toast('沒有可以匯出的紀錄');
  downloadCsv(txCsvRows(rows, accountName), '記一筆_' + (f.month || '全部') + '.csv');
  toast('已匯出 ' + rows.length + ' 筆');
});

function renderTxList() {
  const cats = Array.from(new Set(EXPENSE_CATEGORIES.concat(INCOME_CATEGORIES)));
  fillSelect($('tx-filter-cat'), [{ value: '', label: '全部分類' }].concat(cats.map(function (c) { return { value: c, label: c }; })));
  fillSelect($('tx-filter-acc'), [{ value: '', label: '全部帳戶' }].concat(accounts.map(function (a) { return { value: a.id, label: a.name }; })));
  const f = txFilter();
  $('tx-month').disabled = f.month === null;
  const rows = filterTxs(txs, f);
  const sum = function (type) { return rows.reduce(function (s, t) { return t.type === type ? s + t.amount : s; }, 0); };
  $('tx-summary').textContent = rows.length === 0 ? '' : '共 ' + rows.length + ' 筆・收入 ' + money(sum('income')) + '・支出 ' + money(sum('expense'));
  $('tx-empty').hidden = !loaded.transactions || rows.length > 0;
  $('tx-empty').textContent = f.query || f.category || f.accountId ? '沒有符合條件的紀錄。' : '這個月還沒有記帳。';
  const list = $('tx-list');
  list.replaceChildren();
  let lastDay = '';
  rows.forEach(function (t) {
    if (t.date !== lastDay) {
      lastDay = t.date;
      list.append(el('li', 'day', (f.month ? '' : t.date.slice(0, 4) + '/') + shortDate(t.date)));
    }
    const li = el('li');
    const main = el('div', 'main');
    const title = t.item || (t.type === 'transfer' ? '轉帳' : t.category);
    const meta = [t.type === 'transfer' ? accountName(t.accountId) + ' → ' + accountName(t.toAccountId) : t.category + '・' + accountName(t.accountId)];
    if (t.note) meta.push(t.note);
    if (t.type === 'expense' && t.mood && t.mood !== 'normal') meta.push(MOODS[t.mood]);
    const hrs = t.type === 'expense' ? hoursOf(t.amount, wage) : null;   // Story #13
    if (hrs !== null) meta.push('≈ ' + hrs + ' 小時');
    if (t.source === 'ai-text') meta.push('AI 一句話');
    if (t.source === 'ai-receipt') meta.push('AI 發票');
    main.append(el('div', 'title', title), el('div', 'meta', meta.join('・')));
    const right = el('div', 'right');
    const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '';
    right.append(el('span', 'amount' + (t.type === 'income' ? ' pos' : t.type === 'expense' ? ' neg' : ''), sign + money(t.amount)));
    right.append(button('link-btn danger write', '刪除', function () {
      removeAfterConfirm('要刪除「' + title + '」' + money(t.amount) + ' 元嗎？', 'transactions', t.id);
    }));
    li.append(main, right);
    list.append(li);
  });
}

// ================= Story #23：匯入 CSV =================

let importText = null;         // 檔案內容；null＝沒有正在預覽的檔案
let importPicks = new Map();   // 使用者自己勾選或取消的列：列號 → 要不要匯入
let importSaving = false;      // 儲存中不重畫，避免剛存的紀錄馬上被標成重複

function closeImport() {
  importText = null;
  importPicks = new Map();
  $('import-file').value = '';
  $('import-preview').hidden = true;
  $('import-list').replaceChildren();
  clearError($('import-error'));
}

function importRows() {
  return readImport(importText, accounts, txs, $('import-acc').value);
}

// 可以匯入的預設勾選，重複的預設不勾，有問題的不能勾
function isPicked(r) {
  if (r.status === 'error') return false;
  return importPicks.has(r.line) ? importPicks.get(r.line) : r.status === 'ok';
}

$('import-sample').addEventListener('click', function () {
  downloadCsv(sampleRows(accounts.length > 0 ? accounts[0].name : '現金', localToday()), '記一筆_匯入範例.csv');
});

$('import-file').addEventListener('change', async function () {
  const box = $('import-error');
  const file = $('import-file').files[0];
  if (!file) return closeImport();
  clearError(box);
  importText = null;
  importPicks = new Map();
  $('import-preview').hidden = true;
  if (accounts.length === 0) return showError(box, '請先到「帳戶」新增至少一個帳戶', null);
  if (/\.xlsx?$/i.test(file.name)) return showError(box, '這是 Excel 檔，請先在 Excel 另存成 CSV', null);
  if (file.size > IMPORT_MAX_BYTES) return showError(box, '檔案太大，最多 1 MB', null);
  try {
    importText = decodeCsv(await file.arrayBuffer());
  } catch (e) {
    return showError(box, '讀不到這個檔案，請重新選擇', null);
  }
  renderImport();
});

$('import-acc').addEventListener('change', renderImport);
$('import-cancel').addEventListener('click', closeImport);

function renderImport() {
  if (importText === null || importSaving) return;
  fillSelect($('import-acc'), accounts.map(function (a) { return { value: a.id, label: a.name }; }));
  const r = importRows();
  if (r.error) {
    closeImport();
    return showError($('import-error'), r.error, null);
  }
  const count = function (status) { return r.rows.filter(function (x) { return x.status === status; }).length; };
  const parts = ['共 ' + r.rows.length + ' 筆', '可匯入 ' + count('ok')];
  if (count('dup') > 0) parts.push('重複 ' + count('dup'));
  if (count('error') > 0) parts.push('有問題 ' + count('error'));
  $('import-summary').textContent = parts.join('・');
  $('import-acc-wrap').hidden = !r.needAccount;

  const list = $('import-list');
  list.replaceChildren();
  r.rows.forEach(function (row) {
    const t = row.value;
    const li = el('li');
    const label = el('label', 'check main');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = isPicked(row);
    cb.disabled = row.status === 'error';
    cb.addEventListener('change', function () {
      importPicks.set(row.line, cb.checked);
      updateImportButton(r.rows);
    });
    const text = el('span');
    const meta = ['第 ' + row.line + ' 列'];
    if (t) {
      meta.push(shortDate(t.date), t.type === 'transfer' ? accountName(t.accountId) + ' → ' + accountName(t.toAccountId) : t.category + '・' + accountName(t.accountId));
    }
    text.append(el('span', 'title', row.title), el('span', 'meta', meta.join('・')));
    if (row.message) text.append(el('span', row.status === 'error' ? 'meta neg' : 'meta', row.message));
    label.append(cb, text);
    const right = el('div', 'right');
    if (row.status === 'dup') right.append(el('span', 'tag plain', '重複'));
    if (row.status === 'error') right.append(el('span', 'tag', '有問題'));
    if (t) {
      const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '';
      right.append(el('span', 'amount' + (t.type === 'income' ? ' pos' : t.type === 'expense' ? ' neg' : ''), sign + money(t.amount)));
    }
    li.append(label, right);
    list.append(li);
  });
  updateImportButton(r.rows);
  $('import-preview').hidden = false;
}

function updateImportButton(rows) {
  const n = rows.filter(isPicked).length;
  $('import-save').textContent = '匯入 ' + n + ' 筆';
  $('import-save').disabled = n === 0;
}

$('import-save').addEventListener('click', async function () {
  const box = $('import-error');
  clearError(box);
  const chosen = importRows().rows.filter(isPicked).map(function (r) { return r.value; });
  if (chosen.length === 0) return;
  importSaving = true;
  $('import-save').disabled = $('import-cancel').disabled = $('import-file').disabled = true;
  // 一次寫入：全部成功或全部失敗，不會只進一半。建立時間錯開，讓同一天的順序和檔案一樣
  const batch = writeBatch(db);
  const base = Date.now();
  chosen.forEach(function (t, i) {
    batch.set(doc(ledgerCol('transactions')), Object.assign({}, t, { createdAt: new Date(base - i).toISOString() }));
  });
  let failed = null;
  try { await save(batch.commit()); } catch (e) { failed = e; }
  importSaving = false;
  $('import-cancel').disabled = $('import-file').disabled = false;
  if (failed) {
    renderImport();   // 逾時但其實有存進去的，會變成「重複」，不會再匯入一次
    return showError(box, dbError(failed), null);
  }
  closeImport();
  setMonths(monthOf(chosen.map(function (t) { return t.date; }).sort().pop()));
  renderTxList();
  toast('已匯入 ' + chosen.length + ' 筆');
});

// ================= AI 共用（Firebase AI Logic，程式裡沒有 Gemini API key） =================

const AI_SDK_URL = 'https://www.gstatic.com/firebasejs/13.5.1/firebase-ai.js';  // 和其他 Firebase 模組同版本
let aiModule = null;

async function askGemini(content, options) {
  if (!navigator.onLine) throw { code: 'unavailable' };
  if (!aiModule) aiModule = import(AI_SDK_URL).catch(function (e) { aiModule = null; throw e; });   // 用到才載入
  const m = await aiModule;
  const model = m.getGenerativeModel(m.getAI(app, { backend: new m.GoogleAIBackend() }), Object.assign({ model: AI_MODEL }, options));
  let timer;
  const timeout = new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error('Gemini 逾時')); }, 45000); });
  try {
    const result = await Promise.race([model.generateContent(content), timeout]);
    return result.response.text();
  } finally {
    clearTimeout(timer);
  }
}

function jsonMode(schema, temperature) {
  return { generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: temperature || 0 } };
}

// ================= Story #8、#9：AI 填記帳表單 =================

function fillTxForm(v, source) {
  $('tx-form').querySelector('input[name="tx-type"][value="' + v.type + '"]').checked = true;
  refreshTxSelects();
  $('tx-amount').value = String(v.amount);
  $('tx-date').value = v.date;
  // 對不到帳戶就留空讓人自己選；只有一個帳戶時直接選它
  $('tx-account').value = v.accountId || (accounts.length === 1 ? accounts[0].id : '');
  if (v.type === 'transfer') $('tx-to').value = v.toAccountId;
  else $('tx-category').value = v.category;
  $('tx-item').value = v.item;
  $('tx-note').value = '';
  txSource = source;
  clearError($('tx-error'), $('tx-form'));
  $('tx-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('ai-text-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const msg = $('ai-tx-msg');
  const sentence = $('ai-text').value.trim();
  if (sentence === '') { msg.textContent = '請先輸入一句話，例如「昨天午餐便當 120 用現金」'; $('ai-text').focus(); return; }
  const btn = $('ai-text-btn');
  btn.disabled = true;
  msg.textContent = '解析中…';
  try {
    const names = accounts.map(function (a) { return a.name; });
    const text = await askGemini(sentencePrompt(sentence, names, localToday()), jsonMode(SENTENCE_SCHEMA));
    const r = parseSentence(text, accounts, localToday());
    if (r.error) { msg.textContent = r.error; return; }
    fillTxForm(r.value, 'ai-text');   // 原句留著方便對照，存檔後才清掉
    msg.textContent = '已填進下面的表單' + ($('tx-account').value === '' ? '，帳戶對不到，請自己選' : '') + '，確認後按「新增」。';
  } catch (e) {
    console.error('一句話記帳失敗：', e);
    msg.textContent = isRateLimited(e) ? RATE_LIMIT_TEXT : '暫時無法解析，請手動輸入';
  } finally {
    btn.disabled = false;
  }
});

// 重新存成 1600px 以內的 JPG 再送出：比較省流量，也會去掉照片裡的拍攝地點
async function photoPart(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { inlineData: { mimeType: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.88).split(',')[1] } };
}

$('ai-photo').addEventListener('change', async function () {
  const input = $('ai-photo');
  const file = input.files[0];
  if (!file) return;
  const msg = $('ai-tx-msg');
  const problem = checkPhoto(file);
  if (problem) { msg.textContent = problem; input.value = ''; return; }
  input.disabled = true;
  msg.textContent = '辨識中…';
  try {
    let part;
    try { part = await photoPart(file); } catch (e) { msg.textContent = '請選 5 MB 以內的 JPG 或 PNG'; return; }
    const text = await askGemini([receiptPrompt(localToday()), part], jsonMode(RECEIPT_SCHEMA));
    const r = parseReceipt(text, localToday());
    if (r.error) { msg.textContent = r.error; return; }
    fillTxForm(r.value, 'ai-receipt');
    msg.textContent = '已讀取「' + file.name + '」並填進下面的表單' + (r.warning ? '。' + r.warning : '') + ($('tx-account').value === '' ? '，請選帳戶' : '') + '，確認後按「新增」。';
  } catch (e) {
    console.error('發票辨識失敗：', e);
    msg.textContent = isRateLimited(e) ? RATE_LIMIT_TEXT : '暫時無法辨識，請手動輸入';
  } finally {
    input.disabled = false;
    input.value = '';
  }
});

// ================= Story #4：資產總覽 =================

// 只有一筆時不寫小計，免得同一個數字出現兩次
function groupPanel(label, sum, rows) {
  const panel = el('div', 'panel');
  const ul = el('ul', 'ledger');
  rows.forEach(function (r) {
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', r.name));
    if (r.meta) main.append(el('div', 'meta', r.meta));
    li.append(main, el('span', 'amount' + (r.neg ? ' neg' : ''), r.amount));
    ul.append(li);
  });
  panel.append(ul);
  return [el('p', 'group-title', label + (rows.length > 1 ? '　' + sum : '')), panel];
}

function twd(n) { return n === null ? '匯率暫缺' : money(n); }

function renderOverview() {
  const pf = stockNow();
  const fx = fxNow();
  const s = assetSummary(accounts, txs, pf, fx, installmentsLeft());
  $('ov-net').replaceChildren(money(s.net), el('small', '', '元'));
  $('ov-net').classList.toggle('negative', s.net < 0);
  $('ov-assets').textContent = money(s.assets);
  $('ov-liabilities').textContent = money(s.liabilities);
  $('ov-missing').hidden = !pf.missingRate && !fx.missingRate;
  const empty = accounts.length + trades.length + fxList.length === 0;
  $('ov-empty').hidden = !loaded.accounts || !empty;
  $('ov-mix').hidden = s.assets <= 0;
  if (s.assets > 0) segmentBar($('ov-mix-bar'), s.parts.map(function (p, i) { return { label: p.label, value: p.value, cls: 'c' + (i + 1) }; }));
  const used = new Set(fx.rows.map(function (r) { return r.currency; }));
  if (pf.rows.some(function (r) { return r.currency === 'USD'; })) used.add('USD');
  showRates($('ov-rate'), CURRENCY_ORDER.filter(function (c) { return used.has(c); }));

  const box = $('ov-groups');
  box.replaceChildren();
  ACCOUNT_TYPE_ORDER.forEach(function (type) {
    const group = accounts.filter(function (a) { return a.type === type; });
    if (group.length === 0) return;
    const debt = ACCOUNT_TYPES[type].liability;
    const sum = group.reduce(function (n, a) { return n + s.balances.get(a.id); }, 0);
    box.append.apply(box, groupPanel(ACCOUNT_TYPES[type].label + (debt ? '（負債）' : ''), money(sum), group.map(function (a) {
      return { name: a.name, amount: money(s.balances.get(a.id)), neg: debt };
    })));
  });
  Object.keys(MARKETS).forEach(function (cur) {
    const rows = pf.rows.filter(function (r) { return r.currency === cur; });
    if (rows.length === 0) return;
    box.append.apply(box, groupPanel(MARKETS[cur].label, cur === 'TWD' ? money(pf.tw) : twd(pf.missingRate ? null : pf.us), rows.map(function (r) {
      return { name: r.code + ' ' + r.name, meta: r.shares.toLocaleString('en-US') + ' 股' + (cur === 'TWD' ? '' : '・' + centsText(r.valueCents) + ' ' + MARKETS[cur].unit), amount: twd(r.value) };
    })));
  });
  if (fx.rows.length > 0) {
    box.append.apply(box, groupPanel('外幣', twd(fx.missingRate ? null : fx.value), fx.rows.map(function (r) {
      return { name: CURRENCIES[r.currency], meta: centsText(r.cents) + ' ' + r.currency, amount: twd(r.value) };
    })));
  }
  if (installments.length > 0) {
    box.append.apply(box, groupPanel('分期（負債）', money(s.installments), installments.map(function (p) {
      const st = installmentStatus(p, localToday());
      return { name: p.name, meta: '已繳 ' + st.paid + '／' + st.months + ' 期', amount: money(st.remaining), neg: true };
    })));
  }
}

// ================= Story #5：月報表 =================

$('report-month').addEventListener('change', renderReport);

function reportMonth() {
  return $('report-month').value || monthOf(localToday());
}

function renderReport() {
  const month = reportMonth();
  const r = monthReport(txs, month);
  const empty = r.count === 0;
  $('report-empty').hidden = !empty;
  $('report-body').hidden = empty;
  $('review-panel').hidden = empty;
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
  if (hrs !== null) $('rp-hours').textContent = '本月支出 ' + money(r.expense) + ' 元，等於工作 ' + hrs + ' 小時';
  // Story #15
  const ms = moodStats(txs, month);
  $('rp-mood').textContent = ms.count === 0 ? '這個月沒有衝動消費'
    : '衝動消費 ' + ms.count + ' 筆、' + money(ms.amount) + ' 元，占支出 ' + ms.pct + '%；最容易衝動的是' + ms.topDay;

  const ul = $('rp-cats');
  ul.replaceChildren();
  if (r.categories.length === 0) ul.append(el('li', 'muted', '這個月沒有支出'));
  const top = r.categories.length ? r.categories[0].amount : 1;
  r.categories.forEach(function (c) {
    const li = el('li');
    const bar = el('span', 'bar');
    const fill = el('span');
    fill.style.width = c.amount / top * 100 + '%';
    bar.append(fill);
    li.append(el('span', '', c.category), bar, el('span', 'num', money(c.amount)), el('span', 'num muted', c.pct + '%'));
    ul.append(li);
  });

  const daily = dailyExpense(txs, month);
  columnChart($('rp-daily'), {
    labels: daily.map(function (_, i) { return (i + 1) + '日'; }),
    tipLabels: daily.map(function (_, i) { return shortDate(month + '-' + String(i + 1).padStart(2, '0')); }),
    series: [{ name: '支出', cls: 'c2', values: daily }], showLabel: function (i) { return i === 0 || (i + 1) % 5 === 0; }, markMax: true,
    label: monthLabel(month) + '每天支出，最高一天 ' + money(Math.max.apply(null, daily)) + ' 元'
  });
  const trend = monthTrend(txs, month, 6);
  columnChart($('rp-trend'), {
    labels: trend.map(function (t) { return Number(t.month.slice(5)) + ' 月'; }),
    tipLabels: trend.map(function (t) { return monthLabel(t.month); }),
    series: [
      { name: '收入', cls: 'c1', values: trend.map(function (t) { return t.income; }) },
      { name: '支出', cls: 'c2', values: trend.map(function (t) { return t.expense; }) }
    ],
    label: '近 6 個月收入與支出'
  });
  renderReview(month);
}

// ================= Story #16：AI 月底回顧 =================

let reviewBusy = false;

function renderReview(month) {
  const body = $('review-body');
  const r = reviews[month];
  body.replaceChildren();
  if (r) {
    [['觀察', r.observations], ['下個月的建議', r.suggestions]].forEach(function (part) {
      const ol = el('ol', 'review');
      part[1].forEach(function (line) { ol.append(el('li', '', groupDigits(line))); });
      body.append(el('h3', '', part[0]), ol);
    });
    body.append(el('p', 'muted small', '產生時間 ' + new Date(r.createdAt).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })));
  }
  $('review-btn').textContent = reviewBusy ? '產生中…' : r ? '重新產生' : '產生本月回顧';
  $('review-btn').disabled = reviewBusy;
}

$('review-btn').addEventListener('click', async function () {
  const month = reportMonth();
  const target = ledger.uid;
  const stats = reviewStats(monthReport(txs, month), budgetStatus(budgets, txs, month), healthNow(), moodStats(txs, month));
  const msg = $('review-msg');
  reviewBusy = true;
  msg.textContent = REVIEW_HINT;
  renderReview(month);
  try {
    // 數字和月報對不起來就不採用，再請它重寫一次
    let result = parseReview(await askGemini(reviewPrompt(stats), jsonMode(REVIEW_SCHEMA)), stats);
    if (!result) {
      const again = '\n上一次寫了統計裡沒有的數字。這次只用統計裡的數字，沒把握就不要寫數字。';
      result = parseReview(await askGemini(reviewPrompt(stats) + again, jsonMode(REVIEW_SCHEMA, 0.5)), stats);
    }
    if (!result) throw new Error('回顧的格式或數字不符合月報');
    if (!ledger || ledger.uid !== target) return;   // 等待時已經換到別的帳本
    await save(setDoc(ledgerDoc('reviews', month), Object.assign({}, result, { createdAt: now() })));
    toast('已產生 ' + monthLabel(month) + ' 的回顧');
  } catch (e) {
    console.error('月底回顧失敗：', e);
    msg.textContent = isRateLimited(e) ? RATE_LIMIT_TEXT : '暫時無法產生回顧，請稍後再試';
  } finally {
    reviewBusy = false;
    if (ledger && currentView() === 'report') renderReport();
  }
});

// ================= Story #6：預算 =================

$('budget-month').addEventListener('change', renderBudgets);

function renderBudgets() {
  const status = budgetStatus(budgets, txs, $('budget-month').value || monthOf(localToday()));
  const ul = $('budget-list');
  if (ul.contains(document.activeElement)) return;   // 正在輸入時不要重畫，避免打字打到一半被清掉
  ul.replaceChildren();
  // 整頁用同一把尺（至少到 125%），超支的條會穿過 100% 的預算線
  const scale = Math.max(125, Math.ceil(Math.max.apply(null, status.map(function (x) { return x.pct; }).concat([0])) / 25) * 25);
  EXPENSE_CATEGORIES.forEach(function (c, i) {
    const li = el('li');
    const row = el('div', 'budget-row');
    const label = el('label', '', c);
    label.htmlFor = 'budget-' + i;
    const input = el('input');
    input.id = 'budget-' + i;
    input.type = 'text';
    input.inputMode = 'numeric';
    input.placeholder = '不設預算';
    input.dataset.category = c;
    input.disabled = !canWrite();
    input.value = budgets[c] ? String(budgets[c]) : '';
    row.append(label, input);
    li.append(row);
    const s = status.find(function (x) { return x.category === c; });
    if (s) {
      const box = el('div', 'budget-status ' + s.level);
      const bar = el('div', 'bar');
      const track = el('i', 'track');
      const fill = el('span');
      const limit = el('i', 'limit');
      track.style.width = limit.style.left = 100 / scale * 100 + '%';
      fill.style.width = s.pct / scale * 100 + '%';
      bar.append(track, fill, limit);
      box.append(bar, el('span', '', '已用 ' + money(s.spent) + ' / ' + money(s.budget) + ' 元（' + s.pct + '%）' +
        (s.level === 'over' ? '，超支 ' + money(s.over) + ' 元' : '')));
      li.append(box);
    }
    ul.append(li);
  });
}

$('budget-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('budget-error');
  clearError(box, $('budget-form'));
  const batch = writeBatch(db);
  for (const input of Array.from($('budget-list').querySelectorAll('input'))) {
    const r = parseBudget(input.value);
    if (r.error) return showError(box, input.dataset.category + '：' + r.error, input);
    const ref = ledgerDoc('budgets', input.dataset.category);
    if (r.value === null) batch.delete(ref);
    else batch.set(ref, { amount: r.value });
  }
  await submit($('budget-form'), box, async function () {
    await save(batch.commit());
    document.activeElement.blur();
    toast('已儲存預算');
    renderBudgets();
  });
});

// ================= Story #13：時薪設定 =================

$('wage-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('wage-error');
  clearError(box, $('wage-form'));
  const r = parseWage($('wage').value);
  if (r.error) return showError(box, r.error, $('wage'));
  await submit($('wage-form'), box, async function () {
    await save(setDoc(ledgerDoc('settings', 'profile'), { hourlyWage: r.value }));
    $('wage').blur();
    toast(r.value ? '已儲存時薪 ' + money(r.value) + ' 元' : '已取消時薪換算');
  });
});

// ================= Story #7：股票 =================

// 台灣的習慣：賺錢紅色、賠錢綠色
function gainClass(n) {
  return n > 0 ? 'up' : n < 0 ? 'down' : '';
}

function pctText(p) {
  return p === null ? '' : '（' + (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p).toFixed(2) + '%）';
}

function signedCents(cents) {
  return (cents > 0 ? '+' : '') + centsText(cents);
}

$('trade-currency').addEventListener('change', function () {
  const usd = $('trade-currency').value === 'USD';
  $('trade-price-label').textContent = '每股價格（' + (usd ? '美元' : '元') + '）';
  $('trade-code').placeholder = usd ? '例：MU' : '例：0050';
  $('trade-name').placeholder = usd ? '例：美光' : '例：元大台灣50';
});

$('trade-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('trade-error');
  clearError(box, $('trade-form'));
  const r = validateTrade({
    currency: $('trade-currency').value, code: $('trade-code').value, name: $('trade-name').value, side: radio('trade-form', 'trade-side'),
    date: $('trade-date').value, shares: $('trade-shares').value, price: $('trade-price').value
  }, trades);
  if (r.error) return showError(box, r.error, $('trade-' + r.field));
  await submit($('trade-form'), box, async function () {
    await save(addDoc(ledgerCol('trades'), Object.assign({}, r.value, { createdAt: now() })));
    ['trade-shares', 'trade-price'].forEach(function (id) { $(id).value = ''; });
    toast('已記錄' + (r.value.side === 'buy' ? '買進 ' : '賣出 ') + r.value.name + ' ' + r.value.shares + ' 股');
  });
});

function setPrice(code, cents, asOf, method) {
  return setDoc(ledgerDoc('prices', code), { priceCents: cents, asOf: asOf, method: method, updatedAt: now() });
}

function renderInvest() {
  const pf = stockNow();
  $('inv-empty').hidden = !loaded.trades || pf.rows.length > 0;
  $('inv-summary').hidden = pf.rows.length === 0;
  $('inv-value').textContent = money(pf.value);
  $('inv-cost').textContent = money(pf.cost);
  $('inv-gain').replaceChildren(signedMoney(pf.gain), el('small', '', pctText(pf.gainPct)));
  $('inv-gain').className = gainClass(pf.gain);
  $('inv-missing').hidden = !pf.missingRate;
  renderFx();
  renderQuotes(pf);
  renderRecords();

  const list = $('inv-list');
  if (list.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;   // 正在輸入現價時不要重畫
  list.replaceChildren();
  pf.rows.forEach(function (r) {
    const m = MARKETS[r.currency];
    const usd = r.currency !== 'TWD';
    const unit = usd ? ' 美元' : ' 元';
    const li = el('li', 'holding');
    const head = el('div', 'holding-head');
    const title = el('span', 'title', r.code + ' ' + r.name);
    title.append(el('span', 'market', m.label));
    head.append(title, el('span', 'amount', r.value === null ? centsText(r.valueCents) + ' 美元' : money(r.value) + ' 元'));
    const meta = el('div', 'meta', r.shares.toLocaleString('en-US') + ' 股・平均成本 ' + centsText(r.avgCents) + unit +
      (r.hasPrice ? '・現價 ' + centsText(r.priceCents) + unit + '（' + slashDate(r.asOf) + (r.method === 'ai' ? '，AI 讀取' : '') + '）' : '・還沒有現價，先用成本計算'));
    const gain = el('div', 'gain ' + gainClass(r.gainCents), '未實現損益 ' + (r.value === null ? signedCents(r.gainCents) + ' 美元' : signedMoney(r.gain) + ' 元') + pctText(r.gainPct));
    li.append(head, meta, gain);
    if (usd) li.append(el('div', 'meta', r.value === null ? '匯率暫缺，無法換成台幣' : '原幣：市值 ' + centsText(r.valueCents) + ' 美元、損益 ' + signedCents(r.gainCents) + ' 美元'));
    const form = el('form', 'price-form');
    form.noValidate = true;
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.placeholder = '手動輸入現價（' + m.unit + '）';
    input.setAttribute('aria-label', r.code + ' 現價');
    const btn = el('button', 'link-btn', '更新現價');
    btn.type = 'submit';
    form.append(input, btn);
    const edit = el('details', 'price-edit write');
    edit.append(el('summary', '', '調整現價'), form);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      const cents = priceToCents(input.value);
      if (cents === null) { toast('現價要大於 0，最多 2 位小數'); input.focus(); return; }
      input.blur();
      save(setPrice(r.code, cents, localToday(), 'manual'))
        .then(function () { toast(r.code + ' 現價更新為 ' + centsText(cents)); })
        .catch(function (e) { toast(dbError(e)); });
    });
    li.append(edit);
    list.append(li);
  });
}

// ---------- Story #21 AI 讀股價：讀到之後要按「確認更新」才會存 ----------

function renderQuotes(pf) {
  const options = pf.rows.map(function (r) { return { value: r.code, label: r.code + ' ' + r.name }; });
  const hadOne = $('quote-code').options.length <= 1;
  if (options.length > 1) options.unshift({ value: '', label: '全部持股' });
  fillSelect($('quote-code'), options);
  if (hadOne && options.length > 1) $('quote-code').value = '';   // 從一檔變成多檔時，預設讀全部
  $('quote-panel').hidden = pf.rows.length === 0;
  syncQuoteUrl(false);
  $('quote-save').hidden = quotes.length === 0;
  const rows = new Map(pf.rows.map(function (r) { return [r.code, r]; }));
  $('quote-list').replaceChildren.apply($('quote-list'), quotes.map(function (q) {
    const r = rows.get(q.code);
    const li = el('li');
    const main = el('div', 'main');
    const link = el('a', '', new URL(q.url).hostname);
    link.href = q.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const meta = el('div', 'meta', '報價日期 ' + slashDate(q.asOf) + '・');
    meta.append(link);
    main.append(el('div', 'title', q.code + (r ? ' ' + r.name : '')), meta);
    if (q.quote) main.append(el('div', 'meta', '網頁原文：' + q.quote));
    if (q.warning) main.append(el('div', 'meta warn', q.warning));
    li.append(main, el('span', 'amount', centsText(q.priceCents) + ' ' + (r ? MARKETS[r.currency].unit : '')));
    return li;
  }));
}

function syncQuoteUrl(reset) {
  const code = $('quote-code').value;
  const h = holdingsFrom(trades).find(function (x) { return x.code === code; });
  $('quote-url-wrap').hidden = !h;
  if (h && (reset || $('quote-url').dataset.code !== code)) {
    $('quote-url').value = defaultQuoteUrl(h);
    $('quote-url').dataset.code = code;
  }
}

$('quote-code').addEventListener('change', function () { syncQuoteUrl(true); });

$('quote-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const msg = $('quote-msg');
  msg.hidden = false;
  const code = $('quote-code').value;
  const rows = stockNow().rows.filter(function (r) { return code === '' || r.code === code; });
  const jobs = rows.map(function (r) { return { row: r, url: code === '' ? defaultQuoteUrl(r) : $('quote-url').value.trim() }; });
  if (jobs.some(function (j) { return !isHttpsUrl(j.url); })) { msg.textContent = '請貼上 https:// 開頭的網址'; return; }
  const btn = $('quote-btn');
  const target = ledger.uid;
  btn.disabled = true;
  quotes = [];
  const failed = [];
  let limited = false;
  try {
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      msg.textContent = '讀取 ' + j.row.code + '（' + (i + 1) + '／' + jobs.length + '）…';
      let r;
      try {
        r = parseQuote(await askGemini(quotePrompt(j.row, j.url), { tools: [{ urlContext: {} }] }), j.row, localToday());
      } catch (e) {
        console.error('讀股價失敗：', e);
        limited = limited || isRateLimited(e);
        r = { error: true };
      }
      if (!ledger || ledger.uid !== target) return;   // 等待時已經換到別的帳本
      if (r.error) failed.push(j.row.code);
      else quotes.push(Object.assign({ code: j.row.code, url: j.url, quote: r.quote, warning: r.warning }, r.value));
      renderQuotes(stockNow());
    }
  } finally {
    btn.disabled = false;
  }
  msg.textContent = (quotes.length > 0 ? '請對照網頁，沒問題再按「確認更新」。' : '') +
    (failed.length > 0 ? failed.join('、') + ' 讀不到股價，' + (limited ? RATE_LIMIT_TEXT : '請手動輸入') + '。' : '');
});

$('quote-save').addEventListener('click', async function () {
  const btn = $('quote-save');
  btn.disabled = true;
  try {
    const n = quotes.length;
    await save(Promise.all(quotes.map(function (q) { return setPrice(q.code, q.priceCents, q.asOf, 'ai'); })));
    quotes = [];
    $('quote-msg').hidden = true;
    toast('已更新 ' + n + ' 檔現價');
    renderInvest();
  } catch (e) {
    toast(dbError(e));
  } finally {
    btn.disabled = false;
  }
});

// ================= Story #17：外幣 =================

$('fx-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('fx-error');
  clearError(box, $('fx-form'));
  const r = validateFx({
    currency: $('fx-currency').value, side: radio('fx-form', 'fx-side'), amount: $('fx-amount').value, rate: $('fx-rate').value, date: $('fx-date').value
  }, fxList);
  if (r.error) return showError(box, r.error, $('fx-' + r.field));
  await submit($('fx-form'), box, async function () {
    await save(addDoc(ledgerCol('fx'), Object.assign({}, r.value, { createdAt: now() })));
    $('fx-amount').value = '';
    $('fx-rate').value = '';
    toast('已記錄' + (r.value.side === 'buy' ? '買入 ' : '賣出 ') + centsText(r.value.amountCents) + ' ' + CURRENCIES[r.value.currency]);
  });
});

function renderFx() {
  const fx = fxNow();
  $('fx-empty').hidden = !loaded.fx || fx.rows.length > 0;
  $('fx-total').hidden = fx.rows.length === 0;
  $('fx-total').textContent = '外幣合計約 ' + money(fx.value) + ' 元' + (fx.missingRate ? '（有幣別的匯率暫缺，沒有計入）' : '');
  showRates($('fx-rate-note'), CURRENCY_ORDER.slice(0, 3));
  $('fx-list').replaceChildren.apply($('fx-list'), fx.rows.map(function (r) {
    const li = el('li', 'holding');
    const head = el('div', 'holding-head');
    head.append(el('span', 'title', CURRENCIES[r.currency] + ' ' + centsText(r.cents)), el('span', 'amount', r.value === null ? '匯率暫缺' : '約 ' + money(r.value) + ' 元'));
    li.append(head, el('div', 'meta', (r.rate ? '目前匯率 ' + r.rate : '匯率暫缺') +
      (r.avgRate ? '・平均買入 ' + r.avgRate : '・沒有填買入匯率，不計匯差')));
    if (r.gain !== null) li.append(el('div', 'gain ' + gainClass(r.gain), '匯差 ' + signedMoney(r.gain) + ' 元' + pctText(r.gainPct)));
    return li;
  }));
}

// 股票與外幣的買賣紀錄，新的在前
function renderRecords() {
  const rows = trades.map(function (t) { return { kind: 'trade', t: t }; }).concat(fxList.map(function (t) { return { kind: 'fx', t: t }; }))
    .sort(function (a, b) { return b.t.date.localeCompare(a.t.date) || (b.t.createdAt || '').localeCompare(a.t.createdAt || ''); });
  $('trade-empty').hidden = !loaded.trades || !loaded.fx || rows.length > 0;
  $('trade-list').replaceChildren.apply($('trade-list'), rows.map(function (x) {
    const t = x.t;
    const li = el('li');
    const main = el('div', 'main');
    const right = el('div', 'right');
    let title, amount, meta;
    if (x.kind === 'trade') {
      const m = MARKETS[t.currency || 'TWD'];
      title = (t.side === 'buy' ? '買進 ' : '賣出 ') + t.code + ' ' + t.name;
      meta = t.date.replace(/-/g, '/') + '・' + t.shares.toLocaleString('en-US') + ' 股 × ' + centsText(t.priceCents);
      amount = centsText(t.shares * t.priceCents) + ' ' + m.unit;
    } else {
      title = (t.side === 'buy' ? '買入 ' : '賣出 ') + CURRENCIES[t.currency];
      meta = t.date.replace(/-/g, '/') + (t.rate ? '・匯率 ' + t.rate : '');
      amount = centsText(t.amountCents) + ' ' + t.currency;
    }
    main.append(el('div', 'title', title), el('div', 'meta', meta));
    right.append(el('span', 'amount', amount), button('link-btn danger write', '刪除', function () {
      // 刪掉買進後，如果之後的賣出變成超賣，就不讓刪
      const ok = x.kind === 'trade'
        ? sharesNeverNegative(trades.filter(function (y) { return y.id !== t.id; }), t.code)
        : fxNeverNegative(fxList.filter(function (y) { return y.id !== t.id; }), t.currency);
      if (!ok) return toast('刪掉這筆的話，後面會變成賣得比買的多，請先刪掉後面那筆賣出');
      removeAfterConfirm('要刪除「' + title + '」這筆紀錄嗎？', x.kind === 'trade' ? 'trades' : 'fx', t.id);
    }));
    li.append(main, right);
    return li;
  }));
}

// ================= Story #18：分期試算與分期負債 =================

$('ins-form').addEventListener('submit', function (event) {
  event.preventDefault();
  const box = $('ins-error');
  clearError(box, $('ins-form'));
  const r = validateInstallment({ principal: $('ins-principal').value, months: $('ins-months').value, rate: $('ins-rate').value, fee: $('ins-fee').value });
  if (r.error) { $('ins-result').hidden = true; return showError(box, r.error, $('ins-' + r.field)); }
  insInput = r.value;
  const p = installmentPlan(insInput);
  $('ins-result').hidden = false;
  $('ins-monthly').textContent = money(p.monthly) + ' 元';
  $('ins-total').textContent = money(p.total) + ' 元';
  $('ins-apr').textContent = p.aprPct.toFixed(2) + '%';
  const paidOff = p.rows.findIndex(function (x) { return x.balance === 0; }) + 1;
  const odd = paidOff < p.rows.length ? '每期進位到整數元，第 ' + paidOff + ' 期就還完。'
    : p.first !== p.monthly ? '第 1 期 ' + money(p.first) + ' 元。' : p.last !== p.monthly ? '最後一期 ' + money(p.last) + ' 元。' : '';
  $('ins-note').textContent = p.extra === 0
    ? '和一次付清一樣，沒有多付。' + odd
    : '比一次付清多付 ' + money(p.extra) + ' 元（利息 ' + money(p.interest) + '＋手續費 ' + money(insInput.fee) + '）。' + odd;
  $('ins-rows').replaceChildren.apply($('ins-rows'), p.rows.map(function (x) {
    const tr = el('tr');
    [x.n, x.payment, x.principal, x.interest, x.balance].forEach(function (v) { tr.append(el('td', '', money(v))); });
    return tr;
  }));
});

// 改了條件還沒按「試算」，先收起舊的結果，免得把舊的條件加進負債
$('ins-form').addEventListener('input', function () { $('ins-result').hidden = true; });

$('ins-save-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('ins-save-error');
  clearError(box, $('ins-save-form'));
  const name = $('ins-name').value.trim();
  if (name === '') return showError(box, '請輸入名稱', $('ins-name'));
  if ($('ins-first').value === '') return showError(box, '請選擇第一期繳款日', $('ins-first'));
  await submit($('ins-save-form'), box, async function () {
    await save(addDoc(ledgerCol('installments'), Object.assign({ name: name, firstDate: $('ins-first').value, createdAt: now() }, insInput)));
    $('ins-name').value = '';
    toast('已加入分期負債：' + name);
  });
});

function renderInstallments() {
  $('ins-empty').hidden = !loaded.installments || installments.length > 0;
  $('ins-list').replaceChildren.apply($('ins-list'), installments.map(function (p) {
    const st = installmentStatus(p, localToday());
    const li = el('li');
    const main = el('div', 'main');
    main.append(el('div', 'title', p.name), el('div', 'meta', '已繳 ' + st.paid + '／' + st.months + ' 期・' +
      (st.nextDate ? '下一期 ' + st.nextDate.replace(/-/g, '/') + ' 繳 ' + money(st.nextPayment) + ' 元' : '已繳清')));
    const right = el('div', 'right');
    right.append(el('span', 'amount neg', money(st.remaining)), button('link-btn danger write', '刪除', function () {
      removeAfterConfirm('要刪除分期「' + p.name + '」嗎？', 'installments', p.id);
    }));
    li.append(main, right);
    return li;
  }));
}

// ================= Story #12：定期定額模擬 =================

const SIM_RATES = [8, 6, 3];   // 由高到低，和圖上的線同一個順序
const SIM_COLORS = ['c2', 'c1', 'c3'];
let simInput = null;

$('sim-form').addEventListener('submit', function (event) {
  event.preventDefault();
  const box = $('sim-error');
  clearError(box, $('sim-form'));
  const r = validateSimulation($('sim-monthly').value, $('sim-years').value);
  simInput = r.value || null;
  if (r.error) { $('sim-result').hidden = true; return showError(box, r.error, null); }
  drawSimulation();
});

function drawSimulation() {
  if (!simInput) return;
  const monthly = simInput.monthly;
  const years = simInput.years;
  $('sim-result').hidden = false;
  $('sim-principal').textContent = '每月 ' + money(monthly) + ' 元、' + years + ' 年，投入本金 ' + money(monthly * years * 12) + ' 元';
  $('sim-rows').replaceChildren.apply($('sim-rows'), SIM_RATES.map(function (rate, i) {
    const li = el('li');
    li.append(el('span', 'key line-key ' + SIM_COLORS[i]), el('span', '', '年化 ' + rate + '%'), el('span', 'amount', '約 ' + money(compoundFV(monthly, rate, years)) + ' 元'));
    return li;
  }));
  const labels = Array.from({ length: years + 1 }, function (_, k) { return '第 ' + k + ' 年'; });
  lineChart($('sim-chart'), {
    labels: labels,
    series: SIM_RATES.map(function (rate, i) { return { name: rate + '%', cls: SIM_COLORS[i], values: compoundSeries(monthly, rate, years) }; }),
    label: '三種年化報酬率的累積金額'
  });
}

// ================= Story #10、#11：財務健康 =================

function healthNow() {
  return healthScore(accounts, txs, stockNow().value, localToday(), { fx: fxNow().value, installments: installmentsLeft() });
}

function itemValueText(item) {
  if (item.value === null) return '沒有收入資料';
  if (item.value === Infinity) return item.key === 'emergency' ? '沒有支出' : '—';
  if (item.key === 'emergency') return (Math.round(item.value * 10) / 10) + ' 個月';
  if (item.key === 'invest' && item.value === 0) return '沒有投資';
  return (Math.round(item.value * 10) / 10) + '%';
}

const HEALTH_GOAL = { saving: '目標 20% 以上', emergency: '目標 6 個月以上', debt: '目標 10% 以下', invest: '目標 10–70%' };

function renderHealth() {
  const hs = healthNow();
  const empty = hs.months === 0;
  $('hs-empty').hidden = !empty;
  $('hs-empty').textContent = txs.length === 0 ? '還沒有記帳，記一個月之後再來看分數。' : '最近 3 個月沒有記帳，算不出分數。';
  $('hs-body').hidden = empty;
  if (!empty) {
    $('hs-total').textContent = hs.total;
    const noRate = stockNow().missingRate || fxNow().missingRate;
    $('hs-note').textContent = (noRate ? '匯率暫缺，美股和外幣沒有算進來。' : '') + (hs.months >= 3
      ? '用最近 3 個完整月份計算：收入 ' + money(hs.income) + '、支出 ' + money(hs.expense) + '（平均每月 ' + money(hs.avgExpense) + '）'
      : '資料只有 ' + hs.months + ' 個月，分數僅供參考');
    $('hs-items').replaceChildren.apply($('hs-items'), hs.items.map(function (i) {
      const li = el('li');
      const name = el('span', 'title', i.label);
      name.append(el('small', '', HEALTH_GOAL[i.key]));
      li.append(name, el('span', 'muted', itemValueText(i)), el('span', 'pts s' + i.score, i.score + ' / 25 分'));
      return li;
    }));
    $('hs-tip').textContent = hs.tip;
  }
  const found = latteFactors(txs, localToday());
  const ll = $('latte-list');
  ll.replaceChildren();
  if (found.length === 0) ll.append(el('li', 'muted', '近 30 天沒有發現重複的小額消費'));
  found.forEach(function (g) {
    const li = el('li');
    li.append(el('div', 'title', g.item + '：30 天 ' + g.count + ' 次、' + money(g.total) + ' 元'),
      el('div', 'meta', '一年約 ' + money(g.yearly) + ' 元；若每月 ' + money(g.total) + ' 元投資，年化 5%，10 年後約 ' + money(g.fv10) + ' 元'));
    ll.append(li);
  });
}

// ================= Story #14：想買清單＋冷靜期 =================

$('wish-form').addEventListener('submit', async function (event) {
  event.preventDefault();
  const box = $('wish-error');
  clearError(box, $('wish-form'));
  const r = validateWish({ name: $('wish-name').value, price: $('wish-price').value });
  if (r.error) return showError(box, r.error, $('wish-' + r.field));
  await submit($('wish-form'), box, async function () {
    await save(addDoc(ledgerCol('wishlist'), Object.assign({}, r.value, { addedAt: localToday(), status: 'waiting', endedAt: null })));
    $('wish-name').value = '';
    $('wish-price').value = '';
    toast('已加入想買清單，冷靜 ' + COOLING_DAYS + ' 天後再決定');
  });
});

function skipWish(w) {
  save(updateDoc(ledgerDoc('wishlist', w.id), { status: 'skipped', endedAt: localToday() }))
    .then(function () { toast('省下 ' + money(w.price) + ' 元'); })
    .catch(function (e) { toast(dbError(e)); });
}

// 打開記帳表單並帶入，確認後才新增；記完帳才標成「買了」
function buyWish(w) {
  location.hash = '#tx';
  route();
  pendingWishId = w.id;
  $('tx-form').querySelector('input[name="tx-type"][value="expense"]').checked = true;
  refreshTxSelects();
  $('tx-amount').value = String(w.price);
  $('tx-item').value = w.name;
  $('tx-date').value = localToday();
  $('tx-category').value = '購物';
  setTimeout(function () { $('tx-form').scrollIntoView({ block: 'start' }); }, 50);   // 等換頁捲回頂端之後
  toast('已帶入，確認帳戶與分類後按「新增」');
}

function renderWishes() {
  $('wish-saved').textContent = '靠冷靜期省下 ' + money(savedByCooling(wishes)) + ' 元';
  $('wish-empty').hidden = !loaded.wishlist || wishes.length > 0;
  $('wish-list').replaceChildren.apply($('wish-list'), wishes.map(function (w) {
    const li = el('li', w.status === 'waiting' ? '' : 'done');
    const main = el('div', 'main');
    const right = el('div', 'right');
    right.append(el('span', 'amount', money(w.price)));
    let meta;
    if (w.status === 'waiting') {
      const left = coolingLeft(w.addedAt, localToday());
      meta = left > 0 ? '冷靜期還剩 ' + left + ' 天' : '還想買嗎？';
      if (left > 0) right.append(button('link-btn write', '放棄', function () { skipWish(w); }));
      else right.append(button('link-btn write', '買了', function () { buyWish(w); }), button('link-btn write', '不買了', function () { skipWish(w); }));
    } else {
      meta = (w.status === 'bought' ? '買了' : '沒有買') + '（' + slashDate(w.endedAt) + '）';
      right.append(button('link-btn danger write', '刪除', function () { removeAfterConfirm('要從清單刪除「' + w.name + '」嗎？', 'wishlist', w.id); }));
    }
    main.append(el('div', 'title', w.name), el('div', 'meta', '加入於 ' + slashDate(w.addedAt) + '・' + meta));
    li.append(main, right);
    return li;
  }));
}
