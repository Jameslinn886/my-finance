# 錢跡｜個人理財帳本

給剛開始自己管錢的大學生用：把現金、銀行、信用卡、電子支付記在同一個地方，隨手記帳，看清楚錢花去哪，並知道自己的財務狀況健不健康。

網址：https://jameslinn886.github.io/my-finance/

## 功能
規格與驗收條件見 `docs/PRD.md`。

已完成（基本功能）：
1. **登入**：Google 帳號或 Email／密碼，只有自己看得到自己的帳本
2. **帳戶**：現金、銀行、電子支付、信用卡（負債）
3. **記帳**：收入、支出、轉帳（提款、繳卡費），餘額自動計算
4. **資產總覽**：總資產、總負債、淨資產
5. **月報表**：收入、支出、結餘、各分類占比、和上個月比較
6. **預算**：每個分類的月預算，80% 變黃、超支變紅

規劃中（額外功能，見 PRD Story #7–#16）：投資組合、AI 一句話記帳、拍發票記帳、財務健康分數、拿鐵因子雷達、複利模擬、這筆等於工作幾小時、想買清單＋冷靜期、消費心情標記、AI 月底理財回顧。

## 使用技術
- HTML、CSS、JavaScript（不用框架、不用 npm），部署在 GitHub Pages
- Firebase：Authentication（Google、Email／密碼）、Cloud Firestore，從官方 CDN 載入
- 安全規則：`firestore.rules`（所有資料只限本人）

## 在自己電腦上執行
1. 把這個 repo clone 下來
2. 用本機伺服器開啟資料夾（直接雙擊 index.html 不行，ES Module 要透過伺服器載入），擇一：
   - VS Code 安裝 Live Server，在 `index.html` 按右鍵 →「Open with Live Server」
   - 終端機在專案資料夾執行 `python3 -m http.server 5500`，再打開 http://localhost:5500/
3. 登入後先到「帳戶」新增帳戶，再開始記帳

改了 `firestore.rules` 之後，要到 Firebase 主控台 →「Firestore」→「規則」貼上並發布才會生效。

## 文件
- 需求規格：`docs/PRD.md`
- 資料結構、餘額算法與權限：`docs/architecture.md`
- AI 專案守則：`AGENTS.md`

這是公開 repo，只放程式碼、規格書和假資料，不放任何真實帳務資料。
