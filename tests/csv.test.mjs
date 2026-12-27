// 匯入 CSV 的測試，例子和 docs/stage-3.md 的 Story #23 相同。執行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, txCsvRows } from '../calc.js';
import { decodeCsv, parseCsv, readDate, readImport, sampleRows, IMPORT_MAX_ROWS } from '../csv.js';

const accounts = [{ id: 'a1', name: '現金' }, { id: 'a2', name: '活存帳戶' }];
const nameOf = function (id) { return accounts.find(function (a) { return a.id === id; }).name; };
const HEAD = '日期,類型,金額,分類,項目,帳戶,轉入帳戶,心情,備註\r\n';
const read = function (body, txs, account) { return readImport(HEAD + body, accounts, txs || [], account || 'a1'); };
const statuses = function (r) { return r.rows.map(function (x) { return x.status; }); };

test('#23 解析：引號、逗號、換行、空白列，列號和 Excel 相同', function () {
  assert.deepEqual(parseCsv('\ufeffa,b\r\n\r\n"便當, ""大""","第一行\n第二行"\nc,'), [
    { line: 1, cells: ['a', 'b'] },
    { line: 3, cells: ['便當, "大"', '第一行\n第二行'] },
    { line: 4, cells: ['c', ''] }
  ]);
  assert.equal(parseCsv('a,"沒有關'), null);
});

test('#23 編碼：UTF-8 和 Excel 的 Big5 都讀得到中文', function () {
  assert.equal(decodeCsv(new TextEncoder().encode('日期')), '日期');
  assert.equal(decodeCsv(Uint8Array.from([0xa4, 0xe9, 0xb4, 0xc1])), '日期');
});

test('#23 日期：常見寫法與民國年，不存在的日期不收', function () {
  ['2026-12-05', '2026/12/5', '2026.12.05', '2026年12月5日', '20261205', '115/12/05', '2026/12/5 13:20'].forEach(function (s) {
    assert.equal(readDate(s), '2026-12-05', s);
  });
  ['2026-02-30', '26/12/05', '12/05', '昨天', ''].forEach(function (s) { assert.equal(readDate(s), null, s); });
});

test('#23 匯出的檔案可以原樣匯回來，已經有的全部標成重複', function () {
  const txs = [
    { type: 'expense', amount: 120, date: '2026-12-17', accountId: 'a1', category: '飲食', item: '便當, "大"', note: '=1+1', mood: 'happy', source: 'manual' },
    { type: 'income', amount: 48000, date: '2026-12-05', accountId: 'a2', category: '薪水', item: '薪水', note: '', source: 'manual' },
    { type: 'transfer', amount: 3000, date: '2026-12-06', accountId: 'a2', toAccountId: 'a1', category: '', item: '', note: '', source: 'manual' }
  ];
  const text = toCsv(txCsvRows(txs, nameOf));
  assert.deepEqual(readImport(text, accounts, [], 'a1').rows.map(function (r) { return r.value; }), txs);
  assert.deepEqual(statuses(readImport(text, accounts, txs, 'a1')), ['dup', 'dup', 'dup']);
});

test('#23 重複：帳本有一筆、檔案有兩筆一樣的，只有第一筆算重複', function () {
  const coffee = { type: 'expense', amount: 65, date: '2026-12-10', accountId: 'a1', category: '飲食', item: '咖啡', note: '' };
  const line = '2026-12-10,支出,65,飲食,咖啡,現金,,,\r\n';
  assert.deepEqual(statuses(read(line + line, [coffee])), ['dup', 'ok']);
});

test('#23 金額：逗號、NT$、.00、支出寫負數可以；小數、0、收入寫負數不行', function () {
  const r = read('2026-12-01,支出,"NT$1,200.00",飲食,聚餐,現金,,,\r\n2026-12-01,支出,-80,飲食,早餐,現金,,,\r\n' +
    '2026-12-01,支出,12.5,飲食,糖果,現金,,,\r\n2026-12-01,支出,0,飲食,贈品,現金,,,\r\n2026-12-01,收入,-500,其他,退款,現金,,,\r\n');
  assert.deepEqual(statuses(r), ['ok', 'ok', 'error', 'error', 'error']);
  assert.deepEqual([r.rows[0].value.amount, r.rows[1].value.amount], [1200, 80]);
  assert.equal(r.rows[2].message, '金額要是大於 0 的整數，檔案寫「12.5」');
  assert.equal(r.rows[2].line, 4);
});

test('#23 分類不認得記成其他並說明；帳戶不認得不能匯入', function () {
  const r = read('2026-12-01,支出,90,餐費,早餐,現金,,,\r\n2026-12-01,支出,90,飲食,早餐,悠遊卡,,,\r\n2026-12-01,轉帳,90,,,現金,,,\r\n');
  assert.deepEqual(statuses(r), ['ok', 'error', 'error']);
  assert.equal(r.rows[0].value.category, '其他');
  assert.equal(r.rows[0].message, '沒有「餐費」分類，記成「其他」');
  assert.equal(r.rows[1].message, '沒有「悠遊卡」這個帳戶');
  assert.equal(r.rows[2].message, '轉帳要寫轉入帳戶');
});

test('#23 沒有帳戶欄位時，記到選的帳戶；欄位名稱換寫法也認得', function () {
  const r = readImport('交易日期,收支,金額（元）,類別,說明\n115/12/01,支出,90,飲食,早餐\n', accounts, [], 'a2');
  assert.equal(r.needAccount, true);
  assert.deepEqual(r.rows[0].value, {
    type: 'expense', amount: 90, date: '2026-12-01', accountId: 'a2', item: '早餐', note: '', category: '飲食', source: 'manual', mood: 'normal'
  });
});

test('#23 整個檔案不能用時說明原因', function () {
  assert.equal(readImport('名稱,價格\n早餐,90\n', accounts, [], 'a1').error, '第一列找不到這些欄位：日期、類型、金額');
  assert.equal(readImport(HEAD, accounts, [], 'a1').error, '檔案裡沒有紀錄');
  const many = '2026-12-01,支出,1,飲食,x,現金,,,\r\n'.repeat(IMPORT_MAX_ROWS + 1);
  assert.match(read(many).error, /一次最多匯入 300 筆，這個檔案有 301 筆/);
});

test('#23 範例檔可以直接匯入', function () {
  const r = readImport(toCsv(sampleRows('現金', '2026-12-26')), accounts, [], 'a1');
  assert.deepEqual(statuses(r), ['ok', 'ok', 'ok']);
  assert.equal(r.needAccount, false);
});
