# 本機便箋手帳｜修訂與實作計畫（Codex 健檢 × AGY 覆核定稿）

2026-12-13 · 基準 `v1.0.0`（`9a1d46e`）➜ **已升版 `v1.0.1`（F01～F07 全數實作並通過單元測試與雙瀏覽器實測，準備提交並推送至 `origin/main`）。**

請搭配 [HANDOFF.md](HANDOFF.md) 與 [AGENTS.md](AGENTS.md) 閱讀。本文件整合 Codex 第一輪健檢與瀏覽器實測證據，以及 AGY 第二輪原始碼獨立覆核結果，並明確區分「必修正問題（F01～F07）」與「後續功能擴充評估」。

---

## 1. 目標與不可破壞邊界

### 修復目標
1. **保護使用者輸入與資料一致性（P1）**：按完成、Esc、點卡片、匯出備份或雙分頁開啟同一便箋時，最新輸入不可被舊值覆蓋；寫入失敗或尚未落盤時不可清空草稿，且必須可重試。
2. **確保備份檔案可還原且誠實標示狀態（P1／P2）**：程式不可匯出同版自己拒收的 ZIP；匯出必先落盤最新編輯；缺圖備份不可偽裝為完整備份；完整備份可安全補回本機遺失原圖而不覆蓋本機較新文字。
3. **消除高風險誤操作與狀態遺失（P2）**：垃圾桶篩選時清楚呈現實際清空範圍與空狀態；待辦清單與純文字來回切換保留勾選狀態與原始文字。

### 不可破壞邊界
- 維持 100% 純前端（HTML／CSS／Vanilla JS）、零外部 CDN、傳統 `<script>` 固定載入順序，完整相容 `file://` 本機直開與 GitHub Pages 離線 PWA。
- 保留既有 IndexedDB Schema（`DB_VERSION = 1`、`SCHEMA_VERSION = 1`）與 `v1.0.0` 匯出 ZIP 格式完全相容，不重建使用者資料庫。
- 維持現有「暖紙手帳觸感系」視覺設計、CSP、零行內 `on*` / `style`、`sw.js` `CACHE_PREFIX = 'local-keep-notes-'` 快取隔離與圖片 `Object URL` 回收規則。
- 維持 `v1.0.0` 既有備份語意（僅匯出非垃圾桶便箋）；本輪不擅自變更既有資料模型。
- 嚴格分離「問題修復」與「新功能擴充」，避免過度設計與無關重構；未經明確授權不進行 Commit、Push 或發布。

---

## 2. 雙方審查結果總表（Codex × AGY 獨立覆核）

AGY 已逐行覆核 `js/app.js`、`js/db.js`、`js/backup.js`、`js/domain.js`、`js/images.js`、`js/config.js`、`index.html` 與 `tests/domain.test.mjs`，並獨立重跑基準測試（9/9 通過）與語法檢查（全數通過）。**F01～F07 七項問題全數成立**，以下彙整覆核結論與補充發現：

