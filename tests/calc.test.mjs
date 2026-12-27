// 計算測試：數字都來自各階段的驗收條件（docs/stage-*.md）與期末報告範本的測試資料。執行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../calc.js';

// ---------- PRD 共用的假資料 ----------
const ACCOUNTS = [
  { id: 'cash', name: '現金', type: 'cash', opening: 3000 },
  { id: 'bank', name: '活存帳戶', type: 'bank', opening: 52000 },
  { id: 'pay', name: '電子支付', type: 'ewallet', opening: 1200 },
  { id: 'card', name: '信用卡', type: 'credit', opening: 4800 }
];
const ex = function (amount, date, category, more) {
  return Object.assign({ type: 'expense', amount: amount, date: date, category: category, accountId: 'cash', item: '', note: '', createdAt: date }, more);
};
const inc = function (amount, date, category, more) {
  return Object.assign({ type: 'income', amount: amount, date: date, category: category, accountId: 'bank', item: '', note: '', createdAt: date }, more);
};

// ---------- 期末報告範本的測試資料 ----------
const REPORT_TX = [
  inc(65600, '2026-12-01', '薪水', { item: '薪資' }),
  ex(1350, '2026-12-03', '飲食', { item: '聚餐', accountId: 'bank' }),
  ex(1080, '2026-12-05', '交通', { item: '交通', accountId: 'bank' }),
  ex(560, '2026-12-06', '飲食', { item: '晚餐', accountId: 'bank' }),
  ex(680, '2026-12-08', '購物', { item: '衣服', accountId: 'bank' }),
  ex(5000, '2026-12-10', '娛樂', { item: '卡拉OK', accountId: 'bank' }),
  ex(2960, '2026-12-12', '購物', { item: '聖誕禮物', accountId: 'bank' }),
  ex(12000, '2026-12-15', '居住', { item: '房租', accountId: 'bank' })
];
const buy = function (code, currency, date, shares, priceCents) {
  return { code: code, name: code, currency: currency, side: 'buy', date: date, shares: shares, priceCents: priceCents, createdAt: date };
};
const REPORT_TRADES = [
  buy('2330', 'TWD', '2026-11-26', 10, 215000),
  buy('0050', 'TWD', '2026-11-06', 650, 9300),
  buy('0050', 'TWD', '2026-12-15', 175, 8600),
  buy('MU', 'USD', '2026-07-29', 70, 77000),
  buy('MU', 'USD', '2026-11-05', 50, 66000)
];
const fxBuy = function (currency, amountCents, rate) { return { currency: currency, side: 'buy', amountCents: amountCents, rate: rate, date: '2026-12-01', createdAt: 'x' }; };
const REPORT_FX = [fxBuy('USD', 185000, null), fxBuy('JPY', 25000000, null), fxBuy('EUR', 500000, null)];

test('#2 帳戶：名稱、重複、期初金額的檢查', function () {
  assert.equal(c.validateAccount({ name: ' ', type: 'cash', opening: '0' }, []).error, '請輸入帳戶名稱');
  assert.equal(c.validateAccount({ name: '現金', type: 'cash', opening: '0' }, ACCOUNTS).error, '已經有同名的帳戶');
  assert.equal(c.validateAccount({ name: 'A', type: 'cash', opening: '1500.5' }, []).error, '請輸入 0 以上的整數金額');
  assert.equal(c.validateAccount({ name: 'A', type: 'cash', opening: '-1' }, []).error, '請輸入 0 以上的整數金額');
  assert.deepEqual(c.validateAccount({ name: 'A', type: 'bank', opening: '52,000' }, []).value, { name: 'A', type: 'bank', opening: 52000 });
});

