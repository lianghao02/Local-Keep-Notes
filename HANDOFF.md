# HANDOFF

## 核心元資料 (Metadata)
- **Repository**：`lianghao02/Local-Keep-Notes`
- **Branch**：`main`
- **Commit SHA**：`36d79f9`（精簡頂部列為純狀態指示燈＋唯一設定入口，整合資料、ZIP 備份還原與 Telegram 雙頁籤設定彈窗）
- **Skill Version**：v1.0.0
- **Task Type**：IMPROVE / HANDOFF
- **Local Path Hint**：`23_Local-Keep-Notes`

---

## 目前狀態
可交付

## 本輪目標
精簡頂部工具列並重構系統設定資訊架構（A+B 方案）：將頂部 5 個元件收整為「純狀態指示燈＋唯一 `⚙ 設定` 鈕」，並將本機資料夾自動同步、手動 ZIP 備份／還原與 Telegram 轉傳設定整併為單一雙頁籤設定彈窗。

## 基準與已確認事實 (Baseline & Confirmed Facts)
- 上一交接基線為 `cedcf05`（`v1.3.0`＋`b007860` `tg-settings.local.json` 本機同步）；本輪於 `main` 新增實質提交 `36d79f9`。
- 頂部工具列原本同時裸露狀態膠囊、TG 設定、本機資料夾、匯出備份、匯入還原共 5 個元件，且 `tg-settings.local.json` 勾選框與「記住在這台瀏覽器」分散在兩個彈窗；現已統一角色分工（左：純狀態指示燈 `Status`；右：唯一 `⚙ 設定` `Action`）與設定歸屬。
- 全專案維持 100% 純靜態離線架構、`file://` 相容（無 ES Modules）、零外部 CDN／Web Fonts、零行內 `on*=` 與零 `innerHTML`；IndexedDB Schema（`LocalKeepNotesDB` v1）、ZIP 備份格式與 `sw.js` 18 項資產清單皆維持完全向後相容。

## 已完成 (Completed)
1. **頂部工具列精簡與角色分離（`36d79f9`）**：
   - 將 `#storageStatusBadge` 改為無框、無按鈕陰影、不可點擊之語意圓點純狀態指示燈（`.status-indicator`，顯示 `已同步：<資料夾名>` / `待恢復同步` / `本機已存・待備份` / `本機已備份` / `本機已就緒`）。
   - 右側保留唯一 `⚙ 設定` 按鈕（`#settingsBtn`），移除舊「管理」次級下拉選單與分散的 4 顆系統鈕，手機版也不再需多一層展開。
2. **統一雙頁籤設定彈窗 `#settingsModal`（`36d79f9`）**：
   - **頁籤 1（`📂 資料與備份`）**：整合「本機資料夾自動同步」與「📦 手動 ZIP 備份與還原」卡片（含匯出 ZIP、匯入 ZIP 與上次備份時間提示；選檔開啟匯入預覽確認視窗時自動關閉設定彈窗避免雙層疊加）。
   - **頁籤 2（`✈ Telegram 轉傳`）**：集中管理「記住在這台瀏覽器」與「一併於本機資料夾保存／載回 `tg-settings.local.json`」兩個憑證保存選項；尚未連結本機資料夾時自動鎖定並提供一鍵跳轉回頁籤 1。
   - 將原本 Telegram 內部的「4 步驟申請教學」改為同頁原生 `<details>` 可折疊區塊，消除雙層頁籤干擾；支援左右方向鍵切換雙頁籤與 `Esc`／遮罩關閉。
   - 順手修正 `css/app.css` 中 `.folder-status-value.is-warn` 原誤寫 `var(--series-warn)` 為 `var(--series-warning)`。

## 異動檔案 (Changed Files)
- 本輪程式與樣式：`index.html`、`js/app.js`、`css/app.css`
- 本輪文件：`HANDOFF.md`

## 刻意未修改 (Do Not Do / Deliberately Omitted)
- 不更動 `sw.js` 資產清單、IndexedDB `DB_NAME`／`DB_VERSION`、ZIP 備份結構與 `js/folder-sync.js`／`js/telegram.js` 核心資料層。
- 不拆動 `js/app.js` 既有架構，維持最小必要異動與零殘留舊 ID。

## 尚未完成 (Remaining Work)
- **P1 (阻斷/必須)**：無。
- **P2 (重要/當次)**：推送後待 GitHub Pages 建置完成，於線上版按 `Ctrl + Shift + R` 重新整理確認新版頂部列與雙頁籤設定彈窗，並實測本機資料夾已連結狀態下於頁籤 2 切換 `tg-settings.local.json` 勾選框。
- **P3 (改善建議/暫緩)**：對照 Word／Excel 浮動小窗（Document PiP）、選配加密 ZIP、Telegram 傳送預覽、儲存用量面板、圖片複製、封存與版本記錄。

## 驗證結果 (Validation)
### 已執行測試與結果
- 殘留 ID 靜態掃描：已移除之舊頂部列與舊彈窗 ID 零殘留。
- `node --check`（`js/app.js`、`js/folder-sync.js`、`js/telegram.js`、`sw.js`）：全部 **PASS**。
- `node --test tests/domain.test.mjs`：**20/20 PASS**。
- 本機瀏覽器實測（`http://127.0.0.1:18424`，0 `console error`／0 `pageerror`）：
  - **桌面 1366×768**：純狀態指示燈不可點擊（不誤開彈窗）、`⚙ 設定` 開啟統一彈窗、頁籤 1（資料夾同步＋手動 ZIP 區且不含 TG 勾選框）與頁籤 2（憑證集中＋未綁資料夾鎖定與一鍵跳轉＋4 步驟 `<details>` 展開）、`ArrowRight`／`Esc`／遮罩關閉與手動匯出 ZIP 全部 **PASS**，無水平溢出。
  - **手機 390×844**：純指示燈與 `⚙ 設定` 並排無重疊、雙頁籤彈窗單欄卡片／ZIP 區／展開教學皆無爆版與水平溢出（`390 / 390`）**PASS**。

### 尚未驗證項目
- 實體公務 Chrome 環境中已連結真實硬碟資料夾後，於「✈ Telegram 轉傳」頁籤切換 `tg-settings.local.json` 寫入／載回實測（本機隔離瀏覽器無法操作原生資料夾挑選對話框）。

### 已知風險 (Known Risks)
- `File System Access API` 僅支援桌面 Chromium（Chrome／Edge）之 HTTPS／localhost 環境；不支援環境下「✈ Telegram 轉傳」頁籤會自動隱藏資料夾同步 TG 勾選框，並可透過頁籤 1 下方手動 ZIP 備份／還原保護資料。
- PWA 線上版若尚未觸發 Service Worker 更新，須以 `Ctrl + Shift + R` 強制重新整理（或於後續升版時遞增 `sw.js` `CACHE_NAME`）。

## Git 狀態
- Commit：`36d79f9`（加上本交接更新提交）
- Push：是（`origin/main`）
- Working Tree：Clean
- Branch：`main`

## 下一步建議動作 (Next Recommended Action)
線上版部署完成後於實際瀏覽器 `Ctrl + Shift + R` 檢視新版頂部列與雙頁籤設定彈窗手感；若要讓已安裝 PWA 自動更新無需手動強刷，可於下一輪累積調整時一併升版 `v1.3.1`（更新 `sw.js` 快取版本與 `js/config.js`）。

## 發布狀態 (Release Status)
可發布
