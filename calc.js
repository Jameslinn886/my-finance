// 純計算：不碰畫面、不碰 Firebase，方便用 PRD 的數字做單元測試。
// 金額一律是整數元。

export const ACCOUNT_TYPES = {
  cash: { label: '現金', liability: false },
  bank: { label: '銀行', liability: false },
  ewallet: { label: '電子支付', liability: false },
  credit: { label: '信用卡', liability: true }
};
export const ACCOUNT_TYPE_ORDER = ['cash', 'bank', 'ewallet', 'credit'];

export const EXPENSE_CATEGORIES = ['飲食', '交通', '購物', '娛樂', '居住', '學習', '醫療', '其他'];
export const INCOME_CATEGORIES = ['薪水', '家教', '獎學金', '投資', '其他'];
export const TX_TYPES = { income: '收入', expense: '支出', transfer: '轉帳' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- 格式 ----------

export function money(n) {
  return n < 0 ? '−' + Math.abs(n).toLocaleString('en-US') : n.toLocaleString('en-US');
}

export function signedMoney(n) {
  return n > 0 ? '+' + money(n) : money(n);
}

// 百分比取整數（四捨五入）；分母為 0 回傳 null
export function percent(part, whole) {
  return whole === 0 ? null : Math.round(part / whole * 100);
}

export function monthOf(dateStr) {
  return dateStr.slice(0, 7);
}

// "2026-12" → "2026-11"
export function prevMonth(month) {
  let [y, m] = month.split('-').map(Number);
  m -= 1;
  if (m === 0) { m = 12; y -= 1; }
  return y + '-' + String(m).padStart(2, '0');
}

// ---------- 檢查輸入 ----------

// 金額文字 → 整數；不合格回傳 null。allowZero：期初餘額可以是 0
export function parseAmount(text, allowZero) {
  const s = String(text).replace(/[,，\s]/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return null;
  if (n === 0 && !allowZero) return null;
  return n;
}

export function validateAccount(input, accounts) {
  const name = input.name.trim();
  if (name === '') return { field: 'name', error: '請輸入帳戶名稱' };
  if (name.length > 20) return { field: 'name', error: '帳戶名稱最多 20 個字' };
  if (accounts.some(function (a) { return a.name.trim().toLowerCase() === name.toLowerCase(); })) {
    return { field: 'name', error: '已經有同名的帳戶' };
  }
  if (!ACCOUNT_TYPES[input.type]) return { field: 'type', error: '請選擇帳戶類型' };
  const opening = parseAmount(input.opening, true);
  if (opening === null) return { field: 'opening', error: '請輸入 0 以上的整數金額' };
  return { value: { name: name, type: input.type, opening: opening } };
}

export function validateTransaction(input, accounts) {
  if (!TX_TYPES[input.type]) return { field: 'type', error: '請選擇收入、支出或轉帳' };
  const amount = parseAmount(input.amount, false);
  if (amount === null) return { field: 'amount', error: '請輸入大於 0 的整數金額' };
  if (!DATE_RE.test(input.date)) return { field: 'date', error: '請選擇日期' };
  const ids = accounts.map(function (a) { return a.id; });
  if (!ids.includes(input.accountId)) {
    return { field: 'account', error: input.type === 'transfer' ? '請選擇轉出帳戶' : '請選擇帳戶' };
  }
  const value = {
    type: input.type, amount: amount, date: input.date, accountId: input.accountId,
    item: (input.item || '').trim().slice(0, 40), note: (input.note || '').trim().slice(0, 100)
  };
  if (input.type === 'transfer') {
    if (!ids.includes(input.toAccountId)) return { field: 'toAccount', error: '請選擇轉入帳戶' };
    if (input.toAccountId === input.accountId) return { field: 'toAccount', error: '轉出和轉入不能是同一個帳戶' };
    value.toAccountId = input.toAccountId;
    value.category = '';
  } else {
    const cats = input.type === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
    if (!cats.includes(input.category)) return { field: 'category', error: '請選擇分類' };
    value.category = input.category;
  }
  return { value: value };
}

// 預算文字：空白＝不設預算（null）；其他要是大於 0 的整數
export function parseBudget(text) {
  const s = String(text).replace(/[,，\s]/g, '');
  if (s === '') return { value: null };
  const n = parseAmount(s, false);
  if (n === null) return { error: '預算要是大於 0 的整數，或留空代表不設預算' };
  return { value: n };
}

// ---------- Story #2、#3：帳戶餘額 ----------

// 餘額＝期初＋所有記帳。資產帳戶是「有多少錢」；信用卡是「欠多少錢」。
export function balances(accounts, txs) {
  const map = new Map();
  const liability = new Map();
  accounts.forEach(function (a) {
    map.set(a.id, a.opening);
    liability.set(a.id, ACCOUNT_TYPES[a.type] ? ACCOUNT_TYPES[a.type].liability : false);
  });
  // 資產帳戶：錢進來 +、錢出去 −；信用卡（負債）剛好相反
  function move(id, inflow) {
    if (!map.has(id)) return;
    map.set(id, map.get(id) + (liability.get(id) ? -inflow : inflow));
  }
  txs.forEach(function (t) {
    if (t.type === 'income') move(t.accountId, t.amount);
    else if (t.type === 'expense') move(t.accountId, -t.amount);
    else if (t.type === 'transfer') {
      move(t.accountId, -t.amount);
      move(t.toAccountId, t.amount);
    }
  });
  return map;
}

export function txCountByAccount(txs, accountId) {
  return txs.filter(function (t) { return t.accountId === accountId || t.toAccountId === accountId; }).length;
}

// ---------- Story #4：資產總覽 ----------

export function overview(accounts, txs) {
  const bal = balances(accounts, txs);
  let assets = 0;
  let liabilities = 0;
  accounts.forEach(function (a) {
    if (ACCOUNT_TYPES[a.type] && ACCOUNT_TYPES[a.type].liability) liabilities += bal.get(a.id);
    else assets += bal.get(a.id);
  });
  return { assets: assets, liabilities: liabilities, net: assets - liabilities, balances: bal };
}

// ---------- Story #5：月報表 ----------

function sumBy(txs, type, month) {
  return txs.reduce(function (s, t) {
    return t.type === type && monthOf(t.date) === month ? s + t.amount : s;
  }, 0);
}

export function monthReport(txs, month) {
  const income = sumBy(txs, 'income', month);
  const expense = sumBy(txs, 'expense', month);
  const byCat = new Map();
  txs.forEach(function (t) {
    if (t.type === 'expense' && monthOf(t.date) === month) byCat.set(t.category, (byCat.get(t.category) || 0) + t.amount);
  });
  const categories = Array.from(byCat.entries())
    .map(function (e) { return { category: e[0], amount: e[1], pct: percent(e[1], expense) }; })
    .sort(function (a, b) { return b.amount - a.amount; });
  const prevExpense = sumBy(txs, 'expense', prevMonth(month));
  const count = txs.filter(function (t) { return monthOf(t.date) === month; }).length;
  return {
    month: month, count: count, income: income, expense: expense, net: income - expense,
    categories: categories, prevExpense: prevExpense,
    diff: expense - prevExpense, diffPct: percent(expense - prevExpense, prevExpense)
  };
}

// ---------- Story #6：預算 ----------

// budgets：{ 分類: 金額 }。80% 以上 warn、超過 100% over
export function budgetStatus(budgets, txs, month) {
  return EXPENSE_CATEGORIES.filter(function (c) { return budgets[c] > 0; }).map(function (c) {
    const spent = txs.reduce(function (s, t) {
      return t.type === 'expense' && t.category === c && monthOf(t.date) === month ? s + t.amount : s;
    }, 0);
    const pct = percent(spent, budgets[c]);
    const level = spent > budgets[c] ? 'over' : pct >= 80 ? 'warn' : 'ok';
    return { category: c, budget: budgets[c], spent: spent, pct: pct, level: level, over: Math.max(0, spent - budgets[c]) };
  });
}

// ---------- Story #1：登入錯誤訊息 ----------

export function authErrorText(code) {
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found' ||
      code === 'auth/invalid-login-credentials') return 'Email 或密碼不正確';
  if (code === 'auth/email-already-in-use') return '這個 Email 已經註冊過，請直接登入';
  if (code === 'auth/invalid-email') return 'Email 格式不正確';
  if (code === 'auth/weak-password') return '密碼至少要 6 個字';
  if (code === 'auth/too-many-requests') return '嘗試太多次，請稍後再試';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '登入視窗被關閉了，請再試一次';
  if (code === 'auth/network-request-failed') return '連不上網路，請檢查網路後再試';
  return '登入失敗，請再試一次';
}
