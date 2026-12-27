// Story #23：匯入 CSV。這個檔案只做解析與檢查，不碰畫面，也不碰資料庫。

import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, MOODS, TX_TYPES, validateTransaction } from './calc.js';

export const IMPORT_MAX_ROWS = 300;
export const IMPORT_MAX_BYTES = 1024 * 1024;

// 第一個名字和匯出的欄位相同，後面是其他記帳檔常見的寫法
const COLUMNS = {
  date: ['日期', '交易日期', '消費日期', 'date'],
  type: ['類型', '收支', '收支類型', 'type'],
  amount: ['金額', 'amount'],
  category: ['分類', '類別', 'category'],
  item: ['項目', '品名', '名稱', '說明', 'item'],
  account: ['帳戶', '付款帳戶', '轉出帳戶', 'account'],
  toAccount: ['轉入帳戶'],
  mood: ['心情'],
  note: ['備註', 'note']
};

// 台灣的 Excel 常把 CSV 存成 Big5：先當 UTF-8 讀，讀不通再用 Big5
export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    return new TextDecoder('big5').decode(bytes);
  }
}

// CSV 文字 → [{ line, cells }]；line 和 Excel 的列號相同，空白列略過。引號沒成對回傳 null
export function parseCsv(text) {
  const s = String(text).replace(/^\ufeff/, '');
  const rows = [];
  let line = 0;
  let cells = [];
  let cell = '';
  let quoted = false;
  const endRow = function () {
    cells.push(cell);
    line += 1;
    if (cells.some(function (c) { return c.trim() !== ''; })) rows.push({ line: line, cells: cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = false;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (quoted) return null;
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}

// 2026-12-05、2026/12/5、2026年12月5日、20261205、民國 115/12/05 → "2026-12-05"；看不懂回傳 null
export function readDate(text) {
  const s = String(text).trim().split(/[\sT]/)[0];
  const m = /^(\d{3,4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]) + (m[1].length === 3 ? 1911 : 0);
  const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[3])));
  const real = d.getUTCFullYear() === y && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
  return real && y >= 1900 ? d.toISOString().slice(0, 10) : null;
}

// "NT$1,200.00" → "1200"；支出寫成負數也可以。是不是大於 0 的整數交給 validateTransaction 檢查
function cleanAmount(text, type) {
  const s = text.replace(/NT\$|[$,，\s元]/gi, '').replace(/\.0+$/, '');
  return type === 'expense' ? s.replace(/^[-−]/, '') : s;
}

function findKey(names, text) {
  return Object.keys(names).find(function (k) { return names[k] === text || k === text.toLowerCase(); });
}

function sameKey(t) {
  return [t.date, t.type, t.amount, t.accountId, t.toAccountId || '', t.item || ''].join('|');
}

