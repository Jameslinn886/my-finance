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

// ================= 額外功能 =================

const DAY_MS = 24 * 60 * 60 * 1000;
function dayNumber(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}
export const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// ---------- Story #13：這筆等於工作幾小時 ----------

// 四捨五入到 0.1 小時；沒有時薪回傳 null
export function hoursOf(amount, wage) {
  if (!Number.isInteger(wage) || wage <= 0) return null;
  return Math.round(amount * 10 / wage) / 10;
}

export function parseWage(text) {
  const s = String(text).replace(/[,，\s]/g, '');
  if (s === '') return { value: null };
  const n = parseAmount(s, false);
  if (n === null) return { error: '時薪要是大於 0 的整數，或留空代表不使用' };
  return { value: n };
}

// ---------- Story #15：消費心情 ----------

export const MOODS = { happy: '開心', normal: '日常', stress: '壓力', impulse: '衝動' };

export function moodStats(txs, month) {
  const exp = txs.filter(function (t) { return t.type === 'expense' && monthOf(t.date) === month; });
  const total = exp.reduce(function (s, t) { return s + t.amount; }, 0);
  const imp = exp.filter(function (t) { return t.mood === 'impulse'; });
  const impTotal = imp.reduce(function (s, t) { return s + t.amount; }, 0);
  // 最容易衝動的星期幾：筆數最多，一樣多比金額
  const byDay = new Map();
  imp.forEach(function (t) {
    const d = new Date(dayNumber(t.date) * DAY_MS).getUTCDay();
    const v = byDay.get(d) || { count: 0, amount: 0 };
    byDay.set(d, { count: v.count + 1, amount: v.amount + t.amount });
  });
  let topDay = null;
  byDay.forEach(function (v, d) {
    if (topDay === null || v.count > byDay.get(topDay).count ||
        (v.count === byDay.get(topDay).count && v.amount > byDay.get(topDay).amount)) topDay = d;
  });
  return { count: imp.length, amount: impTotal, pct: percent(impTotal, total), topDay: topDay === null ? null : WEEKDAY_NAMES[topDay] };
}

// ---------- Story #12：複利／定期定額 ----------

// 每月月底投入、按月複利，回傳四捨五入的整數元
export function compoundFV(monthly, annualPct, years) {
  const r = annualPct / 100 / 12;
  const n = years * 12;
  return Math.round(r === 0 ? monthly * n : monthly * (Math.pow(1 + r, n) - 1) / r);
}

// 每年年底的累積金額（畫曲線用）
export function compoundSeries(monthly, annualPct, years) {
  const out = [];
  for (let y = 0; y <= years; y++) out.push(compoundFV(monthly, annualPct, y));
  return out;
}

export function validateSimulation(monthlyText, yearsText) {
  const monthly = parseAmount(monthlyText, false);
  const years = parseAmount(yearsText, false);
  if (monthly === null || years === null || years > 50) return { error: '每月金額要大於 0，年數 1 到 50 年' };
  return { value: { monthly: monthly, years: years } };
}

// ---------- Story #11：拿鐵因子雷達 ----------

// 近 30 天（含今天）同一個項目、單筆 200 元以下、出現 8 次以上
export function latteFactors(txs, today) {
  const end = dayNumber(today);
  const groups = new Map();
  txs.forEach(function (t) {
    const name = (t.item || '').trim();
    if (t.type !== 'expense' || name === '' || t.amount > 200) return;
    const d = dayNumber(t.date);
    if (d > end || d <= end - 30) return;
    const g = groups.get(name) || { item: name, count: 0, total: 0 };
    g.count += 1;
    g.total += t.amount;
    groups.set(name, g);
  });
  return Array.from(groups.values()).filter(function (g) { return g.count >= 8; })
    .map(function (g) { return Object.assign(g, { yearly: g.total * 12, fv10: compoundFV(g.total, 5, 10) }); })
    .sort(function (a, b) { return b.total - a.total; });
}

// ---------- Story #7：投資組合 ----------