| 編號 | 優先級 | 問題摘要 | 獨立覆核結論 | AGY 補充發現與計畫修訂重點 |
| --- | :---: | --- | :---: | --- |
| **F01** | **P1** | 舊內容覆蓋較新便箋（單頁與雙分頁） | 成立 | 1. 補發現：`openEditor` 為非同步（載入縮圖），快速連續點選不同卡片缺乏防重入序號（`editorOpenSeq`）。<br>2. 補發現：`flushEditorAutoSave` 硬寫 `deletedAt: null`，雙分頁時會讓已刪除便箋復活。<br>3. 修訂：`db.js` 保留 `saveNote(note)` 相容，新增條件寫入；衝突 UI 採輕量橫幅三選一（另存為新便箋／載入最新版／覆蓋），不做過度設計的 Diff 合併器。 |
| **F02** | **P1** | 儲存失敗或儲存中按完成仍清空草稿 | 成立 | 1. 補發現：`isSaving` 提前 `return` 後 `resetComposer` 會清除 `pendingSave`，直接丟失最後輸入。<br>2. 補發現：`addFilesToDraft` 未 `await` 儲存即跳出綠色成功 Toast；圖片解碼處理（`processImageBlob`）進行中缺乏等待鎖；`editorTelegramBtn` 未檢查儲存成功即送出；編輯窗內容清空時按完成會直接關窗蓋掉提示。<br>3. 修訂：統一採「單一串行寫入迴圈（Single-flight Save Queue）」回傳 `{ ok, reason, error }`，並追蹤 `pendingImageTasks`。 |
| **F03** | **P1** | 程式可匯出同版拒收的 ZIP | 成立 | 1. 補發現：`inspectBackupZip` 容量錯誤訊息硬寫 `'500 MB'` 未隨設定格式化。<br>2. 修訂：同意本輪最小修正（共用 `BACKUP_LIMITS` 檢核，支援測試注入自訂上限）；檢核前置於 `zip.generateAsync()` 之前，避免浪費記憶體；超限錯誤訊息附具體張數／容量與處置說明。 |
| **F04** | **P2** | 匯出漏掉最後輸入與完整性標記失準 | 成立 | 1. 補發現：匯入預覽的「先匯出目前資料留底」（`importPreBackupBtn`）未鎖按鈕防連點。<br>2. 修訂：匯出前 flush composer 只落盤、不收合清空草稿；`missingImages > 0` 仍允許下載搶救但不清除待備份狀態；匯出期間新變更以單一交易比對 `{ dirtyChanges, lastChangedAt }` 避免同毫秒碰撞。 |
| **F05** | **P2** | 垃圾桶篩選時清空範圍不明 | 成立 | 1. 補發現：垃圾桶非空但篩選 0 筆時，空狀態誤顯示「垃圾桶目前是空的」且隱藏清除篩選鈕，與上方「清空垃圾桶」橫幅矛盾。<br>2. 修訂：同意摘要與確認文案，並修正篩選 0 筆空狀態（清除篩選時維持於垃圾桶視圖）；二次確認時比對快照筆數防範範圍變動。 |
| **F06** | **P2** | 清單 ↔ 文字切換遺失勾選 | 成立 | 1. 補發現：`tests/domain.test.mjs` 第 193 行既有測試明確斷言無前綴舊輸出，須同步更新。<br>2. 修訂：同意統一輸出 `[x] ` 與 `[ ] `，確保即使原項目開頭含 `- `、`* `、`[x] ` 等字樣，雙向切換也不會被誤判或截字。 |
| **F07** | **P2** | 完整備份無法補回遺失圖片 | 成立 | 1. 補發現：`confirmImportBackup` 忽略 `failedImages` 直接關窗報成功。<br>2. 修訂：`inspectBackupZip` 以可選第三參數 `{ db }` 維持 2 參數向後相容；僅對 `toSkip` 對應之本機現存 `current.images` 檢查缺圖（單張查詢 `db.getImage`，不整庫讀出全部 Blob）；失敗時保留預覽彈窗供僅重試失敗項。 |

---

## 3. 分階段修復計畫與實作設計

> 執行順序：**階段一（F01 + F02）➜ 階段二（F03 ➜ F04 ➜ F07）➜ 階段三（F05 + F06）➜ 階段四（回歸測試與驗收）**。  
> 理由：F01 與 F02 共用 `db.js` 與草稿／編輯窗儲存管線，必須先定型；F04 依賴階段一的儲存結果回傳與等待機制；F03／F07 同屬備份模組但邏輯清楚可接續完成；F05／F06 影響範圍最集中，放第三階段收尾最乾淨。

---

### 階段一（P1）：保護正在編輯的內容（F01、F02）

#### F01｜編輯同一筆便箋時防止舊值覆蓋
**實作方式：**
1. **`js/db.js` 補齊原子讀寫介面（100% 相容既有 API）**：
   - 新增 `getNote(noteId)`：依 ID 直接讀取 IndexedDB（或 `memNotes`）最新單筆便箋。
   - 保留 `saveNote(note)` 預設行為不變（不影響釘選、卡片打勾、垃圾桶等呼叫點），另提供條件寫入介面 `saveNoteConditional(note, { expectedUpdatedAt, requireExisting })`：
     - 於**單一 `readwrite` transaction** 內先 `store.get(note.id)`；
     - 若 `requireExisting` 為真且查無紀錄，回傳 `{ ok: false, conflict: 'deleted', current: null }`；
     - 若 `current.deletedAt` 非空（另一分頁已移至垃圾桶），回傳 `{ ok: false, conflict: 'trashed', current }`；
     - 若 `expectedUpdatedAt != null && current.updatedAt !== expectedUpdatedAt`，回傳 `{ ok: false, conflict: 'stale', current }`；
     - 條件符合才寫入 `store.put(note)` 並於同邏輯更新 `dirtyChanges` / `lastChangedAt`，回傳 `{ ok: true, note }`（memory fallback 同步支援相同語意）。
2. **`js/app.js` 修正單頁 `composer -> editor` 開窗流程**：
   - `openEditor(noteId)` 遞增 `editorOpenSeq` 防止快速連點競態。
   - 若 `state.composer.draftNoteId === noteId`，**先執行 `const ok = await finishComposerNote()`**；若儲存失敗則中止開窗（保留底部草稿與錯誤提示）。
   - 定案後，透過 `await state.db.getNote(noteId)` 讀取最新資料庫現值（而非先前快取變數）；若便箋已被撤回、刪除或進垃圾桶，重整看板並停止開窗。
