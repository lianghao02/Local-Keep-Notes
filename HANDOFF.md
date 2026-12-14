# HANDOFF

## 核心元資料 (Metadata)
- **Repository**：`lianghao02/Local-Keep-Notes`
- **Branch**：`main`
- **Commit SHA**：`b007860`（基於 `v1.3.0` 發布提交 `44f3ccd` 補齊 `tg-settings.local.json` 本機同步）
- **Skill Version**：v1.0.0
- **Task Type**：RELEASE / HANDOFF
- **Local Path Hint**：`23_Local-Keep-Notes`

---

## 目前狀態
可交付

## 本輪目標
修正長文編輯區底部打字跳動問題、釐清公務 Chrome 整站資料遭清除成因並實作「本機資料夾自動同步（預設文件＋自選路徑）＋瀏覽器持久儲存保護」，完成全專案健檢與 `v1.3.0` 正式收斂升版。

## 基準與已確認事實 (Baseline & Confirmed Facts)
- 上一交接基線為 `v1.2.0`（`5a6277c`），其後累計六筆實質提交：`9498ee2`（五列等高卡片牆與側邊縮圖）、`abea6ac`（Telegram 申請教學頁籤與自動抓取 Chat ID）、`b21436b`（長文編輯區捲動穩定修正）、`53677bb`（本機資料夾自動同步與持久儲存保護）、`44f3ccd`（`v1.3.0` 正式升版與文件對齊）、`b007860`（本機資料夾選配同步獨立檔 `tg-settings.local.json` 並支援自動載回）。
- 使用者回報線上版（`https://lianghao02.github.io/Local-Keep-Notes/`）資料歸零時，DevTools 檢視確認 `IndexedDB (meta = 0)` 與 `Local Storage` 整站皆空，排除程式碼刪庫；屬瀏覽器層級整站清除／政策或非持久儲存回收所致，故改以本機硬碟資料夾落盤作為根本解。
- 全專案維持 100% 純靜態離線架構、`file://` 相容（無 ES Modules）、零外部 CDN／Web Fonts、零行內 `on*=` 與零 `innerHTML`；IndexedDB Schema 維持 `DB_NAME = 'LocalKeepNotesDB'`、`DB_VERSION = 1` 完全向後相容。

## 已完成 (Completed)
1. **長文編輯區底部打字跳動與捲軸重現裁切修復（`b21436b`）**：
   - 改寫 `autoResizeEditorBody()`：純輸入與中文 IME 組字僅增長不縮回 `height: auto`；收縮重測保存還原 `.modal-body.scrollTop` 與 `window.scrollY`，並補上外層捲軸重現二次 `scrollHeight` 校正。
   - 新增 `measureTextareaCaretOffset()` 與 `ensureEditorCaretVisible()`，加上 `.editor-dialog .modal-body { overflow-anchor: none; }` 與統一 `.editor-body-input` 單一捲動。
2. **本機資料夾自動同步與持久儲存保護（`53677bb`）**：
   - 新增 `js/folder-sync.js`：提供預設「文件」（`startIn: 'documents'`）與自選路徑（`startIn: 'desktop'`）雙按鈕選擇器、安全雙向合併、防空覆寫保護、增量寫圖、安全孤兒圖清理（只刪 `img_*`），以及啟動時自動申請 `navigator.storage.persist()`。
   - 串接頂部「📂 本機資料夾」狀態鈕、空狀態「📂 從本機資料夾載回／綁定」入口、重開分頁一鍵「🔄 立即恢復同步」橫幅與設定彈窗，並透過 Single-flight 防抖佇列於所有資料異動與 `pagehide` 自動落盤。
   - 更新 `sw.js` `ASSETS` 清單納入 `./js/folder-sync.js`（共 18 項資產）並補寫 2 組核心單元測試。
3. **專案健檢與 `v1.3.0` 正式收斂升版（`44f3ccd`）**：
   - 對齊四處版本號（`js/config.js`、`sw.js` 快取名 `local-keep-notes-v1.3.0`、`README.md`、`CHANGELOG.md`）並建立附註標籤 `v1.3.0`。
4. **本機資料夾選配同步獨立檔 `tg-settings.local.json`（`b007860`）**：
   - 於「本機資料夾自動同步」彈窗加入預設關閉的選配勾選框，將 Telegram 連線憑證獨立寫入本機資料夾 `tg-settings.local.json`（ZIP 備份維持 100% 不含 Token）。
   - 瀏覽器被清空後重新連結該資料夾時，若偵測到 `tg-settings.local.json` 會自動載回 Telegram 設定並開啟同步；於 TG 設定清除憑證時一併刪除硬碟檔。