test('#3 記帳：餘額照 PRD 一步一步算', function () {
  const txs = [];
  const bal = function (id) { return c.balances(ACCOUNTS, txs).get(id); };
  txs.push(ex(120, '2026-12-17', '飲食'));
  assert.equal(bal('cash'), 2880);
  txs.push(inc(8000, '2026-12-17', '家教'));
  assert.equal(bal('bank'), 60000);
  txs.push({ type: 'transfer', amount: 2000, date: '2026-12-17', accountId: 'bank', toAccountId: 'cash', category: '' });
  assert.deepEqual([bal('bank'), bal('cash')], [58000, 4880]);
  txs.push(ex(1290, '2026-12-17', '購物', { accountId: 'card' }));
  assert.equal(bal('card'), 6090);
  txs.push({ type: 'transfer', amount: 4800, date: '2026-12-17', accountId: 'bank', toAccountId: 'card', category: '' });
  assert.deepEqual([bal('bank'), bal('card')], [53200, 1290]);
});

test('#3 記帳：不合格的輸入', function () {
  const input = { type: 'expense', amount: '120', date: '2026-12-17', accountId: 'cash', category: '飲食', item: '', note: '' };
  ['0', '', '99.5', 'abc'].forEach(function (a) {
    assert.equal(c.validateTransaction(Object.assign({}, input, { amount: a }), ACCOUNTS).error, '請輸入大於 0 的整數金額');
  });
  assert.equal(c.validateTransaction(Object.assign({}, input, { type: 'transfer', toAccountId: 'cash' }), ACCOUNTS).error, '轉出和轉入不能是同一個帳戶');
  assert.equal(c.validateTransaction(Object.assign({}, input, { category: '薪水' }), ACCOUNTS).error, '請選擇分類');
});

test('#4 資產總覽：總資產 56,200、總負債 4,800、淨資產 51,400', function () {
  const o = c.overview(ACCOUNTS, []);
  assert.deepEqual([o.assets, o.liabilities, o.net], [56200, 4800, 51400]);
});

test('#5 月報：分類占比、和上月比較、轉帳不計', function () {
  const txs = [ex(6500, '2026-12-05', '飲食'), ex(1200, '2026-12-06', '交通'), ex(2300, '2026-12-07', '娛樂'),
    inc(8000, '2026-12-01', '家教'), ex(8000, '2026-11-10', '飲食'),
    { type: 'transfer', amount: 2000, date: '2026-12-02', accountId: 'bank', toAccountId: 'cash', category: '' }];
  const r = c.monthReport(txs, '2026-12');
  assert.deepEqual([r.income, r.expense, r.net, r.diff, r.diffPct], [8000, 10000, -2000, 2000, 25]);
  assert.deepEqual(r.categories, [{ category: '飲食', amount: 6500, pct: 65 }, { category: '娛樂', amount: 2300, pct: 23 }, { category: '交通', amount: 1200, pct: 12 }]);
  assert.equal(c.monthReport(txs, '2026-10').count, 0);
});