3. **`js/app.js` 加入編輯窗基準快照與 Dirty Check**：
   - 開窗與每次成功儲存後，記錄 `state.editor.baseUpdatedAt = note.updatedAt` 及 `state.editor.baseSnapshot`（序列化正規化後的 `title`, `body`, `mode`, `checklist`, `color`, `pinned`, `tags`, `images` IDs 與順序）。
   - `flushEditorAutoSave` 寫入前先比對目前表單快照與 `baseSnapshot`：**完全未變動時直接回傳 `{ ok: true, skipped: true }`**，完全不寫入 DB、不更動 `updatedAt`、不增加 `dirtyChanges`。
4. **`js/app.js` 輕量雙分頁衝突處理 UI（避免過度設計）**：
   - 編輯窗送出 `saveNoteConditional` 遇到 `conflict`（`stale` / `trashed` / `deleted`）時：
     - 標記 `state.editor.hasConflict = true`、暫停該窗自動覆寫（防抖不再自動覆蓋），保留使用者目前畫面輸入，**不關閉編輯窗**。
     - 於編輯窗內顯示衝突提示橫幅（說明另一分頁已修改／移入垃圾桶／刪除），提供三個明確按鈕：
       1. **「另存為新便箋」**（推薦安全路徑：產生新 `noteId` 寫入目前輸入並複製目前圖片參考，兩份輸入皆保留）；
       2. **「載入最新版」**（若 `conflict === 'stale'`，以 `current` 重載編輯窗並解除衝突；已進垃圾桶或已刪除時改顯示「放棄並關閉」）；
       3. **「仍以此內容覆蓋」**（明確授權以目前內容覆蓋，更新 `baseUpdatedAt` 並解除衝突）。

**驗收條件：**
- 單頁底部輸入 `v1`（建立卡片）➜ 改為 `v2` ➜ 於 450ms 防抖內點同一張卡片 ➜ 編輯窗顯示 `v2`；按 Esc 及重整後仍為 `v2`。
- 單頁底部建立便箋後將內容全清光，立即點原卡片 ➜ 不會開啟已撤回的空便箋。
- 雙分頁 A、B 同開 `before`；A 改為 `after` 並完成；B 未修改按完成／Esc ➜ 資料庫維持 `after` 且 `updatedAt` 不變、未誤標待備份。
- 雙分頁 A、B 同開 `before`；A 改為 `afterA` 完成，B 改為 `afterB` ➜ B 觸發衝突提示不直接覆蓋，點「另存為新便箋」後重整，兩筆內容皆完整保留；若 A 已刪除或移至垃圾桶，B 不會靜默復活該便箋。

---

#### F02｜儲存失敗及尚未完成時保留草稿
**實作方式：**
1. **單一串行寫入迴圈（Single-flight Save Queue）**：
   - 為 `state.composer` 與 `state.editor` 各增加 `activeSavePromise`、`pendingCommitTag`（取代原本 `isSaving` 直接提前 `return` 的寫法）。
   - `flushComposerAutoSave(commitPendingTag)` 與 `flushEditorAutoSave(commitPendingTag)` 一律回傳結構化結果：`{ ok: boolean, reason?: 'saved' | 'skipped' | 'retracted' | 'empty' | 'conflict' | 'error', error?: Error }`。
   - 若呼叫時 `activeSavePromise` 正在執行：標記 `pendingSave = true`（並累加 `pendingCommitTag`），**等待整個 `activeSavePromise` 迴圈跑完所有排隊變更**，回傳最後一次寫入結果。
2. **圖片解碼處理追蹤（`pendingImageTasks`）**：
   - `addFilesToDraft` 進行 `IMAGES.processImageBlob` 時，記錄進行中 Promise 至對應草稿的 `pendingImageTasks` Set；並於 `finishComposerNote`、`closeEditorWithFlush`、`handleExportBackup` 開始前先 `await waitForPendingImages(...)`。
   - `addFilesToDraft` 改為 `await` 自動儲存結果，**確認 `res.ok` 後才顯示綠色「已加入 N 張圖片並自動儲存」Toast**；若 `putImage` 或 `saveNote` 失敗，保留圖片縮圖預覽與 `savedInDb: false`，顯示錯誤 Toast 與狀態列「儲存失敗，請重試」。
