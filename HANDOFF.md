# HANDOFF

## 核心元資料 (Metadata)
- **Repository**：`lianghao02/Local-Keep-Notes`
- **Branch**：`main`
- **Commit SHA**：`v1.0.1` 發布提交（基準 `9a1d46e`，最新 SHA 請以 `git log -1` 為準）
- **Skill Version**：v1.0.0（`lianghao-development`）
- **Task Type**：RELEASE（已完成 F01～F07 修復、升版 `v1.0.1` 並獲授權提交與推送）
- **Local Path Hint**：`23_Local-Keep-Notes`
- **線上版**：[GitHub Pages](https://lianghao02.github.io/Local-Keep-Notes/)（推送至 `origin/main` 後由 GitHub Pages 自動部署 `v1.0.1`）

---

## 目前狀態
**可交付（v1.0.1 已升版、驗證通過並獲授權提交與推送）** — F01～F07 七項問題已全數依 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) 實作並驗證完成，`js/config.js`、`sw.js` 與 `CHANGELOG.md` 已同步升版為 `v1.0.1`。

## 本輪目標
依核准之 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) 分階段修復 F01～F07（P1／P2），維持純前端離線架構、`file://` 直開與 `v1.0.0` 資料／ZIP 相容性，不更動版本號且未經同意不提交或發布。

## 基準與已確認事實 (Baseline & Confirmed Facts)
- **基準提交**：`main...origin/main` 於 `9a1d46e`（`v1.0.0`）。
- **相容性維持**：未變更 `DB_VERSION = 1`、`SCHEMA_VERSION = 1`、`sw.js` `CACHE_PREFIX = 'local-keep-notes-'`，零外部 CDN、零行內 `on*` / `style=` 屬性，維持傳統 `<script>` 載入順序。

## 已完成 (Completed)
- **階段一（F01、F02）**：
  - [js/db.js](js/db.js)：新增 `getNote(noteId)`、`saveNoteConditional(note, options)`（單一 `readwrite` 交易原子檢查 `stale`／`trashed`／`deleted` 並同步更新 `meta`，保留原有 `saveNote(note)` 介面相容）、`markBackedUpIfUnchanged(...)` 與 Node 測試匯出。
  - [js/app.js](js/app.js)、[index.html](index.html)、[css/app.css](css/app.css)：`openEditor` 先等待底部草稿定案並重讀 DB 最新值（含 `editorOpenSeq` 防重入）；編輯窗建立基準快照（未改關閉略過寫入、不動 `updatedAt` 與待備份狀態）；新增雙分頁衝突橫幅（另存為新便箋／載入最新版／仍以此內容覆蓋）；建立 Single-flight 儲存佇列與 `pendingImageTasks` 等待鎖，失敗保留草稿並提供重試鈕；圖片儲存成功後才跳成功 Toast；編輯窗轉傳 TG 前先驗證落盤成功。
- **階段二（F03、F04、F07）**：
  - [js/backup.js](js/backup.js)：統一 `exportBackupZip` 與 `inspectBackupZip` 之 `BACKUP_LIMITS` 檔數與 UTF-8 位元組上限檢核（前置於壓縮前，支援測試自訂上限）；`inspectBackupZip` 支援可選第三參數 `{ db }`，針對被略過便箋僅依本機現存 `current.images` 單張檢出可補回缺圖；`applyBackupPlan` 支援補圖重建縮圖並區分 `missingInZipImages` 與可重試失敗圖片。
  - [js/app.js](js/app.js)、[index.html](index.html)：匯出前統一落盤最新編輯（含 `importPreBackupBtn` 共用防連點鎖，且不收合底部草稿）；缺圖匯出顯示警示且不清除待備份狀態；匯出期間新變更以 `markBackedUpIfUnchanged` 保留待備份；匯入預覽顯示補回缺圖張數、允許純補圖啟用確認鈕，部分圖片失敗時保留彈窗僅重試失敗項。
- **階段三（F05、F06）**：
  - [js/app.js](js/app.js)：垃圾桶篩選時顯示「垃圾桶共 X 則，目前顯示 Y 則」與「確定永久清空全部 X 則（含未顯示 Z 則）？」，確認期間條件或筆數變動自動重置並於二次點擊比對快照；修正垃圾桶篩選 0 筆誤顯示「垃圾桶目前是空的」之問題，清除篩選後留在垃圾桶視圖。
  - [js/domain.js](js/domain.js)：`checklistToText` 統一輸出 `[x] `／`[ ] `，保護雙向切換保留勾選狀態、順序與 `- `／`[x] ` 等特殊前綴原文。
- **階段四（測試與驗證）**：
  - [tests/domain.test.mjs](tests/domain.test.mjs)：由 9 項擴充至 **13 項**，補齊 F01／F04 資料層、F03 檔數與 UTF-8 容量邊界、F06 雙次往返與特殊前綴、F07 缺圖補回與本機新版保護測試。

