# 系統架構

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `index.html` | 畫面：登入與十個分頁 |
| `style.css` | 外觀（瑞士簡約風；內容最寬 1120px，寬螢幕分左右兩欄） |
| `app.js` | 登入、即時同步、帳本切換、匯率、呼叫 Gemini、畫面與表單 |
| `calc.js` | 純計算與輸入檢查，不碰畫面和 Firebase |
| `csv.js` | 匯入 CSV 的解析與檢查，不碰畫面和 Firebase |
| `ai.js` | 給 Gemini 的提示詞，以及檢查 AI 回傳內容；純函式 |
| `charts.js` | 圖表：資產組成條（HTML）、直條圖和折線圖（SVG） |
| `firebase-config.js` | Firebase 網頁設定（公開的前端設定） |
| `firestore.rules` | 安全規則 |
| `tests/` | 自動測試：`calc.test.mjs`、`ai.test.mjs`、`csv.test.mjs`、`rules.test.mjs` |
| `firebase.json` | 規則測試用的模擬器設定 |
| `.github/workflows/test.yml` | 推送時自動跑測試 |

Firebase SDK 13.5.1 從官方 CDN（https://www.gstatic.com/firebasejs/13.5.1/ ）載入，所有模組同一版本。AI 模組用到才載入。

## 外部服務

| 服務 | 用途 | 金鑰 |
| --- | --- | --- |
| Firebase Authentication | Google、Email／密碼登入，Email 驗證信 | 不用 |
| Cloud Firestore（asia-east1） | 存帳本，即時同步 | 不用，靠 `firestore.rules` |
| Firebase AI Logic（Gemini Developer API，`gemini-3.5-flash-lite`） | 一句話記帳、讀發票、讀股價（URL context）、月底回顧 | 程式裡沒有 Gemini API key |
| ExchangeRate-API（https://open.er-api.com/v6/latest/USD ） | 匯率，每天查一次，存在瀏覽器 | 不用 |

## 資料結構（Cloud Firestore）

```
users/{uid}/accounts/{id}        帳戶
  name, type（cash／bank／ewallet／credit）, opening（期初餘額，整數元）, createdAt

users/{uid}/transactions/{id}    記帳
  type（income／expense／transfer）, amount（整數元，> 0）, date "YYYY-MM-DD",
  accountId（轉帳時是轉出帳戶）, toAccountId（只有轉帳有）,
  category（支出或收入分類；轉帳是 ""）, item, note,
  mood（只有支出：happy／normal／stress／impulse）,
  source（manual／ai-text／ai-receipt）, createdAt

users/{uid}/budgets/{分類}        預算（文件編號就是分類）
  amount（月預算，整數元，> 0）

users/{uid}/trades/{id}          股票交易
  code, name, currency（TWD／USD）, side（buy／sell）, date, shares（整數股）,
  priceCents（每股價格 × 100）, createdAt

users/{uid}/prices/{代號}         現價
  priceCents, asOf（報價日期）, method（manual／ai）, updatedAt

users/{uid}/fx/{id}              外幣交易
  currency（USD／JPY／EUR／CNY／HKD／GBP／AUD）, side, amountCents（金額 × 100）,
  rate（成交匯率 "32.1500"，沒填是 null）, date, createdAt

users/{uid}/installments/{id}    分期
  name, principal（總金額）, months, rateBp（年利率 × 100，2.5% 是 250）, fee, firstDate, createdAt

users/{uid}/wishlist/{id}        想買清單
  name, price, addedAt, status（waiting／bought／skipped）, endedAt

users/{uid}/settings/profile     設定
  hourlyWage（時薪，整數元或 null）

users/{uid}/reviews/{YYYY-MM}    AI 月底回顧
  observations（3 句）, suggestions（3 句）, createdAt

shares/{主人 uid}__{對方 email}   分享
  ownerUid, ownerEmail, email（小寫）, role（viewer／editor）, createdAt
```

帳戶餘額、總覽、月報、預算進度、持股與平均成本、損益、分期未還本金、健康分數都不另外存，每次從紀錄算出來。

## 怎麼算

餘額＝期初＋這個帳戶的所有記帳。

| 記帳 | 現金／銀行／電子支付（有多少錢） | 信用卡（欠多少錢） |
| --- | --- | --- |
| 收入到這個帳戶 | ＋ | −（退款） |
| 從這個帳戶支出 | − | ＋（刷卡） |
| 從這個帳戶轉出 | − | ＋（預借現金） |
| 轉入這個帳戶 | ＋ | −（繳卡費） |

- 總資產＝現金、銀行、電子支付餘額＋台股市值＋美股市值＋外幣（美股和外幣用當天匯率換成台幣）
- 總負債＝信用卡已刷未繳＋分期未還本金
- 淨資產＝總資產 − 總負債
- 轉帳不算收入也不算支出

## 權限（firestore.rules）

帳本（`users/{uid}/` 底下所有資料）：

| 誰 | 讀 | 新增、修改、刪除 | 管理分享 |
| --- | --- | --- | --- |
| 主人 | 可以 | 可以 | 可以 |
| 被分享「可寫」 | 可以 | 可以 | 不行 |
| 被分享「可讀」 | 可以 | 不行 | 不行 |
| 其他人、沒登入 | 不行 | 不行 | 不行 |

- 被分享的人是用 Email 判斷，所以 Email 要驗證過才算數；規則用 `shares/{uid}__{email}` 這份文件查權限。
- 分享文件只有主人能建立、改權限、刪除；對方只讀得到給自己的那一份。
- 每種資料都檢查欄位：只能有固定欄位，金額、股數是大於 0 的整數，日期格式、分類、幣別要正確。
- 帳戶、記帳、股票、外幣、分期只能新增和刪除，記錯就刪掉重記；想買清單只能把「等待中」改成買了或不買了。
- 其他路徑一律拒絕。

## AI

1. 使用者按按鈕 → `ai.js` 組提示詞 → Gemini → `ai.js` 檢查格式與範圍 → 填進表單或列出結果 → 使用者確認 → 才寫進 Firestore。月底回顧例外：數字檢查通過就直接存進 `reviews`，不會改動帳務資料。
2. 一句話記帳只傳那句話和帳戶名稱；發票照片先縮小、去掉拍攝資訊再傳，不保存；月底回顧只傳統計數字。
3. 月底回顧提到的數字（10 以下和 100 不檢查）如果不在統計裡就不採用，換個說法請它重寫一次；月份和前後一年的年份可以出現。
4. 網頁、照片、句子裡的文字都當資料，提示詞寫明不照做裡面的指令。

## 畫面

網址 `#overview`、`#tx`、`#report`、`#budget`、`#invest`、`#sim`、`#health`、`#wish`、`#accounts`、`#share` 對應十個分頁，重新整理會停在同一頁。有人分享帳本給我時，最上方會多一列可以切換帳本；看別人的帳本時，會顯示是誰的帳本和自己的權限。