// 每股價格最多 2 位小數；內部用「分」整數計算，避免小數誤差
export function priceToCents(text) {
  const s = String(text).replace(/[,，\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

export function centsText(cents) {
  return (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

// 交易 → 持股。買進：平均成本＝（原成本＋這次金額）÷ 新股數；賣出不改平均成本
export function holdingsFrom(trades) {
  const map = new Map();
  trades.slice().sort(function (a, b) {
    return a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || '');
  }).forEach(function (t) {
    const h = map.get(t.code) || { code: t.code, name: t.name, shares: 0, costCents: 0 };
    if (t.side === 'buy') {
      h.costCents += t.shares * t.priceCents;
      h.shares += t.shares;
    } else {
      const avg = h.shares > 0 ? h.costCents / h.shares : 0;
      h.costCents -= Math.round(avg * t.shares);
      h.shares -= t.shares;
    }
    h.name = t.name || h.name;
    map.set(t.code, h);
  });
  return Array.from(map.values()).filter(function (h) { return h.shares > 0; })
    .map(function (h) { return Object.assign(h, { avgCents: Math.round(h.costCents / h.shares) }); });
}

export function validateTrade(input, holdings) {
  const code = input.code.trim().toUpperCase();
  if (!/^[0-9A-Z]{1,10}$/.test(code)) return { field: 'code', error: '請輸入股票代號，例如 0050' };
  const name = input.name.trim();
  if (name === '' || name.length > 20) return { field: 'name', error: '請輸入名稱（20 字以內）' };
  if (input.side !== 'buy' && input.side !== 'sell') return { field: 'side', error: '請選擇買進或賣出' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { field: 'date', error: '請選擇日期' };
  const shares = parseAmount(input.shares, false);
  if (shares === null) return { field: 'shares', error: '股數要是大於 0 的整數' };
  const priceCents = priceToCents(input.price);
  if (priceCents === null) return { field: 'price', error: '每股價格要大於 0，最多 2 位小數' };
  if (input.side === 'sell') {
    const h = holdings.find(function (x) { return x.code === code; });
    const owned = h ? h.shares : 0;
    if (shares > owned) return { field: 'shares', error: '賣出股數不能超過持有的 ' + owned + ' 股' };
  }
  return { value: { code: code, name: name, side: input.side, date: input.date, shares: shares, priceCents: priceCents } };
}

// prices：{ 代號: { priceCents, asOf } }。沒有現價的用成本計、損益 0
export function portfolio(holdings, prices) {
  const rows = holdings.map(function (h) {
    const p = prices[h.code];
    const hasPrice = !!(p && p.priceCents > 0);
    const value = Math.round(h.shares * (hasPrice ? p.priceCents : h.avgCents) / 100);
    const cost = Math.round(h.costCents / 100);
    return {
      code: h.code, name: h.name, shares: h.shares, avgCents: h.avgCents, hasPrice: hasPrice,
      priceCents: hasPrice ? p.priceCents : null, asOf: hasPrice ? p.asOf : null,
      value: value, cost: cost, gain: value - cost, gainPct: cost === 0 ? null : Math.round((value - cost) / cost * 10000) / 100
    };
  });
  const value = rows.reduce(function (s, r) { return s + r.value; }, 0);
  const cost = rows.reduce(function (s, r) { return s + r.cost; }, 0);
  return { rows: rows, value: value, cost: cost, gain: value - cost, gainPct: cost === 0 ? null : Math.round((value - cost) / cost * 10000) / 100 };
}

// ---------- Story #10：財務健康分數 ----------

// 最近 3 個完整月份（有記帳的）；一個都沒有就用本月，並標示資料月數
export function healthScore(accounts, txs, investValue, today) {
  const thisMonth = monthOf(today);
  const withData = new Set(txs.map(function (t) { return monthOf(t.date); }));
  let months = [];
  let m = thisMonth;
  for (let i = 0; i < 3; i++) { m = prevMonth(m); if (withData.has(m)) months.push(m); }
  if (months.length === 0 && withData.has(thisMonth)) months = [thisMonth];
  const inMonths = function (t) { return months.includes(monthOf(t.date)); };
  const income = txs.filter(function (t) { return t.type === 'income' && inMonths(t); }).reduce(function (s, t) { return s + t.amount; }, 0);
  const expense = txs.filter(function (t) { return t.type === 'expense' && inMonths(t); }).reduce(function (s, t) { return s + t.amount; }, 0);
  const avgExpense = months.length ? expense / months.length : 0;

  const o = overview(accounts, txs);
  const cashLike = o.assets;
  const assets = o.assets + investValue;
  const liabilities = o.liabilities;
  const net = assets - liabilities;

  const savingRate = income > 0 ? (income - expense) / income * 100 : null;   // 沒有收入：0 分，顯示「沒有收入資料」
  const emergency = avgExpense > 0 ? cashLike / avgExpense : (cashLike > 0 ? Infinity : 0);
  const debtRatio = assets > 0 ? liabilities / assets * 100 : (liabilities > 0 ? Infinity : 0);
  const investRatio = net > 0 ? investValue / net * 100 : (investValue > 0 ? Infinity : 0);

  const items = [
    { key: 'saving', label: '儲蓄率', value: savingRate,
      score: savingRate === null ? 0 : savingRate >= 20 ? 25 : savingRate >= 10 ? 15 : savingRate >= 0 ? 5 : 0 },
    { key: 'emergency', label: '緊急預備金', value: emergency,
      score: emergency >= 6 ? 25 : emergency >= 3 ? 15 : emergency >= 1 ? 5 : 0 },
    { key: 'debt', label: '負債比', value: debtRatio,
      score: debtRatio <= 10 ? 25 : debtRatio <= 30 ? 15 : debtRatio <= 50 ? 5 : 0 },
    { key: 'invest', label: '投資比例', value: investRatio,
      score: investValue <= 0 ? 0 : investRatio >= 10 && investRatio <= 70 ? 25 : investRatio <= 90 ? 15 : 5 }
  ];
  const tips = {
    saving: '儲蓄率偏低：先從預算超支的分類開始省，目標是收入的 20%',
    emergency: '緊急預備金不夠：先把現金存到 6 個月的生活費，再考慮投資',
    debt: '負債比偏高：優先繳清信用卡，避免循環利息',
    invest: investValue <= 0
      ? (emergency >= 6 ? '還沒有投資：緊急預備金已經足夠，可以考慮每月定期定額' : '還沒有投資：先把緊急預備金存到 6 個月，再開始每月定期定額')
      : '投資比例偏低：緊急預備金足夠的話，可以提高每月定期定額'
  };
  if (investValue > 0 && investRatio > 70) tips.invest = '投資占淨資產太高：保留足夠現金，避免市場下跌時被迫賣出';
  const lowest = items.reduce(function (a, b) { return b.score < a.score ? b : a; });
  return {
    months: months.length, income: income, expense: expense, avgExpense: Math.round(avgExpense),
    items: items, total: items.reduce(function (s, i) { return s + i.score; }, 0),
    tip: lowest.score === 25 ? '四項都拿到滿分，繼續保持！' : tips[lowest.key]
  };
}

// ---------- Story #14：想買清單＋冷靜期 ----------

export const COOLING_DAYS = 7;

export function validateWish(input) {
  const name = input.name.trim();
  if (name === '' || name.length > 30) return { field: 'name', error: '請輸入品名（30 字以內）' };
  const price = parseAmount(input.price, false);
  if (price === null) return { field: 'price', error: '請輸入大於 0 的整數金額' };
  return { value: { name: name, price: price } };
}

// 加入那天算第 0 天，第 7 天起可以決定
export function coolingLeft(addedDate, today) {
  return Math.max(0, COOLING_DAYS - (dayNumber(today) - dayNumber(addedDate)));
}

export function savedByCooling(wishes) {
  return wishes.reduce(function (s, w) { return w.status === 'skipped' ? s + w.price : s; }, 0);
}
