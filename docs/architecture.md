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
```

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
| 刪除 | 本人 | — |

帳戶與記帳不開放「修改」，記錯就刪掉重記。

## 畫面

網址 `#overview`、`#tx`、`#report`、`#budget`、`#accounts` 對應五個分頁，重新整理會停在同一頁。
