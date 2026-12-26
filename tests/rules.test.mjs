// Firestore 安全規則測試：在本機模擬器上，用四種身分實際讀寫，不會碰到正式資料。
// 執行：npm run test:rules（需要 Java 21）。
import test, { before } from 'node:test';
import assert from 'node:assert/strict';

const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-my-finance';
const BASE = 'http://' + HOST + '/v1/projects/' + PROJECT + '/databases/(default)/documents';

// ---------- 身分 ----------
const b64 = function (o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); };
function token(uid, email, verified) {
  const now = Math.floor(Date.now() / 1000);
  return b64({ alg: 'none', typ: 'JWT' }) + '.' + b64({
    iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600,
    email: email, email_verified: verified, firebase: { sign_in_provider: 'google.com', identities: {} }
  }) + '.';
}
const owner = token('owner1', 'owner@example.com', true);
const viewer = token('viewer1', 'Viewer@example.com', true);           // 大小寫不同也要認得
const editor = token('editor1', 'editor@example.com', true);
const stranger = token('stranger1', 'stranger@example.com', true);
const impostor = token('impostor1', 'editor@example.com', false);      // 用別人的 Email 註冊、沒有驗證

// ---------- REST 小工具 ----------
function enc(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}
function fields(o) {
  return { fields: Object.fromEntries(Object.entries(o).map(function (e) { return [e[0], enc(e[1])]; })) };
}
async function call(method, path, auth, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = 'Bearer ' + auth;
  const res = await fetch(BASE + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined });
  await res.text();
  return res.status;
}
const create = function (auth, col, id, data) { return call('POST', '/' + col + '?documentId=' + encodeURIComponent(id), auth, fields(data)); };
const read = function (auth, path) { return call('GET', '/' + path, auth); };
const list = function (auth, col) { return call('GET', '/' + col, auth); };
const remove = function (auth, path) { return call('DELETE', '/' + path, auth); };
const set = function (auth, path, data) { return call('PATCH', '/' + path, auth, fields(data)); };
const patch = function (auth, path, data) {
  return call('PATCH', '/' + path + '?' + Object.keys(data).map(function (k) { return 'updateMask.fieldPaths=' + k; }).join('&'), auth, fields(data));
};
const where = function (auth, col, field, value) {
  return call('POST', ':runQuery', auth, { structuredQuery: {
    from: [{ collectionId: col }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: enc(value) } } } });
};
const OK = 200, DENIED = 403;

// ---------- 測試資料 ----------
const TX = { type: 'expense', amount: 1350, date: '2026-12-03', accountId: 'a1', category: '飲食', item: '聚餐', note: '', mood: 'normal', source: 'manual', createdAt: 'x' };
const TRADE = { code: 'MU', name: '美光', currency: 'USD', side: 'buy', date: '2026-07-29', shares: 70, priceCents: 77000, createdAt: 'x' };
const FX = { currency: 'JPY', side: 'buy', amountCents: 25000000, rate: null, date: '2026-12-01', createdAt: 'x' };
const PLAN = { name: '筆電', principal: 24000, months: 12, rateBp: 0, fee: 600, firstDate: '2026-12-10', createdAt: 'x' };
const REVIEW = { observations: ['a', 'b', 'c'], suggestions: ['d', 'e', 'f'], createdAt: 'x' };
const share = function (email, role) { return { ownerUid: 'owner1', ownerEmail: 'owner@example.com', email: email, role: role, createdAt: 'x' }; };
const L = 'users/owner1/';

before(async function () {
  const res = await fetch('http://' + HOST + '/emulator/v1/projects/' + PROJECT + '/databases/(default)/documents', { method: 'DELETE' });
  assert.equal(res.status, 200, '清空模擬器');
  assert.equal(await create(owner, L + 'accounts', 'a1', { name: '現金', type: 'cash', opening: 0, createdAt: 'x' }), OK);
  assert.equal(await create(owner, L + 'transactions', 't1', TX), OK);
  assert.equal(await create(owner, 'shares', 'owner1__viewer@example.com', share('viewer@example.com', 'viewer')), OK);
  assert.equal(await create(owner, 'shares', 'owner1__editor@example.com', share('editor@example.com', 'editor')), OK);
});

