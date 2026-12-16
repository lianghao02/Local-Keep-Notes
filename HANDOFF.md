# HANDOFF

## 核心元資料 (Metadata)
- **Repository**：`lianghao02/Local-Keep-Notes`
- **Branch**：`main`
- **Commit SHA**：`3118ae5`（附註標籤 `v1.3.1`：精簡頂部列與統一雙頁籤設定彈窗、防快取混版及空狀態直達載入資料夾）
- **Skill Version**：v1.0.0
- **Task Type**：RELEASE / HANDOFF
- **Local Path Hint**：`23_Local-Keep-Notes`

---

## 目前狀態
可交付

## 本輪目標
精簡頂部工具列並重構系統設定資訊架構（A+B 方案），釐清公務環境 Chrome 重開機清庫根因並確認 Edge 解套方案，同時完成 `v1.3.1` 快取防混版與空狀態直達載入本機資料夾雙按鈕收斂發布。

## 基準與已確認事實 (Baseline & Confirmed Facts)
- 上一交接基線為 `cedcf05`（`v1.3.0`＋`b007860` `tg-settings.local.json` 本機同步）；本輪於 `main` 累計兩筆實質提交：`36d79f9`（頂部列精簡與雙頁籤設定彈窗）與 `3118ae5`（`v1.3.1` 防快取混版與空狀態直達載入鈕，標籤 `v1.3.1`）。
- 已透過實際系統設定截圖 100% 確診公務電腦重開機資料歸零成因：公務 Chrome 經機關群組原則鎖定「在所有視窗關閉後刪除網站儲存到裝置的資料」且鎖死白名單；相對地，同機 **Microsoft Edge** 預設為「允許網站在您的裝置上儲存資料」且未遭鎖定，改以 Edge 安裝 PWA 獨立視窗即可重開機 0 點擊保留便箋，並完整支援本機資料夾自動同步。
- 全專案維持 100% 純靜態離線架構、`file://` 相容（無 ES Modules）、零外部 CDN／Web Fonts、零行內 `on*=` 與零 `innerHTML`；IndexedDB Schema（`LocalKeepNotesDB` v1）、ZIP 備份格式與 `sw.js` 18 項資產清單皆維持完全向後相容。

## 已完成 (Completed)
1. **頂部工具列精簡與角色分離（`36d79f9`）**：
   - 將 `#storageStatusBadge` 改為無框、無按鈕陰影、不可點擊之語意圓點純狀態指示燈（`.status-indicator`，顯示 `已同步：<資料夾名>` / `待恢復同步` / `本機已存・待備份` / `本機已備份` / `本機已就緒`）。
   - 右側保留唯一 `⚙ 設定` 按鈕（`#settingsBtn`），移除舊「管理」次級下拉選單與分散的 4 顆系統鈕，手機版也不再需多一層展開。
2. **統一雙頁籤設定彈窗 `#settingsModal`（`36d79f9`）**：
   - **頁籤 1（`📂 資料與備份`）**：整合「本機資料夾自動同步」與「📦 手動 ZIP 備份與還原」卡片（含匯出 ZIP、匯入 ZIP 與上次備份時間提示；選檔開啟匯入預覽確認視窗時自動關閉設定彈窗避免雙層疊加）。
   - **頁籤 2（`✈ Telegram 轉傳`）**：集中管理「記住在這台瀏覽器」與「一併於本機資料夾保存／載回 `tg-settings.local.json`」兩個憑證保存選項；尚未連結本機資料夾時自動鎖定並提供一鍵跳轉回頁籤 1。
   - 將原本 Telegram 內部的「4 步驟申請教學」改為同頁原生 `<details>` 可折疊區塊，消除雙層頁籤干擾；支援左右方向鍵切換雙頁籤與 `Esc`／遮罩關閉。
   - 修正 `css/app.css` 中 `.folder-status-value.is-warn` 原誤寫 `var(--series-warn)` 為 `var(--series-warning)`。
3. **`v1.3.1` 防快取混版與空狀態直達載入本機資料夾（`3118ae5`）**：
   - 升級 `sw.js` 快取名稱至 `local-keep-notes-v1.3.1`（啟動自動清除 `v1.3.0` 舊快取），且網路優先抓取強制使用 `new Request(event.request.url, { cache: 'no-cache', credentials: 'same-origin' })` 避開瀏覽器 HTTP 快取錯版。
   - `index.html` 本地 CSS 與 10 支 `<script>` 統一附帶 `?v=1.3.1` 版本參數（完全相容 `sw.js` `url.search = ''` 與 `file://` 本機直開），確保 HTML／CSS／JS 嚴格同版配對。
   - 空狀態且尚未連結資料夾時，直接顯示「📁 從文件載入資料夾」與「📂 自選資料夾載入…」雙主鈕，免進設定彈窗即可一鍵喚起資料夾選單載回；已記住資料夾待恢復授權時則顯示單一「🔄 恢復連結並載回『…』」按鈕。
   - 同步對齊 `js/config.js`、`sw.js`、`README.md`、`CHANGELOG.md` 版本至 `v1.3.1` 並建立附註標籤 `v1.3.1`。

