# 23_Local-Keep-Notes 專案專屬規則

本專案為 100% 本機離線之圖文便箋紀錄工具（中文名：**本機便箋手帳**），採純 HTML / CSS / Vanilla JS，同時支援本機雙擊 `index.html`（`file://`）直開與 GitHub Pages 離線 PWA。

## 專屬邊界
- **完全離線與本機優先**：嚴禁引入外部 CDN、Web Fonts 或追蹤碼；所有圖片與文字預設存放於使用者本機 IndexedDB，並可透過 `js/folder-sync.js` 選用本機資料夾雙向同步（重開機遺失授權時須明確指示狀態並安全退回瀏覽器儲存），匯出／還原使用本機 `vendor/jszip.min.js`。唯一允許之遠端連線僅限使用者主動點擊「轉傳 Telegram」時呼叫官方 `https://api.telegram.org`（Bot Token 與 Chat ID 僅存本機或已列 `.gitignore` 之 `tg-settings.local.json`，絕不提交版控或寫入備份檔）。
- **`file://` 相容性**：維持傳統 `<script>` 固定載入順序（不改用會觸發 `file://` CORS 阻斷的 ES Modules）；`sw.js` 僅在 `https:` 或 `localhost`/`127.0.0.1` 註冊，於 `file://` 安全略過。
- **PWA 快取隔離**：`sw.js` 必須維持專案專屬 `CACHE_PREFIX = 'local-keep-notes-'`，`activate` 僅清理同前綴舊版快取，禁止刪除同來源其他專案快取。
- **CSP 與安全渲染**：零行內 `on*` 事件處理屬性；所有使用者文字統一透過 `textContent` 或安全 DOM 節點建立，禁止將未跳脫文字拼入 `innerHTML`。
- **圖片記憶體管理**：原圖與縮圖以 `Blob` 存放於 IndexedDB，畫面渲染使用 `Object URL` 並於卡片重繪、圖片刪除或關閉燈箱時釋放（`revokeObjectURL`），避免長期使用造成 OOM。
- **設計系統對齊**：延續 `design-system/mobile-series`（暖紙手帳觸感系），主色採 `[data-series-app="notes"]` 文具暖琥珀 `#B45309`，並由 `design-system/mobile-series/scripts/validate-tokens.mjs` 自動驗證 `css/tokens.css` 與 `manifest.webmanifest` 一致性；不放置未實作佔位卡片或 Hover 隱藏必要操作鈕。
- **測試基準**：任何修改核心資料層、ZIP 備份合併或 `sw.js` 後，必跑 `node --test tests/domain.test.mjs`；變更色票或 Manifest 時同步跑 `node ..\design-system\mobile-series\scripts\validate-tokens.mjs`。