test('#5 圖表：每天支出與近 6 個月收支', function () {
  const daily = c.dailyExpense(REPORT_TX, '2026-12');
  assert.equal(daily.length, 31);
  assert.deepEqual([daily[2], daily[9], daily[14], daily[0]], [1350, 5000, 12000, 0]);
  const trend = c.monthTrend(REPORT_TX, '2026-12', 6);
  assert.deepEqual(trend.map(function (t) { return t.month; }), ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.deepEqual(trend[5], { month: '2026-12', income: 65600, expense: 23630 });
  assert.equal(c.daysInMonth('2028-02'), 29);
});

test('#3 #5 #6 剛打開看哪個月：本月沒紀錄就看最近一個有紀錄的月份', function () {
  assert.equal(c.defaultMonth(REPORT_TX, '2026-12-27'), '2026-12');
  assert.equal(c.defaultMonth(REPORT_TX, '2027-01-06'), '2026-12');
  assert.equal(c.defaultMonth(REPORT_TX.concat([ex(100, '2027-01-05', '飲食')]), '2027-01-06'), '2027-01');
  assert.equal(c.defaultMonth([ex(100, '2027-03-01', '飲食')], '2027-01-06'), '2027-01');   // 只有未來的紀錄
  assert.equal(c.defaultMonth([], '2027-01-06'), '2027-01');
});

test('#6 預算：80% 變黃、超過變紅', function () {
  const t = [ex(4800, '2026-12-05', '飲食')];
  assert.deepEqual(c.budgetStatus({ 飲食: 6000 }, t, '2026-12')[0], { category: '飲食', budget: 6000, spent: 4800, pct: 80, level: 'warn', over: 0 });
  t.push(ex(1500, '2026-12-06', '飲食'));
  assert.deepEqual(c.budgetStatus({ 飲食: 6000 }, t, '2026-12')[0], { category: '飲食', budget: 6000, spent: 6300, pct: 105, level: 'over', over: 300 });
  assert.equal(c.budgetStatus({ 飲食: 6000 }, t, '2027-01')[0].spent, 0);
  assert.ok(c.parseBudget('0').error);
  assert.deepEqual(c.parseBudget(''), { value: null });
});

test('#7 投資：平均成本與損益', function () {
  const trades = [buy('0050', 'TWD', '2026-01-02', 1000, 18000), buy('2330', 'TWD', '2026-01-03', 10, 100000)];
  const pf = c.portfolio(c.holdingsFrom(trades), { '0050': { priceCents: 20000 }, '2330': { priceCents: 200000 } }, null);
  assert.deepEqual(pf.rows.map(function (r) { return [r.code, r.value, r.gain, r.gainPct]; }), [['0050', 200000, 20000, 11.11], ['2330', 20000, 10000, 100]]);
  assert.deepEqual([pf.value, pf.cost, pf.gain, pf.gainPct], [220000, 190000, 30000, 15.79]);
  trades.push(buy('0050', 'TWD', '2026-02-02', 1000, 21000));
  const h = c.holdingsFrom(trades).find(function (x) { return x.code === '0050'; });
  assert.deepEqual([h.shares, h.avgCents], [2000, 19500]);
});

test('#7 投資：賣出不改平均成本，不能賣超過持有', function () {
  const trades = [buy('0050', 'TWD', '2026-03-01', 1000, 18000)];
  const sell = { code: '0050', name: 'x', currency: 'TWD', side: 'sell', date: '2026-04-01', shares: '400', price: '200' };
  assert.equal(c.validateTrade(Object.assign({}, sell, { shares: '1001' }), trades).error, '賣出股數不能超過持有的 1000 股');
  assert.equal(c.validateTrade(Object.assign({}, sell, { date: '2026-02-01' }), trades).error, '賣出股數不能超過持有的 0 股');
  const ok = c.validateTrade(sell, trades).value;
  const h = c.holdingsFrom(trades.concat([Object.assign({ createdAt: 'z' }, ok)]))[0];
  assert.deepEqual([h.shares, h.avgCents], [600, 18000]);
  // 已經在 5/1 賣光，就不能再補一筆 4/1 的賣出
  const sold = trades.concat([{ code: '0050', currency: 'TWD', side: 'sell', date: '2026-05-01', shares: 1000, priceCents: 1, createdAt: 'y' }]);
  assert.equal(c.validateTrade(sell, sold).error, '這天賣出的話，後面那筆賣出會不夠股數');
  assert.equal(c.sharesNeverNegative(sold.slice(1), '0050'), false);
});

test('#7 投資：代號要符合選的市場', function () {
  const input = { code: 'MU', name: '美光', currency: 'TWD', side: 'buy', date: '2026-07-29', shares: '70', price: '770' };
  assert.equal(c.validateTrade(input, []).error, '請輸入台股代號，例如 0050');
  assert.equal(c.validateTrade(Object.assign({}, input, { currency: 'USD' }), []).value.priceCents, 77000);
  assert.equal(c.validateTrade(Object.assign({}, input, { currency: 'USD', code: '2330' }), []).error, '請輸入美股代號，例如 MU');
  assert.equal(c.validateTrade(Object.assign({}, input, { code: '00632R' }), []).value.code, '00632R');
});

test('範本資料：三檔股票的平均成本與換算台幣', function () {
  const hs = c.holdingsFrom(REPORT_TRADES);
  const by = function (code) { return hs.find(function (h) { return h.code === code; }); };
  assert.deepEqual([by('2330').shares, by('2330').avgCents], [10, 215000]);
  assert.deepEqual([by('0050').shares, by('0050').costCents, by('0050').avgCents], [825, 7550000, 9152]);       // 75,500 元，平均 91.52
  assert.deepEqual([by('MU').shares, by('MU').costCents, by('MU').avgCents], [120, 8690000, 72417]);           // 86,900 美元，平均 724.17
  const pf = c.portfolio(hs, { MU: { priceCents: 80000 } }, { USD: '32.0000' });
  const mu = pf.rows.find(function (r) { return r.code === 'MU'; });
  assert.deepEqual([mu.gainCents, mu.gainPct, mu.value, mu.gain], [910000, 10.47, 3072000, 291200]);
  assert.deepEqual([pf.tw, pf.us, pf.missingRate], [97000, 3072000, false]);
});

test('沒有匯率時，美股不計入台幣合計並標示', function () {
  const pf = c.portfolio(c.holdingsFrom(REPORT_TRADES), {}, null);
  assert.deepEqual([pf.value, pf.us, pf.missingRate], [97000, 0, true]);
});

test('#17 外幣：匯率換算', function () {
  const rates = c.ratesFromUsdTable({ TWD: 32, JPY: 160, EUR: 0.8 });
  assert.deepEqual([rates.USD, rates.JPY, rates.EUR, rates.GBP], ['32.0000', '0.2000', '40.0000', undefined]);
  assert.equal(c.ratesFromUsdTable({ JPY: 160 }), null);
  const s = c.fxSummary(c.fxHoldings(REPORT_FX), rates);
  assert.deepEqual(s.rows.map(function (r) { return [r.currency, r.value, r.gain]; }), [['USD', 59200, null], ['JPY', 50000, null], ['EUR', 200000, null]]);
  assert.equal(s.value, 309200);
  assert.equal(c.fxSummary(c.fxHoldings(REPORT_FX), { USD: '32.0000' }).missingRate, true);
});

test('#17 外幣：填了買入匯率就算匯差，賣出不改平均匯率', function () {
  const list = [fxBuy('USD', 100000, '30.0000'), Object.assign(fxBuy('USD', 100000, '32.0000'), { date: '2026-12-02' })];
  let h = c.fxHoldings(list)[0];
  assert.deepEqual([h.cents, h.avgRate, h.costTwd], [200000, '31.0000', 62000]);
  const r = c.fxSummary([h], { USD: '32.5500' }).rows[0];
  assert.deepEqual([r.value, r.gain, r.gainPct], [65100, 3100, 5]);
  list.push({ currency: 'USD', side: 'sell', amountCents: 50000, rate: null, date: '2026-12-03', createdAt: 'z' });
  h = c.fxHoldings(list)[0];
  assert.deepEqual([h.cents, h.avgRate, h.costTwd], [150000, '31.0000', 46500]);
  const sell = { currency: 'USD', side: 'sell', amount: '1500.01', rate: '', date: '2026-12-05' };
  assert.equal(c.validateFx(sell, list).error, '賣出金額不能超過持有的 1,500 美元');
  assert.equal(c.validateFx(Object.assign({}, sell, { amount: '1500' }), list).value.amountCents, 150000);
  assert.equal(c.validateFx(Object.assign({}, sell, { side: 'buy', rate: '0' }), list).error, '匯率要大於 0，最多 4 位小數，或留空');
});

test('#18 分期試算：0 利率加手續費', function () {
  const p = c.installmentPlan({ principal: 24000, months: 12, rateBp: 0, fee: 600 });
  assert.deepEqual([p.monthly, p.interest, p.total, p.extra, p.aprPct], [2000, 0, 24600, 600, 4.7]);
  const q = c.installmentPlan({ principal: 10000, months: 3, rateBp: 0, fee: 0 });
  assert.deepEqual(q.rows.map(function (r) { return r.payment; }), [3334, 3333, 3333]);
});

test('#18 分期試算：本息平均攤還', function () {
  const p = c.installmentPlan({ principal: 300000, months: 36, rateBp: 350, fee: 3000 });
  assert.deepEqual([p.monthly, p.interest, p.total, p.aprPct], [8791, 16461, 319461, 4.17]);
  assert.equal(p.rows[35].balance, 0);
  assert.equal(p.rows.reduce(function (s, r) { return s + r.principal; }, 0), 300000);
  assert.equal(c.installmentPlan({ principal: 1200000, months: 84, rateBp: 250, fee: 0 }).monthly, 15587);
});

test('#18 分期試算：金額小、期數多時提早還完，不會變成負數', function () {
  [{ principal: 100, months: 60, rateBp: 300, fee: 0 }, { principal: 10000, months: 360, rateBp: 250, fee: 0 }, { principal: 10, months: 360, rateBp: 300, fee: 0 }].forEach(function (x) {
    const p = c.installmentPlan(x);
    assert.ok(p.rows.every(function (r) { return r.balance >= 0 && r.payment >= 0 && r.principal >= 0; }), JSON.stringify(x));
    assert.equal(p.rows.reduce(function (s, r) { return s + r.principal; }, 0), x.principal);
    assert.equal(p.rows[p.rows.length - 1].balance, 0);
  });
  const early = c.installmentStatus({ principal: 100, months: 60, rateBp: 300, fee: 0, firstDate: '2020-01-10' }, '2024-06-01');
  assert.deepEqual([early.remaining, early.nextDate, early.nextPayment], [0, null, 0]);   // 還完就沒有下一期
});

test('#18 分期試算：不合格的輸入', function () {
  const ok = { principal: '24000', months: '12', rate: '', fee: '' };
  assert.deepEqual(c.validateInstallment(ok).value, { principal: 24000, months: 12, rateBp: 0, fee: 0 });
  assert.equal(c.validateInstallment(Object.assign({}, ok, { rate: '2.5' })).value.rateBp, 250);
  assert.equal(c.validateInstallment(Object.assign({}, ok, { months: '361' })).field, 'months');
  assert.equal(c.validateInstallment(Object.assign({}, ok, { rate: '30.01' })).field, 'rate');
  assert.equal(c.validateInstallment(Object.assign({}, ok, { fee: '24000' })).field, 'fee');
});

test('#18 分期負債：依到期日自動減少未還本金', function () {
  const p = { principal: 24000, months: 12, rateBp: 0, fee: 600, firstDate: '2026-12-10' };
  assert.equal(c.installmentStatus(p, '2026-12-09').remaining, 24000);
  assert.deepEqual(c.installmentStatus(p, '2026-12-26'), { paid: 1, months: 12, monthly: 2000, remaining: 22000, nextDate: '2027-01-10', nextPayment: 2000 });
  assert.equal(c.installmentStatus(p, '2028-01-01').remaining, 0);
  assert.equal(c.addMonths('2026-01-31', 1), '2026-02-28');
});

test('範本資料：總資產、總負債、淨資產', function () {
  const rates = { USD: '32.0000', JPY: '0.2000', EUR: '40.0000' };
  const accounts = [{ id: 'bank', name: '活存帳戶', type: 'bank', opening: 0 }];
  const pf = c.portfolio(c.holdingsFrom(REPORT_TRADES), {}, rates);
  const s = c.assetSummary(accounts, REPORT_TX, pf, c.fxSummary(c.fxHoldings(REPORT_FX), rates), 22000);
  assert.deepEqual(s.parts.map(function (p) { return p.value; }), [41970, 97000, 2780800, 309200]);
  assert.deepEqual([s.assets, s.liabilities, s.net], [3228970, 22000, 3206970]);
});

test('#10 健康分數：PRD 的例子是 75 分', function () {
  const txs = ['2026-09', '2026-10', '2026-11'].flatMap(function (m) {
    return [inc(8000, m + '-01', '家教', { accountId: 'none' }), ex(6000, m + '-02', '飲食', { accountId: 'none' })];
  });
  const h = c.healthScore(ACCOUNTS, txs, 0, '2026-12-17');
  assert.deepEqual(h.items.map(function (i) { return i.score; }), [25, 25, 25, 0]);
  assert.equal(h.total, 75);
  assert.equal(h.tip, '還沒有投資：緊急預備金已經足夠，可以考慮每月定期定額');
  // 分期未還本金算負債、外幣算資產
  assert.equal(c.healthScore(ACCOUNTS, txs, 0, '2026-12-17', { fx: 0, installments: 30000 }).items[2].score, 0);
  assert.equal(c.healthScore(ACCOUNTS, txs, 0, '2026-12-17', { fx: 60000, installments: 30000 }).items[2].score, 15);
});

test('#11 拿鐵因子：12 次手搖飲', function () {
  const txs = Array.from({ length: 12 }, function (_, i) { return ex(60, '2026-12-' + String(i + 1).padStart(2, '0'), '飲食', { item: '手搖飲' }); });
  assert.deepEqual(c.latteFactors(txs, '2026-12-17')[0], { item: '手搖飲', count: 12, total: 720, yearly: 8640, fv10: 111803 });
  assert.equal(c.latteFactors(txs.slice(0, 7), '2026-12-17').length, 0);
});

test('#12 定期定額：每月 5,000、20 年', function () {
  assert.deepEqual([3, 6, 8].map(function (r) { return c.compoundFV(5000, r, 20); }), [1641510, 2310204, 2945102]);
  assert.ok(c.validateSimulation('0', '20').error);
  assert.ok(c.validateSimulation('5000', '51').error);
});

test('#13 工作幾小時', function () {
  assert.equal(c.hoursOf(1290, 200), 6.5);
  assert.equal(c.hoursOf(10000, 200), 50);
  assert.equal(c.hoursOf(1290, null), null);
});

test('#14 冷靜期', function () {
  assert.equal(c.coolingLeft('2026-12-10', '2026-12-10'), 7);
  assert.equal(c.coolingLeft('2026-12-10', '2026-12-17'), 0);
  assert.equal(c.savedByCooling([{ status: 'skipped', price: 7490 }, { status: 'bought', price: 100 }]), 7490);
});

test('#15 消費心情', function () {
  const txs = [ex(7900, '2026-12-01', '居住')].concat(['2026-12-04', '2026-12-11', '2026-12-18'].map(function (d) { return ex(700, d, '購物', { mood: 'impulse' }); }));
  assert.deepEqual(c.moodStats(txs, '2026-12'), { count: 3, amount: 2100, pct: 21, topDay: '星期五' });
});

test('#19 共用帳本：Email 與權限的檢查', function () {
  const shares = [{ email: 'a@example.com', role: 'viewer' }];
  assert.deepEqual(c.validateShare({ email: ' Bob@Example.com ', role: 'editor' }, 'me@example.com', shares).value, { email: 'bob@example.com', role: 'editor' });
  assert.equal(c.validateShare({ email: 'bob', role: 'editor' }, 'me@example.com', shares).error, 'Email 格式不正確');
  assert.equal(c.validateShare({ email: 'ME@example.com', role: 'editor' }, 'me@example.com', shares).error, '不用分享給自己');
  assert.ok(c.validateShare({ email: 'a@example.com', role: 'editor' }, 'me@example.com', shares).error);
  assert.equal(c.shareId('u1', 'a@example.com'), 'u1__a@example.com');
});

test('#20 搜尋與篩選', function () {
  const f = function (o) { return c.filterTxs(REPORT_TX, Object.assign({ month: '2026-12', query: '', category: '', accountId: '' }, o)).map(function (t) { return t.item; }); };
  assert.deepEqual(f({ category: '購物' }), ['聖誕禮物', '衣服']);
  assert.deepEqual(f({ query: '餐' }), ['晚餐', '聚餐']);
  assert.deepEqual(f({ query: '12,000' }), ['房租']);
  assert.deepEqual(f({ month: '2026-11' }), []);
  assert.equal(f({ month: null }).length, 8);
});

test('#20 匯出 CSV：特殊字元與公式開頭', function () {
  const rows = c.txCsvRows([ex(120, '2026-12-17', '飲食', { item: '便當, "大"', note: '=1+1' })], function () { return '現金'; });
  assert.equal(c.toCsv(rows), '日期,類型,金額,分類,項目,帳戶,轉入帳戶,心情,備註\r\n2026-12-17,支出,120,飲食,"便當, ""大""",現金,,日常,\'=1+1\r\n');
});

test('#1 登入錯誤不透露是 Email 還是密碼錯', function () {
  assert.equal(c.authErrorText('auth/wrong-password'), c.authErrorText('auth/user-not-found'));
});