3. **失敗防護與重試路徑**：
   - `finishComposerNote()`：等待圖片處理 ➜ `const res = await flushComposerAutoSave(true)` ➜ **僅在 `res.ok` 時呼叫 `resetComposer(true)`**；失敗時保留所有欄位、標籤、清單、圖片與錯誤狀態文字，使用者再點「完成」即可直接重試（並因 `draftNoteId` 保留不重覆建卡）。
   - `closeEditorWithFlush()`：等待圖片處理 ➜ `const res = await flushEditorAutoSave(true)` ➜ **僅在 `res.ok` 時呼叫 `closeEditor()`**；遇到 `error`、`conflict` 或 `empty` 時保持視窗開啟與錯誤提示（`empty` 時維持既有提示「不可空白，若不要請點刪除」）。
   - 同步確認 `Esc`、點背景遮罩、`Ctrl+Enter`、`editorCloseBtn`、`editorSaveBtn` 皆統一經由 `closeEditorWithFlush()` / `finishComposerNote()`，行為一致。
   - `editorTelegramBtn`：先 `const res = await flushEditorAutoSave(true)`，若 `!res.ok` 則中止轉傳並提示先解決儲存錯誤，避免送出舊內容。
   - 空白草稿自動撤回刪除時，僅在 `deleteNoteWithImages(oldId)` 成功後才清空 `draftNoteId`，並以 `try/catch` 回傳 `{ ok: false, reason: 'error' }` 防止未捕捉例外。
   - 狀態列儲存失敗時，提供清楚可點的「重試儲存」按鈕（或再次點「完成」皆可觸發重試），並維持 390px 窄螢幕不破版。

**驗收條件：**
- 使用測試替身模擬 `KeepNotesDB.prototype.saveNote` 或 `putImage` 拋出 `QuotaExceededError`：
  - 新增區按完成／Esc／Ctrl+Enter ➜ 文字、標籤、清單、圖片預覽皆保留，錯誤提示持續可見，未跳成功 Toast。
  - 編輯窗按完成／Esc／點遮罩／Ctrl+Enter ➜ 不關閉視窗、內容保留；點「傳到 TG」中止傳送不送舊版。
  - 恢復 DB 寫入後按重試／完成 ➜ 寫入成功、只建立 1 筆便箋、所有欄位與圖片皆完整。
- 模擬慢速寫入（例如 `saveNote` 延遲 600ms）：首次儲存進行中再輸入最後一行並立刻點「完成」➜ 等待排隊寫入完成後才收合，重整後最後一行完整留存。
- 模擬 `putImage` 失敗 ➜ 不出現「已加入圖片並自動儲存」綠色 Toast，恢復後重試圖片完整入庫。

---

### 階段二（P1／P2）：確保備份可用、完整與可補圖（F03、F04、F07）

#### F03（P1）｜統一匯出與匯入上限
**實作方式：**
1. **`js/backup.js` 抽取共用上限解析與檢核函式**：
   - 新增內部輔助函式 `resolveBackupLimits(options)`（預設讀取 `CONFIG.BACKUP_LIMITS`，允許測試透過 `options.limits` 傳入較小上限，避免測試配置 500 MiB）與 `assertBackupLimits(fileCount, totalBytes, limits, contextLabel)`。
   - 檔案數定義一致：`1`（`notes.json`）+ 去重後實際打包圖片數（不含資料夾項目）。
   - 解壓總量定義一致：UTF-8 編碼後的 `notes.json` 位元組數（`new TextEncoder().encode(notesJsonText).byteLength`）+ 去重後每張圖片原檔 `byteLength`（`blob.size` / `uint8array.byteLength`）。
2. **`exportBackupZip(db, options)` 前置檢核**：
   - 先收集唯一圖片清單與 `notesJsonText`，在呼叫 `zip.generateAsync()` **之前**即執行 `assertBackupLimits(...)`。
   - 超限時拋出明確錯誤（例如：`備份檔案數（1001 檔）超過單一備份安全上限（1000 檔，含 1 個索引檔與最多 999 張圖片），已中止匯出。請先整理或刪除不需要的舊圖片便箋後再試。`；容量超限亦同，動態顯示 `DOMAIN.formatBytes(...)`）。
   - 不觸發下載，不呼叫 `markBackedUp`，維持「有變更待備份」狀態。
3. **`inspectBackupZip(file, existingNotes, options)` 同步對齊**：
   - 使用同一 `resolveBackupLimits(options)` 與 `assertBackupLimits(...)`，移除原本硬寫 `'500 MB'` 的文案，改由 `DOMAIN.formatBytes(limits.maxUncompressedBytes)` 動態生成。

**驗收條件：**
- 999 張不同 ID 圖片 + `notes.json`（共 1,000 檔）可成功匯出，且可通過 `inspectBackupZip` 匯入預覽。
- 1,000 張不同 ID 圖片 + `notes.json`（共 1,001 檔）於匯出階段直接拒絕並顯示原因，不產生同版拒收的 ZIP，待備份狀態維持。
- 以測試注入小容量上限（含中文字 `notes.json` 驗證 UTF-8 多位元組計算）：恰好等於上限時匯出與匯入皆成功；上限 + 1 byte 時匯出與匯入皆拒絕。

---

#### F04（P2）｜先儲存再匯出，正確標示完整性
**實作方式：**
1. **`js/app.js` 統一匯出入口與防重入鎖**：
   - 頂部「匯出備份」（`exportBackupBtn`）與匯入彈窗「先匯出目前資料留底」（`importPreBackupBtn`）共用 `handleExportBackup()`；加入 `state.isExporting` 鎖定並同步 disable 兩個按鈕，避免連點重入。