test('本人可以讀寫自己的帳本', async function () {
  assert.equal(await list(owner, L + 'transactions'), OK);
  assert.equal(await create(owner, L + 'transactions', 't2', TX), OK);
  assert.equal(await remove(owner, L + 'transactions/t2'), OK);
});

test('沒登入、沒被分享的人什麼都看不到', async function () {
  assert.equal(await list(null, L + 'transactions'), DENIED);
  assert.equal(await list(stranger, L + 'transactions'), DENIED);
  assert.equal(await read(stranger, L + 'accounts/a1'), DENIED);
  assert.equal(await create(stranger, L + 'transactions', 'x1', TX), DENIED);
});

test('可讀：看得到，不能新增、修改、刪除', async function () {
  assert.equal(await list(viewer, L + 'transactions'), OK);
  assert.equal(await read(viewer, L + 'accounts/a1'), OK);
  assert.equal(await create(viewer, L + 'transactions', 'v1', TX), DENIED);
  assert.equal(await remove(viewer, L + 'transactions/t1'), DENIED);
  assert.equal(await set(viewer, L + 'budgets/飲食', { amount: 6000 }), DENIED);
  assert.equal(await set(viewer, L + 'settings/profile', { hourlyWage: 200 }), DENIED);
});

test('可寫：可以新增和刪除記帳，但不能管理分享', async function () {
  assert.equal(await create(editor, L + 'transactions', 'e1', TX), OK);
  assert.equal(await remove(editor, L + 'transactions/e1'), OK);
  assert.equal(await set(editor, L + 'budgets/飲食', { amount: 6000 }), OK);
  assert.equal(await create(editor, 'shares', 'owner1__friend@example.com', share('friend@example.com', 'editor')), DENIED);
  assert.equal(await patch(editor, 'shares/owner1__viewer@example.com', { role: 'editor' }), DENIED);
  assert.equal(await remove(editor, 'shares/owner1__viewer@example.com'), DENIED);
});

test('Email 沒驗證的帳號，就算 Email 相同也不能讀寫', async function () {
  assert.equal(await list(impostor, L + 'transactions'), DENIED);
  assert.equal(await create(impostor, L + 'transactions', 'i1', TX), DENIED);
  assert.equal(await read(impostor, 'shares/owner1__editor@example.com'), DENIED);
});

test('不能替自己開權限', async function () {
  const forged = Object.assign(share('stranger@example.com', 'editor'));
  assert.equal(await create(stranger, 'shares', 'owner1__stranger@example.com', forged), DENIED);
  // ownerUid 寫自己、文件編號卻指向別人的帳本，也要擋下
  const mixed = Object.assign({}, forged, { ownerUid: 'stranger1', ownerEmail: 'stranger@example.com' });
  assert.equal(await create(stranger, 'shares', 'owner1__stranger@example.com', mixed), DENIED);
  assert.equal(await patch(viewer, 'shares/owner1__viewer@example.com', { role: 'editor' }), DENIED);
});

test('分享名單：主人看得到自己分享的，對方只看得到給自己的', async function () {
  assert.equal(await where(owner, 'shares', 'ownerUid', 'owner1'), OK);
  assert.equal(await where(viewer, 'shares', 'email', 'viewer@example.com'), OK);
  assert.equal(await where(viewer, 'shares', 'ownerUid', 'owner1'), DENIED);
  assert.equal(await list(stranger, 'shares'), DENIED);
});

test('主人可以改權限、取消分享，取消後立刻看不到', async function () {
  assert.equal(await create(owner, 'shares', 'owner1__stranger@example.com', share('stranger@example.com', 'viewer')), OK);
  assert.equal(await list(stranger, L + 'transactions'), OK);
  assert.equal(await patch(owner, 'shares/owner1__stranger@example.com', { role: 'editor' }), OK);
  assert.equal(await create(stranger, L + 'transactions', 's1', TX), OK);
  assert.equal(await patch(owner, 'shares/owner1__stranger@example.com', { email: 'other@example.com' }), DENIED);
  assert.equal(await patch(owner, 'shares/owner1__stranger@example.com', { role: 'admin' }), DENIED);
  assert.equal(await remove(owner, 'shares/owner1__stranger@example.com'), OK);
  assert.equal(await list(stranger, L + 'transactions'), DENIED);
});

