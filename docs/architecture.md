# 系統架構

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `index.html` | 畫面：登入、總覽、記帳、月報、預算、帳戶 |
| `style.css` | 外觀（手機優先，最寬 640px） |
| `app.js` | 登入、即時同步、畫面與表單 |
| `calc.js` | 純計算：餘額、總覽、月報、預算、輸入檢查、登入錯誤訊息；不碰畫面和 Firebase |
| `firebase-config.js` | Firebase 網頁設定（公開的前端設定） |
| `firestore.rules` | 安全規則 |

Firebase SDK 13.5.1 從官方 CDN（https://www.gstatic.com/firebasejs/13.5.1/）載入，所有模組同一版本，不用 npm。

## 資料結構（Cloud Firestore，asia-east1）

```
users/{uid}/accounts/{id}        帳戶
  name, type（cash／bank／ewallet／credit）, opening（期初餘額，整數元）, createdAt

users/{uid}/transactions/{id}    記帳
  type（income／expense／transfer）, amount（整數元，> 0）, date "YYYY-MM-DD",
  accountId（轉帳時是轉出帳戶）, toAccountId（只有轉帳有）,
  category（支出或收入分類；轉帳是 ""）, item, note, createdAt

users/{uid}/budgets/{分類}        預算（文件編號就是分類）
  amount（月預算，整數元，> 0）

users/{uid}/trades/{id}          投資交易（Story #7）
  code（代號，大寫英數）, name, side（buy／sell）, date, shares（整數股）,
  priceCents（每股價格，以「分」存整數，避免小數誤差）, createdAt

users/{uid}/prices/{代號}         現價（Story #7）
  priceCents, asOf（資料日期）, method（manual／ai）, updatedAt

users/{uid}/wishlist/{id}        想買清單（Story #14）
  name, price, addedAt, status（waiting／bought／skipped）, endedAt

users/{uid}/settings/profile     設定（Story #13）
  hourlyWage（時薪，整數元或 null）
```

記帳另外有 `mood`（Story #15，只有支出：happy／normal／stress／impulse，預設 normal）。

持股與平均成本、投資損益、健康分數、拿鐵因子、模擬結果都不另外存，每次從資料算出來。

不另外存的：帳戶餘額、總覽、月報、預算進度，每次從帳戶與記帳算出來，改了記帳就自動正確。

## 餘額怎麼算

餘額＝期初＋這個帳戶的所有記帳。

| 記帳 | 現金／銀行／電子支付（有多少錢） | 信用卡（欠多少錢） |
| --- | --- | --- |
| 收入到這個帳戶 | ＋ | −（退款） |
| 從這個帳戶支出 | − | ＋（刷卡） |
| 從這個帳戶轉出 | − | ＋（預借現金） |
| 轉入這個帳戶 | ＋ | −（繳卡費） |

淨資產＝現金、銀行、電子支付的餘額合計 − 信用卡欠款合計。轉帳不算收入也不算支出。

## 權限（firestore.rules）

| 動作 | 誰可以 | 另外檢查 |
| --- | --- | --- |
| 讀任何資料 | 只有本人（`users/{uid}` 的 uid 是自己） | 其他路徑一律拒絕 |
| 新增帳戶 | 本人 | 只能有固定欄位、名稱 1–20 字、類型是四種之一、期初是 0 以上整數 |
| 新增記帳 | 本人 | 只能有固定欄位、金額大於 0 的整數、日期格式、分類要符合收入或支出、轉帳的轉出和轉入不能相同 |
| 設定預算 | 本人 | 文件編號是支出分類之一、金額大於 0 的整數 |
| 新增投資交易 | 本人 | 只能有固定欄位、代號大寫英數 1–10 碼、股數與價格（分）是大於 0 的整數 |
| 更新現價 | 本人 | 文件編號是代號、價格大於 0 的整數、方式是 manual 或 ai |
| 想買清單 | 本人 | 新增時一定是「等待中」；更新只能把等待中改成買了或不買了，不能改金額 |
| 時薪設定 | 本人 | 只能是 `settings/profile` 這一份，時薪是大於 0 的整數或 null |
| 刪除 | 本人 | — |

帳戶與記帳不開放「修改」，記錯就刪掉重記。

## 畫面

網址 `#overview`、`#tx`、`#report`、`#budget`、`#invest`、`#health`、`#sim`、`#wish`、`#accounts` 對應九個分頁（窄螢幕會排成兩列），重新整理會停在同一頁。