2. **匯出前強制落盤最新輸入**：
   - 依序等待目前進行中的圖片處理（`waitForPendingImages`），再 flush 編輯窗（若開啟：`flushEditorAutoSave(true)`）與底部新增區（若有草稿、文字或待確認標籤：`flushComposerAutoSave(true)`，若提交了待確認標籤須同步 `renderComposerDraftUI()`，**但不收合清空草稿**）。
   - 若任一落盤失敗（`!res.ok`），立即中止匯出、保留草稿與錯誤狀態，並跳錯誤 Toast 說明「尚有未儲存成功的內容，請先修復後再匯出」。
3. **正確處理 `missingImages` 與匯出期間新變更**：
   - 在呼叫 `BACKUP.exportBackupZip(state.db)` 前讀取快照 `{ dirtyChanges, lastChangedAt } = await state.db.getBackupMeta()`。
   - 若 `res.missingImages.length > 0`：
     - 仍觸發下載（保留文字與其餘圖片供使用者搶救），但**不呼叫 `markBackedUp`**（不清除待備份狀態），改跳 `error`（或警示）Toast：「已匯出部分備份（X 則便箋、Y 張圖片），但有 Z 張圖片原檔遺失，本次未標記為完整備份」。
   - 若 `res.missingImages.length === 0`：
     - 於 `js/db.js` 新增 `markBackedUpIfUnchanged(exportedAt, expectedDirtyChanges, expectedLastChangedAt)`（單一 `readwrite` transaction 檢查 `meta`）：
       - 若匯出期間無新變更，將 `dirtyChanges` 歸零並寫入 `lastBackupAt`；
       - 若匯出期間使用者又有新變更，**保留 `dirtyChanges` 不歸零**，僅更新 `lastBackupAt`，讓頂部狀態維持「有變更待備份」。

**驗收條件：**
- 已有 `v1`，底部輸入 `new2` 後 450ms 內立刻按「匯出備份」（或開匯入預覽按「先匯出目前資料留底」）➜ 解開 ZIP 的 `notes.json` 可見 `new2`，且底部草稿不被意外收合清空。
- 貼上圖片後立刻按匯出 ➜ 圖片完成處理並落盤後才打包，ZIP 含該張圖片原檔。
- 模擬匯出前寫入失敗 ➜ 中止匯出、未下載不完整 ZIP、草稿保留。
- 模擬資料庫缺少 1 張原圖時匯出 ➜ Toast 明確告知缺 1 張原圖且未標記完整備份，狀態膠囊仍為待備份。
- 模擬匯出打包期間使用者修改另一則便箋 ➜ 匯出結束後狀態膠囊仍維持「有變更待備份」。

---

#### F07（P2）｜補回遺失圖片，維持本機較新的便箋
**實作方式：**
1. **區分「文字合併」與「缺圖修復」（100% 向後相容既有測試）**：
   - `DOMAIN.planBackupMerge(existingNotes, incomingNotes)` 維持既有文字合併規則（`toAdd` / `toUpdate` / `toSkip`）不變。
   - `BACKUP.inspectBackupZip(file, existingNotes, options)` 支援可選第三參數 `options = { db, limits }`：
     - 當提供 `options.db` 時，對 `plan.toSkip` 逐一查找對應的**本機現存便箋 `current`**（以 `current.images` 為唯一依據，**絕不讀取 `incoming.images`**，確保不復活使用者已移除的圖片）。
     - 收集 `current.images` 中尚未在 `plan.referencedImageIds` 出現、且 `zipImageIndex.has(img.id)` 的候選圖片 ID；逐一呼叫 `await options.db.getImage(imgId)`（避免整庫讀入所有 Blob 佔用記憶體），若 `!rec || !rec.blob` 則列入 `repairImageIds`（同時保留 `current` 上的 `meta` 供補圖命名與 MIME 推斷）。
     - 未傳 `options.db` 時 `repairImageIds` 為空陣列，完全相容舊有 2 參數單元測試。
2. **匯入預覽 UI 與確認條件更新**：
   - `handleImportFileSelected` 改傳 `{ db: state.db }` 給 `inspectBackupZip`。
   - 預覽彈窗明確顯示可補回缺圖數（於圖片統計格副標或說明列標示「含補回缺圖 N 張」／無新文字僅補圖時按鈕文字顯示「補回遺失圖片（N 張）」）。
   - `nothingToImport` 改為 `addCount === 0 && updateCount === 0 && repairImageCount === 0`；只要有可補圖片即可啟用確認按鈕。