## 異動檔案 (Changed Files)
- 本輪程式與樣式：`index.html`、`js/app.js`、`css/app.css`、`js/config.js`、`sw.js`
- 本輪文件：`README.md`、`CHANGELOG.md`、`HANDOFF.md`

## 刻意未修改 (Do Not Do / Deliberately Omitted)
- 不製作獨立 Windows 桌面版 `.exe`（因改用 Edge PWA 即零成本解套，避免引入桌面封裝與公務環境防毒／SmartScreen 維護負擔）。
- 不更動 IndexedDB `DB_NAME`／`DB_VERSION`、ZIP 備份結構、`sw.js` 18 項資產路徑與 `js/folder-sync.js`／`js/telegram.js` 核心資料層。
- 不拆動 `js/app.js` 既有架構，維持最小必要異動與零殘留舊 ID。

## 尚未完成 (Remaining Work)
- **P1 (阻斷/必須)**：無。
- **P2 (重要/當次)**：推送後待 GitHub Pages 建置完成，於 **Microsoft Edge** 開啟線上版安裝為獨立應用程式視窗，並自空狀態直接點選「📂 自選資料夾載入…」載回硬碟既有 `本機便箋資料`，確認重開機後便箋 0 點擊保留。
- **P3 (改善建議/暫緩)**：對照 Word／Excel 浮動小窗（Document PiP）、選配加密 ZIP、Telegram 傳送預覽、儲存用量面板、圖片複製、封存與版本記錄。

## 驗證結果 (Validation)
### 已執行測試與結果
- 殘留 ID 靜態掃描：已移除之舊頂部列與舊彈窗 ID 零殘留。
- `node --check`（`js/config.js`、`js/app.js`、`js/folder-sync.js`、`js/telegram.js`、`sw.js`）：全部 **PASS**。
- `node --test tests/domain.test.mjs`：**20/20 PASS**。
- 本機瀏覽器實測（`http://127.0.0.1:18424` 與 `http://127.0.0.1:18425`，0 `console error`／0 `pageerror`）：
  - **桌面 1366×768**：12 支 `?v=1.3.1` 靜態資源與 `sw.js` 全數 HTTP 200 載入、空狀態雙直達按鈕正確顯示、純狀態指示燈不可點擊（不誤開彈窗）、`⚙ 設定` 開啟統一彈窗、頁籤 1（資料夾同步＋手動 ZIP 區且不含 TG 勾選框）與頁籤 2（憑證集中＋未綁資料夾鎖定與一鍵跳轉＋4 步驟 `<details>` 展開）、`ArrowRight`／`Esc`／遮罩關閉與手動匯出 ZIP 全部 **PASS**，無水平溢出。
  - **手機 390×844**：純指示燈與 `⚙ 設定` 並排無重疊、空狀態雙按鈕垂直排列與雙頁籤彈窗皆無爆版與水平溢出（`390 / 390`）**PASS**。

### 尚未驗證項目
- 實體公務 Microsoft Edge 獨立視窗中連結真實硬碟資料夾、於頁籤 2 切換 `tg-settings.local.json` 及重開機 0 點擊保留實測。

### 已知風險 (Known Risks)
- `File System Access API` 僅支援桌面 Chromium（Edge／Chrome）之 HTTPS／localhost 環境；每次重新開啟視窗後仍須點一次「🔄 立即恢復同步」以符合瀏覽器硬碟寫入授權安全模型（Edge 模式下便箋本身會直接顯示於畫面）。
- 若仍在受機關群組原則限制「關閉即清空」的 Chrome 中使用，每次關閉瀏覽器後須透過空狀態雙按鈕重新選取本機資料夾載回。

## Git 狀態
- Commit：`3118ae5`（附註標籤 `v1.3.1`，加上本交接更新提交）
- Push：是（`origin/main` 與 tag `v1.3.1`）
- Working Tree：Clean
- Branch：`main`

## 下一步建議動作 (Next Recommended Action)
待 GitHub Pages 部署完成後，改用 **Microsoft Edge** 開啟線上版並安裝為獨立應用程式視窗，透過空狀態直達按鈕載回硬碟 `本機便箋資料` 即可開始日常使用；後續有新功能需求（如 Document PiP 浮動小窗）再另開新對話啟動下一輪開發。

## 發布狀態 (Release Status)
可發布
