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

// 記帳、月報、預算一打開先看哪個月：本月有紀錄就看本月，沒有就看最近一個有紀錄的月份
export function defaultMonth(txs, today) {
  const now = monthOf(today);
  return txs.map(function (t) { return monthOf(t.date); }).filter(function (m) { return m <= now; }).sort().pop() || now;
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
  if (code === 'auth/popup-blocked') return '瀏覽器擋住了登入視窗，請允許這個網站的彈出式視窗，再按一次';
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
  if (n === null) return { error: '時薪請填大於 0 的整數，不用就留空' };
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

// ---------- Story #7：投資組合（台股、美股） ----------

// 每股價格最多 2 位小數；內部用「分」（0.01 元或 0.01 美元）整數計算，避免小數誤差
export function priceToCents(text) {
  const s = String(text).replace(/[,，\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

// 整數就不顯示小數，有小數就固定 2 位（91,222.80）
export function centsText(cents) {
  const abs = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return cents < 0 ? '−' + abs : abs;
}

// 市場決定幣別與代號格式；舊資料沒有 currency，當作台股
export const MARKETS = {
  TWD: { label: '台股', unit: '元', code: /^\d{4,6}[A-Z]?$/, codeError: '請輸入台股代號，例如 0050' },
  USD: { label: '美股', unit: '美元', code: /^[A-Z]{1,5}$/, codeError: '請輸入美股代號，例如 MU' }
};

function byDateThenCreated(a, b) {
  return a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || '');
}

// 交易 → 持股。買進：平均成本＝（原成本＋這次金額）÷ 新股數；賣出不改平均成本
export function holdingsFrom(trades) {
  const map = new Map();
  trades.slice().sort(byDateThenCreated).forEach(function (t) {
    const h = map.get(t.code) || { code: t.code, name: t.name, currency: t.currency || 'TWD', shares: 0, costCents: 0 };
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

// 依時間順序走一遍，只要有任何時點賣超過持有就回傳 false（新增較早日期的賣出、刪除買進時都要檢查）
export function sharesNeverNegative(trades, code) {
  let shares = 0;
  return trades.filter(function (t) { return t.code === code; }).sort(byDateThenCreated)
    .every(function (t) { shares += t.side === 'buy' ? t.shares : -t.shares; return shares >= 0; });
}

export function validateTrade(input, trades) {
  const currency = input.currency || 'TWD';
  const market = MARKETS[currency];
  if (!market) return { field: 'currency', error: '請選擇台股或美股' };
  const code = input.code.trim().toUpperCase();
  if (!market.code.test(code)) return { field: 'code', error: market.codeError };
  const name = input.name.trim();
  if (name === '' || name.length > 20) return { field: 'name', error: '請輸入名稱（20 字以內）' };
  if (input.side !== 'buy' && input.side !== 'sell') return { field: 'side', error: '請選擇買進或賣出' };
  if (!DATE_RE.test(input.date)) return { field: 'date', error: '請選擇日期' };
  const shares = parseAmount(input.shares, false);
  if (shares === null) return { field: 'shares', error: '股數要是大於 0 的整數' };
  const priceCents = priceToCents(input.price);
  if (priceCents === null) return { field: 'price', error: '每股價格要大於 0，最多 2 位小數' };
  const value = { code: code, name: name, currency: currency, side: input.side, date: input.date, shares: shares, priceCents: priceCents };
  if (input.side === 'sell') {
    const h = holdingsFrom(trades.filter(function (t) { return t.date <= input.date; })).find(function (x) { return x.code === code; });
    const owned = h ? h.shares : 0;
    if (shares > owned) return { field: 'shares', error: '賣出股數不能超過持有的 ' + owned + ' 股' };
    if (!sharesNeverNegative(trades.concat([Object.assign({ createdAt: '9' }, value)]), code)) {
      return { field: 'shares', error: '這天賣出的話，後面那筆賣出會不夠股數' };
    }
  }
  return { value: value };
}

function pct2(part, whole) {
  return whole === 0 ? null : Math.round(part / whole * 10000) / 100;
}

// prices：{ 代號: { priceCents, asOf } }；rates：{ USD: "32.5000" }。
// 市值和成本各自用目前匯率換成台幣，再相減得到損益（不含匯差）。沒有現價的用成本計、損益 0；沒有匯率的不計入台幣合計
export function portfolio(holdings, prices, rates) {
  const rows = holdings.map(function (h) {
    const p = prices[h.code];
    const hasPrice = !!(p && p.priceCents > 0);
    const currency = h.currency || 'TWD';
    const valueCents = hasPrice ? h.shares * p.priceCents : h.costCents;
    const rate = currency === 'TWD' ? '1.0000' : (rates && rates[currency]) || null;
    const value = centsToTwd(valueCents, rate);
    const cost = centsToTwd(h.costCents, rate);
    return {
      code: h.code, name: h.name, currency: currency, shares: h.shares, avgCents: h.avgCents, hasPrice: hasPrice,
      priceCents: hasPrice ? p.priceCents : null, asOf: hasPrice ? p.asOf : null, method: hasPrice ? p.method : null,
      valueCents: valueCents, costCents: h.costCents, gainCents: valueCents - h.costCents,
      value: value, cost: cost, gain: value === null ? null : value - cost, gainPct: pct2(valueCents - h.costCents, h.costCents)
    };
  });
  const counted = rows.filter(function (r) { return r.value !== null; });
  const sum = function (key, list) { return list.reduce(function (s, r) { return s + r[key]; }, 0); };
  const value = sum('value', counted);
  const cost = sum('cost', counted);
  return {
    rows: rows, value: value, cost: cost, gain: value - cost, gainPct: pct2(value - cost, cost),
    tw: sum('value', counted.filter(function (r) { return r.currency === 'TWD'; })),
    us: sum('value', counted.filter(function (r) { return r.currency !== 'TWD'; })),
    missingRate: counted.length < rows.length
  };
}

// ---------- Story #17：外幣與匯率 ----------

export const CURRENCIES = { USD: '美元', JPY: '日圓', EUR: '歐元', CNY: '人民幣', HKD: '港幣', GBP: '英鎊', AUD: '澳幣' };
export const CURRENCY_ORDER = Object.keys(CURRENCIES);
const RATE_RE = /^\d{1,4}\.\d{4}$/;

// 匯率存 4 位小數字串（"0.2050"），計算時變成整數（2050），避免小數誤差
function rateInt(rate) {
  return typeof rate === 'string' && RATE_RE.test(rate) ? Number(rate.replace('.', '')) : null;
}

// 原幣的「分」× 匯率 → 整數台幣元；沒有匯率回傳 null
export function centsToTwd(cents, rate) {
  const r = rateInt(rate);
  return r === null || !Number.isInteger(cents) ? null : Math.round(cents * r / 1000000);
}

// 匯率服務給的是「1 美元等於多少其他貨幣」→ 換成「1 單位外幣等於多少台幣」
export function ratesFromUsdTable(table) {
  const twd = table ? table.TWD : null;
  if (typeof twd !== 'number' || !(twd > 0)) return null;
  const out = {};
  CURRENCY_ORDER.forEach(function (c) {
    const r = c === 'USD' ? 1 : table[c];
    if (typeof r === 'number' && r > 0) out[c] = (twd / r).toFixed(4);
  });
  return out;
}

// 買入匯率可以留空（null）；有填要大於 0、最多 4 位小數
export function parseRate(text) {
  const s = String(text).trim();
  if (s === '') return { value: null };
  if (!/^\d{1,4}(\.\d{1,4})?$/.test(s) || Number(s) <= 0) return { error: '匯率要大於 0，最多 4 位小數，或留空' };
  return { value: Number(s).toFixed(4) };
}

export function validateFx(input, list) {
  if (!CURRENCIES[input.currency]) return { field: 'currency', error: '請選擇幣別' };
  if (input.side !== 'buy' && input.side !== 'sell') return { field: 'side', error: '請選擇買入或賣出' };
  const cents = priceToCents(input.amount);
  if (cents === null) return { field: 'amount', error: '金額要大於 0，最多 2 位小數' };
  if (!DATE_RE.test(input.date)) return { field: 'date', error: '請選擇日期' };
  const rate = parseRate(input.rate);
  if (rate.error) return { field: 'rate', error: rate.error };
  const value = { currency: input.currency, side: input.side, amountCents: cents, rate: rate.value, date: input.date };
  if (input.side === 'sell') {
    const h = fxHoldings(list).find(function (x) { return x.currency === input.currency; });
    const owned = h ? h.cents : 0;
    if (cents > owned) return { field: 'amount', error: '賣出金額不能超過持有的 ' + centsText(owned) + ' ' + CURRENCIES[input.currency] };
    if (!fxNeverNegative(list.concat([Object.assign({ createdAt: '9' }, value)]), input.currency)) {
      return { field: 'date', error: '這個日期賣出，會超過當時持有的金額' };
    }
  }
  return { value: value };
}

export function fxNeverNegative(list, currency) {
  let cents = 0;
  return list.filter(function (t) { return t.currency === currency; }).sort(byDateThenCreated)
    .every(function (t) { cents += t.side === 'buy' ? t.amountCents : -t.amountCents; return cents >= 0; });
}

// 外幣買賣 → 目前持有與平均買入匯率。目前這批裡只要有一筆買入沒填匯率，就不算匯差
export function fxHoldings(list) {
  const map = new Map();
  list.slice().sort(byDateThenCreated).forEach(function (t) {
    const h = map.get(t.currency) || { currency: t.currency, cents: 0, cost: 0, known: true };
    if (t.side === 'buy') {
      const r = rateInt(t.rate);
      if (r === null) h.known = false; else h.cost += t.amountCents * r;   // 單位：台幣 0.000001 元
      h.cents += t.amountCents;
    } else {
      h.cost -= h.cents > 0 ? Math.round(h.cost / h.cents * t.amountCents) : 0;
      h.cents -= t.amountCents;
      if (h.cents <= 0) { h.cents = 0; h.cost = 0; h.known = true; }
    }
    map.set(t.currency, h);
  });
  return Array.from(map.values()).filter(function (h) { return h.cents > 0; })
    .sort(function (a, b) { return CURRENCY_ORDER.indexOf(a.currency) - CURRENCY_ORDER.indexOf(b.currency); })
    .map(function (h) {
      return {
        currency: h.currency, cents: h.cents,
        costTwd: h.known ? Math.round(h.cost / 1000000) : null,
        avgRate: h.known ? (h.cost / h.cents / 10000).toFixed(4) : null
      };
    });
}

export function fxSummary(holdings, rates) {
  const rows = holdings.map(function (h) {
    const rate = (rates && rates[h.currency]) || null;
    const value = centsToTwd(h.cents, rate);
    const gain = value === null || h.costTwd === null ? null : value - h.costTwd;
    return Object.assign({}, h, { rate: rate, value: value, gain: gain, gainPct: gain === null ? null : pct2(gain, h.costTwd) });
  });
  return {
    rows: rows,
    value: rows.reduce(function (s, r) { return s + (r.value || 0); }, 0),
    missingRate: rows.some(function (r) { return r.value === null; })
  };
}

// ---------- Story #18：分期試算與分期負債 ----------

// 年利率用 0.01% 為單位的整數（2.5% → 250）
export function validateInstallment(input) {
  const principal = parseAmount(input.principal, false);
  if (principal === null) return { field: 'principal', error: '請輸入大於 0 的整數金額' };
  const months = parseAmount(input.months, false);
  if (months === null || months > 360) return { field: 'months', error: '期數要是 1 到 360 的整數' };
  if (months > principal) return { field: 'months', error: '期數太多了，每期不到 1 元' };
  const rateText = String(input.rate).trim() === '' ? '0' : String(input.rate).trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(rateText) || Number(rateText) > 30) return { field: 'rate', error: '年利率要在 0 到 30 之間，最多 2 位小數' };
  const fee = String(input.fee).trim() === '' ? 0 : parseAmount(input.fee, true);
  if (fee === null) return { field: 'fee', error: '手續費要是 0 以上的整數' };
  if (fee >= principal) return { field: 'fee', error: '手續費要小於總金額' };
  return { value: { principal: principal, months: months, rateBp: Math.round(Number(rateText) * 100), fee: fee } };
}

// 本息平均攤還。每期利息＝上期未還本金 × 年利率 ÷ 12，四捨五入到整數元。
// 0 利率：除不盡的零頭放第 1 期；有利率：最後一期補齊。每期金額進位後可能提早還完，之後的期數就是 0
export function installmentPlan(p) {
  const r = p.rateBp / 10000 / 12;
  const base = r === 0 ? Math.floor(p.principal / p.months)
    : Math.round(p.principal * r / (1 - Math.pow(1 + r, -p.months)));
  const rows = [];
  let balance = p.principal;
  for (let n = 1; n <= p.months; n++) {
    const interest = Math.round(balance * r);
    let payment = base;
    if (r === 0 && n === 1) payment = p.principal - base * (p.months - 1);
    if (r > 0 && (n === p.months || base > balance + interest)) payment = balance + interest;
    const principal = payment - interest;
    balance -= principal;
    rows.push({ n: n, payment: payment, interest: interest, principal: principal, balance: balance });
  }
  const interestTotal = rows.reduce(function (s, x) { return s + x.interest; }, 0);
  return {
    rows: rows, monthly: p.months === 1 ? rows[0].payment : base, first: rows[0].payment, last: rows[rows.length - 1].payment,
    interest: interestTotal, extra: interestTotal + p.fee, total: p.principal + interestTotal + p.fee,
    aprPct: effectiveRate(p.principal - p.fee, rows.map(function (x) { return x.payment; }))
  };
}

// 實際年利率：把手續費當成一開始就少拿的錢，求月內部報酬率 × 12（%，2 位小數）
export function effectiveRate(received, payments) {
  const pv = function (i) {
    let v = 0;
    for (let k = payments.length - 1; k >= 0; k--) v = (v + payments[k]) / (1 + i);
    return v;
  };
  if (pv(0) <= received) return 0;
  let lo = 0, hi = 1;
  while (pv(hi) > received && hi < 1000) hi *= 2;
  for (let k = 0; k < 100; k++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > received) lo = mid; else hi = mid;
  }
  return Math.round((lo + hi) / 2 * 12 * 10000) / 100;
}

// 往後 n 個月的同一天；那個月沒有這一天就用月底（1/31 → 2/28）
export function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return first.getUTCFullYear() + '-' + String(first.getUTCMonth() + 1).padStart(2, '0') + '-' + String(Math.min(d, last)).padStart(2, '0');
}

// 一筆分期在 today 這天：已到期幾期、還有多少本金沒還
export function installmentStatus(p, today) {
  const plan = installmentPlan(p);
  let paid = 0;
  while (paid < p.months && addMonths(p.firstDate, paid) <= today) paid += 1;
  const remaining = paid === 0 ? p.principal : plan.rows[paid - 1].balance;
  const more = remaining > 0;
  return {
    paid: paid, months: p.months, monthly: plan.monthly, remaining: remaining,
    nextDate: more ? addMonths(p.firstDate, paid) : null,
    nextPayment: more ? plan.rows[paid].payment : 0
  };
}

export function installmentsRemaining(list, today) {
  return list.reduce(function (s, p) { return s + installmentStatus(p, today).remaining; }, 0);
}

// ---------- Story #4：總資產、總負債、淨資產（含投資、外幣、分期） ----------

export function assetSummary(accounts, txs, pf, fx, installmentsLeft) {
  const o = overview(accounts, txs);
  const parts = [
    { key: 'cash', label: '現金類', value: o.assets },
    { key: 'tw', label: '台股', value: pf.tw },
    { key: 'us', label: '美股', value: pf.us },
    { key: 'fx', label: '外幣', value: fx.value }
  ];
  const assets = parts.reduce(function (s, p) { return s + p.value; }, 0);
  const liabilities = o.liabilities + installmentsLeft;
  return {
    balances: o.balances, parts: parts, cash: o.assets, assets: assets,
    credit: o.liabilities, installments: installmentsLeft, liabilities: liabilities, net: assets - liabilities
  };
}

// ---------- Story #5：報表圖表用的數字 ----------

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// 這個月每天的支出（索引 0 是 1 日）
export function dailyExpense(txs, month) {
  const out = new Array(daysInMonth(month)).fill(0);
  txs.forEach(function (t) {
    if (t.type === 'expense' && monthOf(t.date) === month) out[Number(t.date.slice(8)) - 1] += t.amount;
  });
  return out;
}

// 到這個月為止的 n 個月收入與支出，舊的在前
export function monthTrend(txs, month, n) {
  const months = [month];
  while (months.length < n) months.unshift(prevMonth(months[0]));
  return months.map(function (m) { return { month: m, income: sumBy(txs, 'income', m), expense: sumBy(txs, 'expense', m) }; });
}

// ---------- Story #20：搜尋、篩選、匯出 ----------

// f：{ month（null＝全部）, query, category, accountId }，空字串代表不限
export function filterTxs(txs, f) {
  const q = (f.query || '').trim().toLowerCase();
  const qNumber = q.replace(/[,，]/g, '');
  return txs.filter(function (t) {
    if (f.month && monthOf(t.date) !== f.month) return false;
    if (f.category && t.category !== f.category) return false;
    if (f.accountId && t.accountId !== f.accountId && t.toAccountId !== f.accountId) return false;
    if (q === '') return true;
    return (t.item || '').toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q) ||
      (/^\d+$/.test(qNumber) && String(t.amount) === qNumber);
  }).sort(function (a, b) { return b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''); });
}

// 逗號、引號、換行要包起來；= + - @ 開頭的文字前面加單引號，避免用 Excel 打開時被當成公式執行
function csvCell(v) {
  let s = String(v === undefined || v === null ? '' : v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(rows) {
  return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
}

export function txCsvRows(txs, accountName) {
  const head = ['日期', '類型', '金額', '分類', '項目', '帳戶', '轉入帳戶', '心情', '備註'];
  return [head].concat(txs.map(function (t) {
    return [t.date, TX_TYPES[t.type], t.amount, t.category || '', t.item || '', accountName(t.accountId),
      t.toAccountId ? accountName(t.toAccountId) : '', t.type === 'expense' ? MOODS[t.mood || 'normal'] : '', t.note || ''];
  }));
}

// ---------- Story #19：共用帳本 ----------

export const ROLES = { viewer: '可讀', editor: '可寫' };
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

export function shareId(ownerUid, email) {
  return ownerUid + '__' + email;
}

export function validateShare(input, myEmail, shares) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 100) return { field: 'email', error: 'Email 格式不正確' };
  if (email === (myEmail || '').toLowerCase()) return { field: 'email', error: '不用分享給自己' };
  if (!ROLES[input.role]) return { field: 'role', error: '請選擇可讀或可寫' };
  if (shares.some(function (s) { return s.email === email; })) return { field: 'email', error: '已經分享給這個 Email，可以直接在下面改權限' };
  return { value: { email: email, role: input.role } };
}

// ---------- Story #10：財務健康分數 ----------

// 最近 3 個完整月份（有記帳的）；一個都沒有就用本月，並標示資料月數
// extra：{ fx: 外幣台幣價值, installments: 分期未還本金 }。外幣計入總資產，但不算緊急預備金或投資
export function healthScore(accounts, txs, investValue, today, extra) {
  const fxValue = (extra && extra.fx) || 0;
  const installmentsLeft = (extra && extra.installments) || 0;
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
  const assets = o.assets + investValue + fxValue;
  const liabilities = o.liabilities + installmentsLeft;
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