3. **`applyBackupPlan` 補圖、縮圖重建與失敗重試**：
   - 針對 `repairImageIds` 同樣走 `imageHelper.processImageBlob(...)` 重建 `thumbBlob` 並寫入 `db.putImage(...)`，**完全不改動被略過便箋的文字、標籤與 `updatedAt`**。
   - 回傳擴充 `repairedImages` 與 `failedImageIds`（保留原有 `importedImages`、`failedImages` 欄位）。
   - `confirmImportBackup` 執行完畢後：
     - 若有成功補圖，釋放對應 `cardThumbPool` 舊快取並 `reloadNotesAndRender()`，卡片與燈箱立即顯示原圖。
     - 若 `result.failedImages > 0`：**不關閉匯入彈窗**，更新 `state.pendingImport` 僅保留尚未成功的圖片項目（避免重複寫入已成功便箋與圖片），在警告框顯示失敗張數，將確認按鈕改為「重試失敗圖片（N 張）」。全部成功後才關閉彈窗並顯示完整結果 Toast。

**驗收條件：**
- 先匯入缺 1 張圖的 ZIP（產生有圖片引用但 DB 無原檔的便箋），再匯入同 ID、同 `updatedAt` 的完整 ZIP ➜ 預覽顯示略過 1 則、可補回缺圖 1 張，確認按鈕可點。
- 確認還原後 ➜ 卡片縮圖與燈箱可正常開啟原圖；便箋文字、`updatedAt` 與總筆數完全不變；再次匯入同一完整 ZIP 時可補圖數為 0、不重複寫入。
- 本機便箋文字較新（`updatedAt` 較大）且移除了原圖 B、保留原圖 A（但 A 缺原檔）➜ 匯入舊完整 ZIP 僅補回 A，保留本機新版文字，且**不會**把已被移除的 B 寫回 DB。
- 模擬補圖時 `putImage` 失敗 ➜ 彈窗保留並提示失敗張數與重試鈕，恢復後點擊重試成功補回。

---

### 階段三（P2）：修正容易誤操作的細節（F05、F06）

#### F05｜垃圾桶篩選時清空範圍與空狀態明確化
**實作方式：**
1. **`renderNotesBoard` 修正摘要與零筆空狀態**：
   - 垃圾桶視圖下：
     - 若有啟用子篩選（搜尋字、標籤或紙色，亦即 `isTrashFiltered`）：摘要顯示 `垃圾桶共 ${trashedTotal} 則，目前顯示 ${filtered.length} 則`；
     - 無子篩選時顯示 `垃圾桶共 ${trashedTotal} 則`。
   - 當 `isTrashView && filtered.length === 0`：
     - 若 `trashedTotal === 0`：維持「垃圾桶目前是空的」；
     - 若 `trashedTotal > 0`：顯示「垃圾桶內找不到符合條件的便箋」（副標：`垃圾桶共有 ${trashedTotal} 則，清除篩選後即可檢視全部`）並顯示「清除篩選條件」按鈕；點擊該鈕在垃圾桶模式下僅清除搜尋／標籤／色票（維持停留在垃圾桶檢視，不意外跳回全部）。
2. **`handleEmptyTrashClick` 明確顯示實際清空範圍並防範圍漂移**：
   - 記錄 `state.emptyTrashConfirmSnapshot = { total: trashedTotal, visible: filtered.length }`。
   - 第一步點擊進入確認時：
     - 計算 `hiddenCount = Math.max(0, trashedTotal - filtered.length)`；
     - 若 `hiddenCount > 0`：按鈕文字為 `確定永久清空全部 ${trashedTotal} 則（含未顯示 ${hiddenCount} 則）？`；
     - 若 `hiddenCount === 0`：按鈕文字為 `確定永久清空全部 ${trashedTotal} 則？`。
   - 任何篩選變更、視圖切換、單筆復原／永久刪除觸發重繪時，若目前處於確認狀態且 `(trashedTotal, filtered.length)` 與快照不同，自動呼叫 `resetEmptyTrashBtn()`；第二次點擊時亦再次比對快照，不符則重新進入第一步確認而不直接刪除。
   - 檢查 390px 窄螢幕下橫幅與確認按鈕支援換行不水平溢出。

**驗收條件：**
- 垃圾桶有 `apple`、`banana` 兩則：
  - 無篩選 ➜ 摘要「垃圾桶共 2 則」，確認按鈕「確定永久清空全部 2 則？」。
  - 搜尋 `apple` ➜ 摘要「垃圾桶共 2 則，目前顯示 1 則」，確認按鈕「確定永久清空全部 2 則（含未顯示 1 則）？」。
  - 搜尋 `zzz`（0 筆符合）➜ 空狀態顯示「垃圾桶內找不到符合條件的便箋」且可點清除篩選，確認按鈕明確寫明「全部 2 則（含未顯示 2 則）」。
  - 進入確認後 3.5 秒內修改搜尋字或點單筆復原 ➜ 確認狀態自動取消，再點不會誤刪。

---