## 異動檔案 (Changed Files)
- 本輪程式與測試：`js/folder-sync.js`（新增）、`js/app.js`、`css/app.css`、`index.html`、`sw.js`、`tests/domain.test.mjs`
- 本輪升版與文件：`js/config.js`、`sw.js`、`README.md`、`CHANGELOG.md`、`HANDOFF.md`

## 刻意未修改 (Do Not Do / Deliberately Omitted)
- 不串接 LINE（LINE Notify 已終止、Messaging API 不支援純前端 CORS 且公務網路封鎖）與不直連外部個人雲端硬碟（避免公務涉敏資料外流與內網連線受阻）。
- 不重構拆分 `js/app.js`，維持最小必要異動與穩定性。
- 不更動 IndexedDB `DB_NAME`、`DB_VERSION` 與 ZIP 備份格式，確保舊版資料與備份 100% 相容。

## 尚未完成 (Remaining Work)
- **P1 (阻斷/必須)**：無。
- **P2 (重要/當次)**：推送後待 GitHub Pages 建置完成，於使用者實際公務 Chrome 環境連網 `Ctrl + Shift + R` 更新至 `v1.3.0`，實際點選「📂 本機資料夾」建立專屬子資料夾驗證真實寫檔與原生微軟注音底部輸入手感。
- **P3 (改善建議/暫緩)**：選配「加密 ZIP／加密備份」（僅於隨身碟攜出有加密需求時再評估）、Telegram 傳送預覽、儲存用量面板、圖片複製、封存與版本記錄。

## 驗證結果 (Validation)
### 已執行測試與結果
- `node --check` 逐檔檢查 `js/*.js`（9 檔）與 `sw.js`：全部 PASS。
- `node --test tests/domain.test.mjs`：**20/20 PASS**（含預設／自選路徑參數、環境降級偵測、硬碟寫入、瀏覽器清空後一鍵還原、雙向安全合併、非本工具圖檔保護，以及 `tg-settings.local.json` 寫入／自動載回／清除驗證）。
- 資產與邊界健檢：`sw.js` 18 項 `ASSETS` 與 `index.html` 10 個 `<script>` 全數存在對應、無 `type="module"`、零外部 CDN、零行內 `on*=`／`innerHTML`／`eval`、零硬編碼磁碟路徑或憑證。
- 本機瀏覽器實測（`http://127.0.0.1:18423/`，0 `console error`／`pageerror`）：
  - 長文編輯（45 行繁中）：桌機 1366×768 底部打字／替換組字／5 次 Enter 跟隨／Backspace 收縮／中段編輯全數 PASS；手機 390×844 修正捲軸重現高度驟縮後，Enter 與 Backspace 全數 PASS（維持 `4523 px`、`scrollTop = 4075.45 px`）。
  - 本機資料夾同步介面：桌機 1366×768 與手機 390×844 頂部入口、空狀態還原鈕、設定彈窗（含持久儲存狀態與預設／自選雙路徑卡片）、`Esc` 與關閉互動全數 PASS，無水平溢出。

### 尚未驗證項目
- 瀏覽器隔離環境無法操作 Windows 原生資料夾選擇視窗與作業系統微軟注音 IME 候選窗；待線上部署後於實體公務 Chrome 實測一次完整「選資料夾 → 自動寫檔 → 關頁重開一鍵恢復同步」。
- 尚未於實體手機、其他瀏覽器及真實 Telegram 帳號驗證。

### 已知風險 (Known Risks)
- `File System Access API` 僅支援桌面 Chromium（Chrome／Edge）之 HTTPS／localhost 環境，每次重新開啟分頁須點擊一次「🔄 立即恢復同步」以符合瀏覽器安全授權模型；手機與 `file://` 自動退回 IndexedDB + ZIP 備份。
- Chrome 禁止直接選取整個「文件」或「桌面」根目錄，使用者須在內新建／選取專屬子資料夾（UI 已明確提示與錯誤引導）。

## Git 狀態
- Commit：`b007860`（`v1.3.0` 附註標籤指向 `44f3ccd`，加上本交接更新提交）
- Push：是（`origin/main` 與 tag `v1.3.0`）
- Working Tree：Clean
- Branch：`main`

## 下一步建議動作 (Next Recommended Action)
使用者已完成 Chrome 獨立視窗安裝與本機資料夾連結實測。待 `b007860` 部署後按 `Ctrl + Shift + R` 重新整理，於「📂 本機資料夾」彈窗勾選 `tg-settings.local.json` 同步確認寫入與重連載回即可；若後續有「對照 Word／Excel 浮動小窗（Document PiP）」需求再另開功能分支／迭代實作。

## 發布狀態 (Release Status)
可發布