// 檔案內容 → { rows: [{ line, status, message, title, value }], needAccount } 或 { error }
// status：ok 可匯入、dup 帳本裡已經有、error 有問題（不能匯入）
export function readImport(text, accounts, txs, defaultAccountId) {
  const table = parseCsv(text);
  if (!table) return { error: '檔案讀不懂（裡面有引號沒有成對），請用 Excel 打開，再另存成 CSV' };
  if (table.length < 2) return { error: '檔案裡沒有紀錄' };
  const head = table[0].cells.map(function (c) { return c.trim().toLowerCase().replace(/\s*[（(].*$/, ''); });
  const at = {};
  Object.keys(COLUMNS).forEach(function (k) {
    at[k] = head.findIndex(function (h) { return COLUMNS[k].includes(h); });
  });
  const missing = ['date', 'type', 'amount'].filter(function (k) { return at[k] < 0; }).map(function (k) { return COLUMNS[k][0]; });
  if (missing.length > 0) return { error: '第一列找不到這些欄位：' + missing.join('、') };
  const body = table.slice(1);
  if (body.length > IMPORT_MAX_ROWS) {
    return { error: '一次最多匯入 ' + IMPORT_MAX_ROWS + ' 筆，這個檔案有 ' + body.length + ' 筆，請分成幾個檔案' };
  }

  // 帳本裡有幾筆一樣的，檔案裡就把前幾筆當重複；同一天買兩杯一樣的咖啡不會被誤判
  const existing = new Map();
  txs.forEach(function (t) { existing.set(sameKey(t), (existing.get(sameKey(t)) || 0) + 1); });

  let needAccount = false;
  const rows = body.map(function (r) {
    const get = function (k) {
      const s = at[k] < 0 ? '' : (r.cells[at[k]] || '').trim();
      return /^'[=+\-@]/.test(s) ? s.slice(1) : s;   // 匯出時為了 Excel 加的單引號，拿掉
    };
    const title = get('item') || get('category') || get('type') || '（空白）';
    const fail = function (message) { return { line: r.line, status: 'error', message: message, title: title }; };

    const type = findKey(TX_TYPES, get('type'));
    if (!type) return fail('類型要寫收入、支出或轉帳');
    const date = readDate(get('date'));
    if (!date) return fail(get('date') === '' ? '沒有日期' : '看不懂日期「' + get('date') + '」，請寫成 2026/12/27');
    const findAccount = function (name) {
      const a = accounts.find(function (x) { return x.name.trim().toLowerCase() === name.toLowerCase(); });
      return a ? a.id : null;
    };
    const accountId = get('account') === '' ? defaultAccountId : findAccount(get('account'));
    if (get('account') === '') needAccount = true;
    else if (!accountId) return fail('沒有「' + get('account') + '」這個帳戶');
    const toAccountId = type === 'transfer' ? findAccount(get('toAccount')) : '';
    if (type === 'transfer' && !toAccountId) {
      return fail(get('toAccount') === '' ? '轉帳要寫轉入帳戶' : '沒有「' + get('toAccount') + '」這個帳戶');
    }

    const known = (type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).includes(get('category'));
    const checked = validateTransaction({
      type: type, amount: cleanAmount(get('amount'), type), date: date, accountId: accountId, toAccountId: toAccountId,
      category: known ? get('category') : '其他', item: get('item'), note: get('note')
    }, accounts);
    if (checked.error) {
      return fail(checked.field === 'amount' ? '金額要是大於 0 的整數，檔案寫「' + get('amount') + '」' : checked.error);
    }
    const value = checked.value;
    value.source = 'manual';
    if (type === 'expense') value.mood = findKey(MOODS, get('mood')) || 'normal';

    const same = existing.get(sameKey(value)) || 0;
    if (same > 0) {
      existing.set(sameKey(value), same - 1);
      return { line: r.line, status: 'dup', message: '帳本裡已經有這一筆', title: title, value: value };
    }
    const changed = [];
    if (type !== 'transfer' && !known) {
      changed.push(get('category') === '' ? '沒寫分類，記成「其他」' : '沒有「' + get('category') + '」分類，記成「其他」');
    }
    if (get('item').length > value.item.length) changed.push('項目只留前 ' + value.item.length + ' 個字');
    if (get('note').length > value.note.length) changed.push('備註只留前 ' + value.note.length + ' 個字');
    return { line: r.line, status: 'ok', message: changed.join('；'), title: title, value: value };
  });
  return { rows: rows, needAccount: needAccount };
}

// 範例檔：欄位和匯出的一樣
export function sampleRows(accountName, today) {
  return [
    ['日期', '類型', '金額', '分類', '項目', '帳戶', '轉入帳戶', '心情', '備註'],
    [today, '支出', 120, '飲食', '午餐便當', accountName, '', '日常', ''],
    [today, '支出', 45, '交通', '公車', accountName, '', '日常', ''],
    [today, '收入', 1200, '家教', '家教一次', accountName, '', '', '']
  ];
}