#### F06｜清單 ↔ 文字模式切換保留勾選狀態
**實作方式：**
1. **`js/domain.js` 更新 `checklistToText(checklist)`**：
   - 每個非空項目統一輸出標準前綴：
     - 已完成：`'[x] ' + text`
     - 未完成：`'[ ] ' + text`
   - 確認 `textToChecklist(text)` 的單次 `if / else if` 前綴解析行為：
     - `[x] 內容` ➜ `{ text: '內容', done: true }`；
     - `[ ] 內容` ➜ `{ text: '內容', done: false }`；
     - 即使原項目文字開頭為 `- 項目`、`* 項目`、`[x] 範例`，轉為 `[ ] - 項目` / `[ ] [x] 範例` 後再轉回清單，僅剝除最外層 `[ ] `，原始文字完整不截斷。
2. **同步更新單元測試**：
   - 更新 `tests/domain.test.mjs` 原第 193 行舊斷言，改為驗證 `[ ] ` / `[x] ` 輸出，並補上兩次往返、原有順序保留與特殊前綴文字保護測試。

**驗收條件：**
- 新增區與編輯窗各自建立含勾選與未勾選（及開頭含 `- `、`[x] `）之清單，切換「清單 ➜ 文字 ➜ 清單 ➜ 文字 ➜ 清單」各兩次並重整頁面：
  - 編輯窗內每個項目的文字、原始順序與勾選狀態 100% 保留（註：卡片預覽依既有設計將未完成項排前、已完成項排後，核對時以項目內容比對狀態）。

---

## 4. 階段四：回歸測試與交付驗收清單

實作完成後，於專案根目錄依序執行以下自動化檢查：

```powershell
git status -sb
node --test tests/domain.test.mjs
Get-ChildItem -Path js/*.js,sw.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { throw $_.Name } }
git diff --check
```

### 自動化單元測試補強（`tests/domain.test.mjs`）
- [x] **F03**：999 圖成功 / 1,000 圖拒絕；自訂小容量上限（含中文字 UTF-8 計算）等於上限通過、+1 byte 匯出與匯入皆拒絕（通過）。
- [x] **F06**：`checklistToText` / `textToChecklist` 保留勾選、雙次往返、順序不亂、特殊前綴（`- `、`* `、`[x] `）不被截字（通過）。
- [x] **F07**：同時間缺圖補回、本機較新文字保留且不復原已移除圖片、重複匯入不重複寫入、舊 2 參數呼叫向後相容（通過）。
- [x] **F01／F04 資料層**：以記憶體模式驗證 `saveNoteConditional` 的 `stale` / `trashed` / `deleted` 衝突判定與 `markBackedUpIfUnchanged` 變更保護（通過）。

### 獨立瀏覽器實測（隔離假資料，停用真實 Telegram 傳送）
- [x] **F01**：單頁 `<450ms`（0ms）點卡片顯示 `v2`、Esc 與重整保留；雙分頁未改關閉 `updatedAt` 與 `dirtyChanges` 完全不變；雙分頁衝突彈出橫幅並另存新便箋保留雙邊；他頁移入垃圾桶不復活（通過）。
- [x] **F02**：模擬 `saveNote` 與 `putImage` 拋出 `QuotaExceededError` 及 600ms 慢寫入延遲（新增區、編輯窗、Esc、編輯窗轉傳 TG 阻斷、圖片失敗不誤報成功、恢復重試）（通過）。
- [x] **F04**：輸入後 `<450ms`（1ms）立即匯出解開 ZIP 驗證含新輸入且不收合草稿；缺圖匯出顯示「缺少 1 張圖片原檔」且不標記已備份；匯出期間新變更維持待備份狀態（通過）。
- [x] **F05**：垃圾桶無篩選、搜尋 `apple`（顯示未顯示筆數與自動重置確認）、搜尋 `zzz`（0 筆空狀態與清除篩選留於垃圾桶）（通過）。
- [x] **F06**：清單 ↔ 純文字雙次往返並重整，保留順序、原文與勾選（通過）。
- [x] **F07**：部分 ZIP ➜ 完整 ZIP 預覽「補回遺失圖片（1 張）」➜ 模擬 `putImage` 失敗保留彈窗顯示「重試失敗圖片（1 張）」➜ 重試成功重建縮圖、燈箱開原圖且 `updatedAt` 與文字未改（通過）。
- [x] **核心回歸與響應式**：`file://` 本機直開 0 錯誤、本機 HTTP 與 PWA 斷網重整保留便箋、1440×900 與 390×844（`scrollWidth 375 <= innerWidth 390`）零水平溢出、全程 0 console errors（通過）。
- [x] 未測範圍單獨列明：實體手機／平板、觸控鍵盤、非 Chromium 瀏覽器、真實 Telegram API 送訊與線上 GitHub Pages 部署後複驗（尚未部署）。