test('欄位檢查：格式不對的資料寫不進去', async function () {
  const bad = async function (col, id, data) { assert.equal(await create(owner, L + col, id, data), DENIED, col + ' ' + JSON.stringify(data)); };
  await bad('transactions', 'b1', Object.assign({}, TX, { amount: 0 }));
  await bad('transactions', 'b2', Object.assign({}, TX, { amount: 99.5 }));
  await bad('transactions', 'b3', Object.assign({}, TX, { category: '薪水' }));
  await bad('transactions', 'b4', Object.assign({}, TX, { source: 'robot' }));
  await bad('transactions', 'b5', Object.assign({}, TX, { extra: 'x' }));
  await bad('trades', 'b6', Object.assign({}, TRADE, { currency: 'TWD' }));
  await bad('trades', 'b7', Object.assign({}, TRADE, { shares: 1.5 }));
  await bad('fx', 'b8', Object.assign({}, FX, { currency: 'XXX' }));
  await bad('fx', 'b9', Object.assign({}, FX, { rate: '0.2' }));
  await bad('installments', 'b10', Object.assign({}, PLAN, { rateBp: 3001 }));
  await bad('installments', 'b11', Object.assign({}, PLAN, { fee: 24000 }));
  await bad('reviews', '2026-12', Object.assign({}, REVIEW, { suggestions: ['d'] }));
  await bad('secrets', 'x', { a: 1 });
});

test('欄位檢查：正確的資料寫得進去', async function () {
  assert.equal(await create(owner, L + 'trades', 'g1', TRADE), OK);
  assert.equal(await create(owner, L + 'trades', 'g2', Object.assign({}, TRADE, { code: '0050', name: '元大台灣50', currency: 'TWD' })), OK);
  assert.equal(await create(owner, L + 'fx', 'g3', FX), OK);
  assert.equal(await create(owner, L + 'fx', 'g4', Object.assign({}, FX, { rate: '0.2050' })), OK);
  assert.equal(await create(owner, L + 'installments', 'g5', PLAN), OK);
  assert.equal(await set(owner, L + 'reviews/2026-12', REVIEW), OK);
  assert.equal(await set(owner, L + 'reviews/2026-12', REVIEW), OK, '可以重新產生');
  assert.equal(await set(owner, L + 'prices/MU', { priceCents: 80000, asOf: '2026-12-24', method: 'ai', updatedAt: 'x' }), OK);
});

test('#23 匯入：整批 300 筆一次寫入，有一筆不合格就全部不寫', async function () {
  const commit = function (auth, prefix, rows) {
    return call('POST', ':commit', auth, { writes: rows.map(function (r, i) {
      return {
        update: Object.assign({ name: 'projects/' + PROJECT + '/databases/(default)/documents/' + L + 'transactions/' + prefix + i }, fields(r)),
        currentDocument: { exists: false }
      };
    }) });
  };
  const rows = Array.from({ length: 300 }, function (_, i) { return Object.assign({}, TX, { amount: i + 1 }); });
  assert.equal(await commit(owner, 'own', rows), OK);
  assert.equal(await commit(editor, 'edit', rows), OK, '可寫的人也可以匯入');
  assert.equal(await commit(viewer, 'view', rows.slice(0, 2)), DENIED);
  assert.equal(await commit(stranger, 'none', rows.slice(0, 2)), DENIED);
  assert.equal(await commit(owner, 'bad', rows.slice(0, 5).concat([Object.assign({}, TX, { amount: 0 })])), DENIED);
  assert.equal(await read(owner, L + 'transactions/own299'), OK);
  assert.equal(await read(owner, L + 'transactions/bad0'), 404, '前面合格的也沒有寫進去');
});

test('想買清單：結案後不能改回來', async function () {
  assert.equal(await create(owner, L + 'wishlist', 'w1', { name: '耳機', price: 7490, addedAt: '2026-12-01', status: 'waiting', endedAt: null }), OK);
  assert.equal(await patch(owner, L + 'wishlist/w1', { price: 1 }), DENIED);
  assert.equal(await patch(owner, L + 'wishlist/w1', { status: 'skipped', endedAt: '2026-12-20' }), OK);
  assert.equal(await patch(owner, L + 'wishlist/w1', { status: 'bought', endedAt: '2026-12-21' }), DENIED);
});