## 異動檔案 (Changed Files)
- `js/config.js`（升版 `1.0.1`）
- `sw.js`（升級 `CACHE_NAME` 至 `local-keep-notes-v1.0.1`）
- `CHANGELOG.md`（新增 `v1.0.1` 更新日誌）
- `js/db.js`
- `js/domain.js`
- `js/backup.js`
- `js/app.js`
- `index.html`
- `css/app.css`
- `tests/domain.test.mjs`
- `IMPLEMENTATION_PLAN.md`
- `HANDOFF.md`

## 刻意未修改 (Do Not Do / Deliberately Omitted)
- 未納入第 6 節後續選配功能（依要求將修復與新功能分離，待下一版本規劃）。
- 維持 `DB_VERSION = 1` 與 `SCHEMA_VERSION = 1`，確保與 `v1.0.0` 本機資料與 ZIP 備份 100% 相容。

## 尚未完成 (Remaining Work)
- **P1 (阻斷/必須)**：無（F01、F02、F03 已完成並驗證）。
- **P2 (重要/當次)**：無（F04、F05、F06、F07 已完成並驗證）。
- **P3 (改善建議/暫緩)**：
  - 後續選配功能（A／B／C 三類評估列於 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) 第 6 節）。
  - 若決定發布修正版（例如 `v1.0.1`），再同步更新 `js/config.js`、`sw.js` `CACHE_NAME`、`CHANGELOG.md` 並部署後於線上複驗。

## 驗證結果 (Validation)
### 已執行測試與結果
- `node --test tests/domain.test.mjs`：**13/13 通過**。
- `js/*.js` 與 `sw.js` `node --check`：全數通過。
- `git diff --check`：無格式或空白異常。
- **獨立瀏覽器實測（`browser` subagent + Playwright MCP，本機靜態伺服器 `http://127.0.0.1:4179/` 與 `file://` 直開，隔離假資料，全程未呼叫 Telegram API）**：
  - **F01**：單頁 `0ms`（`<450ms`）點卡片顯示 `v2`、Esc 與重整保留；雙分頁未改關閉保留 `after-tab-a` 且 `updatedAt`、`dirtyChanges` 完全不變；雙分頁衝突彈出橫幅、另存新便箋保留雙邊；他頁移至垃圾桶觸發 `trashed` 衝突且未復活。
  - **F02**：模擬 `saveNote` 與 `putImage` `QuotaExceededError` 保留草稿／預覽、顯示重試鈕且不誤報成功 Toast；編輯窗失敗時阻斷 TG 轉傳；恢復重試成功僅建 1 則；模擬 `600ms` 慢寫入併存 `slow-line-1\nslow-line-2`。
  - **F04**：`1ms`（`<450ms`）立即匯出解開 ZIP 驗證含 `new2-sub450-export` 且不收合草稿；缺圖匯出顯示「缺少 1 張圖片原檔」且未標記已備份；匯出期間新變更維持「有變更待備份」。
  - **F05**：無篩選／搜尋 `apple`／搜尋 `zzz`（0 筆空狀態與清除篩選維持於垃圾桶）／確認快照重置全數通過。
  - **F06**：新增區與編輯窗雙次切換「清單 ↔ 純文字」並重整，順序、原文（含 `- 原文短橫線`）與勾選 100% 保留。
  - **F07**：部分 ZIP 匯入 ➜ 完整 ZIP 預覽「補回遺失圖片（1 張）」➜ 模擬 `putImage` 失敗保留彈窗顯示「重試失敗圖片（1 張）」➜ 恢復重試補回原圖與 `thumbBlob`、卡片縮圖與燈箱可開原圖、`updatedAt` 與內文不變。
  - **回歸與響應式**：`file://` 直開 0 錯誤；PWA Service Worker 斷網重整正常顯示已存便箋；`1440×900` 與 `390×844`（`scrollWidth 375 <= innerWidth 390`）零水平溢出；全程 **0 console errors / 0 page errors**。

### 尚未驗證項目
- 實體手機與平板裝置、實體觸控鍵盤與手勢。
- Firefox／Safari 等非 Chromium 瀏覽器。
- 真實 Telegram Bot API 連線傳送（依測試規範停用真實憑證與外送）。
- 線上 GitHub Pages 部署後複驗（待發布後執行）。

### 已知風險 (Known Risks)
- 現行線上版（GitHub Pages）仍為 `v1.0.0`，須待使用者確認提交並部署（且升級 `sw.js` `CACHE_NAME`）後，線上 PWA 使用者才會收到更新。

## Git 狀態
- Commit：本輪 `v1.0.1` 已獲授權提交（詳見 `git log -1`）
- Push：是（推送至 `origin/main`）
- Working Tree：Clean
- Branch：`main`

## 下一步建議動作 (Next Recommended Action)
1. 待 GitHub Pages 部署完成後，於線上版抽驗 `v1.0.1` Service Worker 快取更新與核心操作。
2. 後續若規劃 `v1.1.0`，可由 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) 第 6 節 A 類高價值低成本項目中挑選啟動。

## 發布狀態 (Release Status)
**已發布 v1.0.1（提交並推送至 `origin/main`）**