---

## 5. 驗證紀錄追蹤表

| 階段 | 項目 | 目前狀態 | 實測驗證證據 |
| --- | --- | --- | --- |
| 0 | 雙 Agent 覆核與計畫定稿 | **已完成** | `node --test` 9/9、`node --check` 全通過、F01～F07 逐碼確認 |
| 一 | F01、F02（P1） | **已完成並通過** | 單元測試 + Playwright `<450ms` 單頁／雙分頁衝突、`QuotaExceededError`、600ms 慢寫入、`putImage` 失敗重試、TG 阻斷全數通過 |
| 二 | F03、F04、F07（P1／P2） | **已完成並通過** | 999／1,000 圖與 UTF-8 容量單測、Playwright `1ms` 匯出解包、缺圖警示、匯出期變更保護、部分 ➜ 完整 ZIP 補圖重試與燈箱全數通過 |
| 三 | F05、F06（P2） | **已完成並通過** | 瀏覽器實測垃圾桶無篩選／搜尋／0 筆空狀態／快照重置；雙次清單切換與特殊前綴單測＋重整實測全數通過 |
| 四 | 完整回歸與交接 | **已完成並通過** | `node --test` 13/13、`node --check` 全通過、`git diff --check` 0 錯誤、`file://` 直開、PWA 斷網重整、1440px／390px 無溢出、0 console errors |

---

## 6. 後續選配功能評估（獨立於本輪修復，尚未核定）

> 原則：先完成 F01～F07 修復並穩定驗收，再由使用者依實際使用痛點挑選項目進入下一版本（如 `v1.1.0`），不混入本輪修復，也不預先改動版本號。

### A 類｜高實用價值・低開發成本（建議下階段優先納入候選）
| 功能項目 | 實用價值 | 開發／維護成本 | 資料相容影響 | 備註 |
| --- | --- | --- | --- | --- |
| **首頁隱私說明精準化** | 高（避免與 TG 轉傳功能語意矛盾） | 極低（1 行文案） | 無 | 改為「預設僅儲存於本機，主動轉傳時才將便箋內容送往 Telegram」 |
| **一鍵複製便箋文字** | 高（日常貼入公文／對話高頻剛需） | 低（原生 Clipboard API） | 無 | 支援純文字與 `[x]` / `[ ]` 清單格式 |
| **`file://` 與網站版資料搬移說明** | 高（減少瀏覽器來源隔離造成「資料不見」誤解） | 極低（匯入／匯出彈窗短提示） | 無 | 說明透過 ZIP 匯出／匯入即可跨環境移轉 |
| **輕量儲存用量與備份提醒** | 高（強化本機離線工具安心感） | 低（統計 `meta.size` + 上次備份時間） | 無 | 直接加總圖片大小，跨 `file://` 亦準確 |
| **未完成待辦篩選／最近修改排序切換** | 中高（筆記變多與待辦控管實用） | 低（擴充 `filterAndSortNotes`） | 無 | 不破壞既有拖曳排序資料 |

### B 類｜中實用價值・中開發成本（視實際使用回饋按需挑選）
| 功能項目 | 實用價值 | 開發／維護成本 | 資料相容影響 | 備註 |
| --- | --- | --- | --- | --- |
| **Telegram 傳送前預覽與確認** | 中高（防誤點直接把便箋外送） | 中低（重用 Modal） | 無 | 建議若常用 TG 轉傳可優先做 |
| **缺圖完整性掃描** | 中（搭配 F07 補圖形成閉環） | 低～中 | 無 | 宜收納於備份／儲存視窗，避免頂部按鈕過多 |
| **複製為新便箋** | 中（適用重複型清單模板） | 中低 | 無（圖片可共享 ID，須涵蓋刪除參考測試） | 排在「一鍵複製文字」之後 |
| **緊湊清單檢視／整張圖片下載** | 中（進階瀏覽與輸出需求） | 中 | 無 | 單張圖片已可於燈箱下載 |
| **圖片複製與多圖排序** | 中（重度圖文筆記需求） | 中（含觸控／鍵盤排序交互） | 無 | 確認有實際重排需求再做 |

### C 類｜高成本或牽動資料結構（建議暫緩，避免過度設計）
| 功能項目 | 暫緩理由 |
| --- | --- |
| **封存（Archive）** | 需新增欄位與新篩選視圖，增加篩選列複雜度與舊版備份交互邊界；筆記量未達數百則前效益有限。 |
| **文字版本記錄（Revision History）** | 需擴充 IndexedDB Store / Schema 版本、管控歷史容量上限與撰寫 Diff 介面，對輕量離線便箋屬過度設計。 |
| **超大備份分卷匯出（F03 延伸）** | 需設計跨卷 Manifest 與多檔還原流程；實務上單一備份已可容納 999 張圖／500 MiB，待確有超量需求再規劃。 |
