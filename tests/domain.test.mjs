import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const CONFIG = require(path.join(ROOT, 'js', 'config.js'));
const DOMAIN = require(path.join(ROOT, 'js', 'domain.js'));
const FOLDER_SYNC = require(path.join(ROOT, 'js', 'folder-sync.js'));
const TELEGRAM = require(path.join(ROOT, 'js', 'telegram.js'));

test('標籤正規化與解析：支援全形／半形逗號、頓號、去重與去除 #', () => {
  const tags = DOMAIN.parseTagsInput('#工作, 專案，#工作、會議紀錄  , 專案');
  assert.deepEqual(tags, ['工作', '專案', '會議紀錄']);
});

test('建立便箋與空白判定：無標題無內文無圖應判為空', () => {
  const emptyNote = DOMAIN.createNoteRecord({ title: '   ', body: '\n  ', color: 'invalid' }, 1000);
  assert.equal(DOMAIN.isNoteEmpty(emptyNote), true);
  assert.equal(emptyNote.color, 'paper');

  const imgOnlyNote = DOMAIN.createNoteRecord({
    images: [{ id: 'img_1', name: 'snap.png', mime: 'image/png', size: 1200, width: 100, height: 100 }]
  }, 2000);
  assert.equal(DOMAIN.isNoteEmpty(imgOnlyNote), false);
});

test('即時搜尋、標籤、色票、有圖篩選與釘選優先排序', () => {
  const notes = [
    DOMAIN.createNoteRecord({ id: 'n1', title: '採買清單', body: '牛奶 麵包', color: 'butter', pinned: false, tags: ['生活'], updatedAt: 300 }),
    DOMAIN.createNoteRecord({ id: 'n2', title: '會議白板', body: '專案時程重點', color: 'mist', pinned: true, tags: ['工作', '會議'], images: [{ id: 'i1', name: 'a.png', mime: 'image/png', size: 10 }], updatedAt: 100 }),
    DOMAIN.createNoteRecord({ id: 'n3', title: '專案草稿', body: '報價與時程確認', color: 'mist', pinned: false, tags: ['工作'], updatedAt: 500 })
  ];

  // 預設排序：釘選優先，再依 updatedAt 由新到舊
  const defaultOrder = DOMAIN.filterAndSortNotes(notes, {});
  assert.deepEqual(defaultOrder.map((n) => n.id), ['n2', 'n3', 'n1']);

  // 多關鍵字 AND 搜尋（跨標題、內文、標籤）
  const searched = DOMAIN.filterAndSortNotes(notes, { query: '工作 時程' });
  assert.deepEqual(searched.map((n) => n.id), ['n2', 'n3']);

  // 篩選有圖片
  const withImgs = DOMAIN.filterAndSortNotes(notes, { onlyWithImages: true });
  assert.deepEqual(withImgs.map((n) => n.id), ['n2']);

  // 篩選紙色＋標籤
  const colorTag = DOMAIN.filterAndSortNotes(notes, { color: 'mist', tag: '會議' });
  assert.deepEqual(colorTag.map((n) => n.id), ['n2']);

  // 標籤統計順序
  const stats = DOMAIN.collectTagStats(notes);
  assert.deepEqual(stats, [
    { name: '工作', count: 2 },
    { name: '生活', count: 1 },
    { name: '會議', count: 1 }
  ]);
});

test('同區便箋拖曳排序與跨區隔離：僅允許同組互移且順序穩定持久', () => {
  const notes = [
    DOMAIN.createNoteRecord({ id: 'p1', title: '釘選一', pinned: true, sortOrder: 0, updatedAt: 100 }),
    DOMAIN.createNoteRecord({ id: 'a', title: '一般 A', pinned: false, sortOrder: 0, updatedAt: 300 }),
    DOMAIN.createNoteRecord({ id: 'b', title: '一般 B', pinned: false, sortOrder: 1000, updatedAt: 200 }),
    DOMAIN.createNoteRecord({ id: 'c', title: '一般 C', pinned: false, sortOrder: 2000, updatedAt: 100 })
  ];

  // 跨區（一般拖到已釘選）應直接拒絕回傳 null
  assert.equal(DOMAIN.reorderNotesInGroup(notes, 'c', 'p1', false), null);

  // 同區把一般 C 移到一般 A 前面
  const changed = DOMAIN.reorderNotesInGroup(notes, 'c', 'a', false);
  assert.ok(Array.isArray(changed) && changed.length === 3);

  const updatedMap = new Map(notes.map((n) => [n.id, n]));
  for (const ch of changed) updatedMap.set(ch.id, ch);

  const afterSort = DOMAIN.filterAndSortNotes(Array.from(updatedMap.values()), {});
  assert.deepEqual(afterSort.map((n) => n.id), ['p1', 'c', 'a', 'b']);

  // 新增未釘選便箋應取得最前排 sortOrder
  assert.equal(DOMAIN.getNextTopSortOrder(Array.from(updatedMap.values()), false), -1000);
});

test('備份結構驗證與防覆蓋智慧合併規則', () => {
  const bad = DOMAIN.validateBackupPayload({ schemaVersion: 99, notes: [] });
  assert.equal(bad.ok, false);

  const existing = [
    DOMAIN.createNoteRecord({ id: 'keep_local', title: '本機新版', updatedAt: 500 }),
    DOMAIN.createNoteRecord({ id: 'should_update', title: '舊標題', updatedAt: 200 }),
    DOMAIN.createNoteRecord({ id: 'same_time', title: '同步', updatedAt: 300 })
  ];

  const incoming = [
    DOMAIN.createNoteRecord({ id: 'keep_local', title: '備份舊版', updatedAt: 100 }),
    DOMAIN.createNoteRecord({ id: 'should_update', title: '備份新版', updatedAt: 800, images: [{ id: 'img_new', name: 'x.png', mime: 'image/png', size: 100 }] }),
    DOMAIN.createNoteRecord({ id: 'same_time', title: '不同字但同時間', updatedAt: 300 }),
    DOMAIN.createNoteRecord({ id: 'brand_new', title: '全新便箋', updatedAt: 400 })
  ];

  const plan = DOMAIN.planBackupMerge(existing, incoming);
  assert.deepEqual(plan.summary, {
    incomingTotal: 4,
    addCount: 1,
    updateCount: 1,
    skipCount: 2,
    imageCount: 1
  });
  assert.deepEqual(plan.referencedImageIds, ['img_new']);

  const mergedById = new Map(plan.mergedNotes.map((n) => [n.id, n]));
  assert.equal(mergedById.get('keep_local').title, '本機新版');
  assert.equal(mergedById.get('should_update').title, '備份新版');
  assert.equal(mergedById.get('same_time').title, '同步');
  assert.equal(mergedById.get('brand_new').title, '全新便箋');
});

test('本機 JSZip 備份匯出與匯入預覽合併往返驗證', async () => {
  globalThis.JSZip = require(path.join(ROOT, 'vendor', 'jszip.min.js'));
  globalThis.KeepNotesConfig = CONFIG;
  globalThis.KeepNotesDomain = DOMAIN;
  const BACKUP = require(path.join(ROOT, 'js', 'backup.js'));

  const samplePng = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
  const sourceNotes = [
    DOMAIN.createNoteRecord({
      id: 'note_zip_1',
      title: '含圖測試便箋',
      body: '測試 ZIP 往返',
      tags: ['測試'],
      images: [{ id: 'img_zip_1', name: 'shot.png', mime: 'image/png', size: samplePng.size }],
      updatedAt: 1000
    })
  ];
  const sourceImages = new Map([
    ['img_zip_1', { id: 'img_zip_1', mime: 'image/png', name: 'shot.png', blob: samplePng, thumbBlob: samplePng }]
  ]);

  const fakeSourceDb = {
    async getAllNotes() { return sourceNotes; },
    async getImage(id) { return sourceImages.get(id) || null; }
  };

  const exported = await BACKUP.exportBackupZip(fakeSourceDb);
  assert.equal(exported.noteCount, 1);
  assert.equal(exported.imageCount, 1);
  assert.ok(exported.blob.size > 50);

  // 模擬匯入至全新空白資料庫
  const zipBuf = Buffer.from(await exported.blob.arrayBuffer());
  const inspection = await BACKUP.inspectBackupZip(zipBuf, []);
  assert.equal(inspection.plan.summary.addCount, 1);
  assert.equal(inspection.foundImageCount, 1);
  assert.equal(inspection.missingImageCount, 0);

  const restoredNotes = [];
  const restoredImages = new Map();
  const fakeTargetDb = {
    async putImage(rec) { restoredImages.set(rec.id, rec); },
    async saveNotesBatch(list) { restoredNotes.push(...list); }
  };
  const fakeImageHelper = {
    async processImageBlob(blob, name, id) {
      return {
        meta: { id, name, mime: blob.type, size: blob.size },
        dbRecord: { id, name, mime: blob.type, blob, thumbBlob: blob }
      };
    }
  };

  const applied = await BACKUP.applyBackupPlan(inspection, fakeTargetDb, fakeImageHelper);
  assert.equal(applied.addedCount, 1);
  assert.equal(applied.importedImages, 1);
  assert.equal(restoredNotes.length, 1);
  assert.equal(restoredNotes[0].title, '含圖測試便箋');
  assert.ok(restoredImages.has('img_zip_1'));
});

test('待辦清單轉換、網址安全切片與垃圾桶軟刪除隔離', () => {
  // 文字 <-> 清單轉換
  const items = DOMAIN.textToChecklist('- 買牛奶\n[x] 寄信\n一般事項');
  assert.equal(items.length, 3);
  assert.equal(items[0].text, '買牛奶');
  assert.equal(items[0].done, false);
  assert.equal(items[1].text, '寄信');
  assert.equal(items[1].done, true);
  assert.equal(DOMAIN.checklistToText(items), '[ ] 買牛奶\n[x] 寄信\n[ ] 一般事項');

  // 網址安全切片（自動剝除句尾標點、忽略 javascript:）
  const tokens = DOMAIN.tokenizeTextWithUrls('參考 https://example.com/path?a=1，以及 (https://test.org/abc)。別點 javascript:alert(1)');
  const urls = tokens.filter((t) => t.type === 'url').map((t) => t.href);
  assert.deepEqual(urls, ['https://example.com/path?a=1', 'https://test.org/abc']);

  // 垃圾桶隔離與清單搜尋
  const notes = [
    DOMAIN.createNoteRecord({ id: 'active_chk', title: '待辦', mode: 'checklist', checklist: items, tags: ['工作'], updatedAt: 500 }),
    DOMAIN.createNoteRecord({ id: 'trashed_1', title: '已刪除舊便箋', body: '測試垃圾桶', tags: ['舊標籤'], deletedAt: 900, updatedAt: 600 })
  ];
  assert.deepEqual(DOMAIN.filterAndSortNotes(notes, { query: '牛奶' }).map((n) => n.id), ['active_chk']);
  assert.deepEqual(DOMAIN.filterAndSortNotes(notes, {}).map((n) => n.id), ['active_chk']);
  assert.deepEqual(DOMAIN.filterAndSortNotes(notes, { onlyTrashed: true }).map((n) => n.id), ['trashed_1']);
  assert.deepEqual(DOMAIN.collectTagStats(notes).map((s) => s.name), ['工作']);
});

test('Telegram 單張圖文轉傳：格式化與純文字／單圖／多圖 API 路由', async () => {
  const chkNote = DOMAIN.createNoteRecord({
    id: 'tg_1',
    title: '出差清單',
    mode: 'checklist',
    checklist: [
      { id: 'c1', text: '護照', done: true },
      { id: 'c2', text: '充電器', done: false }
    ],
    tags: ['旅行']
  });
  assert.equal(
    TELEGRAM.formatNoteForTelegram(chkNote),
    '【出差清單】\n\n☑ 護照\n☐ 充電器\n\n#旅行'
  );

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, hasBody: Boolean(init.body) });
    return {
      ok: true,
      status: 200,
      async json() { return { ok: true, result: { message_id: 1 } }; }
    };
  };
  const fakeSettings = { botToken: '123:ABC', chatId: '999' };
  const fakeBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const resolveBlob = async () => ({ blob: fakeBlob, thumbBlob: fakeBlob });

  // 1) 純文字 -> sendMessage
  calls.length = 0;
  await TELEGRAM.sendNoteToTelegram(chkNote, resolveBlob, fakeSettings, mockFetch);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/sendMessage$/);

  // 2) 單圖＋文字 -> sendPhoto
  calls.length = 0;
  const oneImgNote = Object.assign({}, chkNote, {
    images: [{ id: 'im1', name: 'a.png', mime: 'image/png', size: 3 }]
  });
  await TELEGRAM.sendNoteToTelegram(oneImgNote, resolveBlob, fakeSettings, mockFetch);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/sendPhoto$/);

  // 3) 兩張圖＋文字 -> sendMediaGroup
  calls.length = 0;
  const twoImgNote = Object.assign({}, chkNote, {
    images: [
      { id: 'im1', name: 'a.png', mime: 'image/png', size: 3 },
      { id: 'im2', name: 'b.png', mime: 'image/png', size: 3 }
    ]
  });
  await TELEGRAM.sendNoteToTelegram(twoImgNote, resolveBlob, fakeSettings, mockFetch);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/sendMediaGroup$/);
});

test('工程契約：零外部 CDN、零行內事件與 style、SW 快取隔離與資產完整', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(/<(script|link)[^>]+https?:\/\//i.test(html), false, 'index.html 不得載入外部 CDN 腳本或樣式');
  const htmlUrls = html.match(/https?:\/\/[^\s"'<>;]+/gi) || [];
  for (const u of htmlUrls) {
    assert.equal(u, 'https://api.telegram.org', 'index.html 僅允許於 CSP 白名單放行 Telegram 官方 API');
  }
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'index.html 不得包含行內 on* 事件處理屬性');
  assert.equal(/\sstyle\s*=/i.test(html), false, 'index.html 不得包含行內 style 屬性');

  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.match(sw, /const CACHE_PREFIX = 'local-keep-notes-';/);
  assert.match(sw, /key\.startsWith\(CACHE_PREFIX\) && key !== CACHE_NAME/);

  // 驗證 sw.js 內宣告的 ASSETS 全部真實存在
  const assetMatches = Array.from(sw.matchAll(/'(\.\/[^']+)'/g)).map((m) => m[1]);
  assert.ok(assetMatches.length >= 10, 'sw.js 預快取資產清單不應為空');
  for (const rel of assetMatches) {
    if (rel === './') continue;
    const full = path.join(ROOT, rel.replace(/^\.\//, ''));
    assert.equal(fs.existsSync(full), true, 'sw.js 宣告的快取檔案不存在：' + rel);
  }
});

test('F06：待辦清單與純文字兩次來回切換保留勾選、順序與特殊前綴', () => {
  const initial = [
    { id: 'c1', text: '一般項目', done: true },
    { id: 'c2', text: '- 原文帶短橫線', done: false },
    { id: 'c3', text: '[x] 原文帶方括號', done: false },
    { id: 'c4', text: '* 已完成帶星號', done: true }
  ];

  const text1 = DOMAIN.checklistToText(initial);
  assert.equal(
    text1,
    '[x] 一般項目\n[ ] - 原文帶短橫線\n[ ] [x] 原文帶方括號\n[x] * 已完成帶星號'
  );

  const round1 = DOMAIN.textToChecklist(text1);
  const text2 = DOMAIN.checklistToText(round1);
  const round2 = DOMAIN.textToChecklist(text2);

  assert.deepEqual(
    round2.map((item) => ({ text: item.text, done: item.done })),
    initial.map((item) => ({ text: item.text, done: item.done }))
  );
});

test('F01／F04 資料層：條件寫入樂觀鎖防覆蓋與匯出期間變更保護', async () => {
  globalThis.KeepNotesConfig = CONFIG;
  const NotesDB = require(path.join(ROOT, 'js', 'db.js'));
  const db = new NotesDB();
  db._enableMemoryFallback('unit-test');

  const n1 = DOMAIN.createNoteRecord({ id: 'n_lock', title: 'v1', body: 'before', updatedAt: 1000 }, 1000);
  await db.saveNote(n1);
  assert.equal((await db.getNote('n_lock')).body, 'before');

  // A 分頁更新為 v2
  const n2 = Object.assign({}, n1, { body: 'afterA', updatedAt: 2000 });
  const okA = await db.saveNoteConditional(n2, { expectedUpdatedAt: 1000, requireExisting: true });
  assert.equal(okA.ok, true);

  // B 分頁仍持 expectedUpdatedAt=1000 寫入，應觸發 stale 衝突且不得覆蓋
  const nB = Object.assign({}, n1, { body: 'staleB', updatedAt: 2500 });
  const conflictStale = await db.saveNoteConditional(nB, { expectedUpdatedAt: 1000, requireExisting: true });
  assert.equal(conflictStale.ok, false);
  assert.equal(conflictStale.conflict, 'stale');
  assert.equal((await db.getNote('n_lock')).body, 'afterA');

  // 移至垃圾桶後，條件寫入應回報 trashed 衝突，不靜默復活
  await db.saveNote(Object.assign({}, n2, { deletedAt: 3000 }));
  const conflictTrashed = await db.saveNoteConditional(
    Object.assign({}, n2, { body: 'resurrect', updatedAt: 3500, deletedAt: null }),
    { expectedUpdatedAt: 2000, requireExisting: true }
  );
  assert.equal(conflictTrashed.ok, false);
  assert.equal(conflictTrashed.conflict, 'trashed');

  // 永久刪除後，requireExisting 應回報 deleted 衝突
  await db.deleteNote('n_lock');
  const conflictDeleted = await db.saveNoteConditional(
    Object.assign({}, n2, { updatedAt: 4000 }),
    { expectedUpdatedAt: 2000, requireExisting: true }
  );
  assert.equal(conflictDeleted.ok, false);
  assert.equal(conflictDeleted.conflict, 'deleted');

  // 匯出期間若有新變更，markBackedUpIfUnchanged 不得清除待備份狀態
  const metaSnap = await db.getBackupMeta();
  await db.saveNote(DOMAIN.createNoteRecord({ id: 'n_during', title: '匯出期間新增' }, 5000));
  const markDuring = await db.markBackedUpIfUnchanged(5001, metaSnap.dirtyChanges, metaSnap.lastChangedAt);
  assert.equal(markDuring.clearedDirty, false);
  assert.ok((await db.getBackupMeta()).dirtyChanges > 0);

  // 無新變更時可正常標記為已備份
  const metaSnap2 = await db.getBackupMeta();
  const markClean = await db.markBackedUpIfUnchanged(5002, metaSnap2.dirtyChanges, metaSnap2.lastChangedAt);
  assert.equal(markClean.clearedDirty, true);
  assert.equal((await db.getBackupMeta()).dirtyChanges, 0);
});

test('F03：統一匯出與匯入 ZIP 檔數（999／1000 圖）及 UTF-8 容量邊界', async () => {
  globalThis.JSZip = require(path.join(ROOT, 'vendor', 'jszip.min.js'));
  globalThis.KeepNotesConfig = CONFIG;
  globalThis.KeepNotesDomain = DOMAIN;
  const BACKUP = require(path.join(ROOT, 'js', 'backup.js'));

  const tinyPng = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });

  function makeImageDataset(imageCount) {
    const notes = [];
    const images = new Map();
    const perNote = 24;
    let idx = 0;
    while (idx < imageCount) {
      const metas = [];
      for (let k = 0; k < perNote && idx < imageCount; k += 1, idx += 1) {
        const imgId = 'img_lim_' + idx;
        metas.push({ id: imgId, name: 'p' + idx + '.png', mime: 'image/png', size: tinyPng.size });
        images.set(imgId, { id: imgId, mime: 'image/png', name: 'p' + idx + '.png', blob: tinyPng, thumbBlob: tinyPng });
      }
      notes.push(DOMAIN.createNoteRecord({
        id: 'note_lim_' + notes.length,
        title: '圖集 ' + notes.length,
        images: metas,
        updatedAt: 1000 + notes.length
      }, 1000 + notes.length));
    }
    return {
      async getAllNotes() { return notes; },
      async getImage(id) { return images.get(id) || null; }
    };
  }

  // 999 張圖 + 1 notes.json = 1,000 檔：匯出與匯入預覽皆應通過
  const exp999 = await BACKUP.exportBackupZip(makeImageDataset(999));
  assert.equal(exp999.imageCount, 999);
  assert.equal(exp999.totalFileCount, 1000);
  const buf999 = Buffer.from(await exp999.blob.arrayBuffer());
  const insp999 = await BACKUP.inspectBackupZip(buf999, []);
  assert.equal(insp999.foundImageCount, 999);

  // 1,000 張圖 + 1 notes.json = 1,001 檔：匯出前直接拒絕，不產出同版拒收包
  await assert.rejects(
    () => BACKUP.exportBackupZip(makeImageDataset(1000)),
    /超過單一備份安全上限/
  );

  // 含中文字之 UTF-8 容量邊界：恰好等於上限通過，上限 - 1（實際超 1 byte）匯出與匯入皆拒絕
  const cnDb = {
    async getAllNotes() {
      return [
        DOMAIN.createNoteRecord({
          id: 'note_cn',
          title: '繁體中文位元組測試',
          body: '驗證 UTF-8 多位元組精確計算，避免誤用字串長度',
          images: [{ id: 'img_cn_1', name: '中文圖.png', mime: 'image/png', size: tinyPng.size }],
          updatedAt: 2000
        }, 2000)
      ];
    },
    async getImage(id) {
      return id === 'img_cn_1'
        ? { id: 'img_cn_1', mime: 'image/png', name: '中文圖.png', blob: tinyPng, thumbBlob: tinyPng }
        : null;
    }
  };

  const baseline = await BACKUP.exportBackupZip(cnDb);
  const exactBytes = baseline.totalUncompressedBytes;

  // 剛好等於上限：匯出與匯入都應通過
  const exactExp = await BACKUP.exportBackupZip(cnDb, { limits: { maxUncompressedBytes: exactBytes } });
  const exactBuf = Buffer.from(await exactExp.blob.arrayBuffer());
  const exactInsp = await BACKUP.inspectBackupZip(exactBuf, [], { limits: { maxUncompressedBytes: exactBytes } });
  assert.equal(exactInsp.plan.summary.addCount, 1);

  // 超出 1 byte：匯出與匯入都應拒絕
  await assert.rejects(
    () => BACKUP.exportBackupZip(cnDb, { limits: { maxUncompressedBytes: exactBytes - 1 } }),
    /超過單一備份安全上限/
  );
  await assert.rejects(
    () => BACKUP.inspectBackupZip(exactBuf, [], { limits: { maxUncompressedBytes: exactBytes - 1 } }),
    /超過安全上限/
  );
});

test('F07：完整備份可補回本機遺失圖片，同時保留本機較新文字且不復活已刪圖片', async () => {
  globalThis.JSZip = require(path.join(ROOT, 'vendor', 'jszip.min.js'));
  globalThis.KeepNotesConfig = CONFIG;
  globalThis.KeepNotesDomain = DOMAIN;
  const BACKUP = require(path.join(ROOT, 'js', 'backup.js'));

  const pngA = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])], { type: 'image/png' });
  const pngB = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 2])], { type: 'image/png' });

  const fullNote = DOMAIN.createNoteRecord({
    id: 'note_rep',
    title: '原本標題',
    body: '原本內容',
    images: [
      { id: 'img_a', name: 'a.png', mime: 'image/png', size: pngA.size },
      { id: 'img_b', name: 'b.png', mime: 'image/png', size: pngB.size }
    ],
    updatedAt: 1000
  }, 1000);

  // 1) 產生完整備份包（含 img_a 與 img_b）
  const fullSourceDb = {
    async getAllNotes() { return [fullNote]; },
    async getImage(id) {
      if (id === 'img_a') return { id: 'img_a', mime: 'image/png', name: 'a.png', blob: pngA, thumbBlob: pngA };
      if (id === 'img_b') return { id: 'img_b', mime: 'image/png', name: 'b.png', blob: pngB, thumbBlob: pngB };
      return null;
    }
  };
  const fullZip = await BACKUP.exportBackupZip(fullSourceDb);
  const fullZipBuf = Buffer.from(await fullZip.blob.arrayBuffer());

  // 2) 模擬本機已存在同 ID、同時間便箋，但缺 img_a 原檔（img_b 完整）
  const localNotes = new Map([[fullNote.id, fullNote]]);
  const localImages = new Map([
    ['img_b', { id: 'img_b', mime: 'image/png', name: 'b.png', blob: pngB, thumbBlob: pngB }]
  ]);
  const targetDb = {
    async getImage(id) { return localImages.get(id) || null; },
    async putImage(rec) { localImages.set(rec.id, rec); },
    async saveNotesBatch(list) {
      for (const n of list) localNotes.set(n.id, n);
    }
  };
  const fakeImgHelper = {
    async processImageBlob(blob, name, id) {
      return {
        meta: { id, name, mime: blob.type, size: blob.size },
        dbRecord: { id, name, mime: blob.type, blob, thumbBlob: blob }
      };
    }
  };

  const insp1 = await BACKUP.inspectBackupZip(fullZipBuf, Array.from(localNotes.values()), { db: targetDb });
  assert.equal(insp1.plan.summary.addCount, 0);
  assert.equal(insp1.plan.summary.updateCount, 0);
  assert.equal(insp1.plan.summary.skipCount, 1);
  assert.equal(insp1.repairImageCount, 1);
  assert.deepEqual(insp1.repairImageIds, ['img_a']);

  const res1 = await BACKUP.applyBackupPlan(insp1, targetDb, fakeImgHelper);
  assert.equal(res1.repairedImages, 1);
  assert.equal(res1.addedCount, 0);
  assert.equal(res1.updatedCount, 0);
  assert.ok(localImages.has('img_a'));
  assert.equal(localNotes.get('note_rep').updatedAt, 1000);

  // 3) 再匯入同一完整包：可補圖數為 0，不重複寫入
  const inspRepeat = await BACKUP.inspectBackupZip(fullZipBuf, Array.from(localNotes.values()), { db: targetDb });
  assert.equal(inspRepeat.repairImageCount, 0);

  // 4) 本機文字較新且使用者已刪除 img_b、僅保留 img_a（但 img_a 缺原檔）：只補 img_a、不復活 img_b、不蓋本機新版文字
  const newerLocalNote = DOMAIN.createNoteRecord({
    id: 'note_rep',
    title: '本機新版標題',
    body: '本機新版內容',
    images: [{ id: 'img_a', name: 'a.png', mime: 'image/png', size: pngA.size }],
    updatedAt: 5000
  }, 5000);
  localNotes.set(newerLocalNote.id, newerLocalNote);
  localImages.clear();

  const inspNewer = await BACKUP.inspectBackupZip(fullZipBuf, Array.from(localNotes.values()), { db: targetDb });
  assert.equal(inspNewer.plan.summary.skipCount, 1);
  assert.deepEqual(inspNewer.repairImageIds, ['img_a']);

  const resNewer = await BACKUP.applyBackupPlan(inspNewer, targetDb, fakeImgHelper);
  assert.equal(resNewer.repairedImages, 1);
  assert.equal(localImages.has('img_a'), true);
  assert.equal(localImages.has('img_b'), false);
  assert.equal(localNotes.get('note_rep').title, '本機新版標題');
  assert.equal(localNotes.get('note_rep').updatedAt, 5000);
});

test('最近修改依釘選分區排列，未完成篩選不影響原有手動順序', () => {
  const notes = [
    { id: 'a', mode: 'checklist', checklist: [{ text: '已完成', done: true }], sortOrder: 0, updatedAt: 10 },
    { id: 'b', mode: 'checklist', checklist: [{ text: '買茶', done: false }], sortOrder: 1, updatedAt: 20 },
    { id: 'c', pinned: true, body: '提醒', updatedAt: 1 },
    { id: 'd', deletedAt: 12, mode: 'checklist', checklist: [{ text: '歸檔', done: false }] }
  ];
  const ids = options => DOMAIN.filterAndSortNotes(notes, options).map(note => note.id);
  assert.deepEqual(ids({ order: 'recent' }), ['c', 'b', 'a']);
  assert.deepEqual(ids({ onlyPending: true }), ['b']);
  assert.deepEqual(ids({ onlyPending: true, query: '咖啡' }), []);
  assert.deepEqual(ids({}), ['c', 'a', 'b']);
});

test('多個查詢詞定位內文最先出現的詞，忽略英文字母大小寫', () => {
  assert.deepEqual(DOMAIN.firstMatch('測試 ABC 中文', '中文  abc'), { index: 3, length: 3 });
  assert.equal(DOMAIN.firstMatch('文字', '  '), null);
  assert.equal(DOMAIN.firstMatch('文字', '找不到'), null);
});

test('卡片異動採用最新資料，永久刪除僅清理不再共用的原圖', async () => {
  const NotesDB = require(path.join(ROOT, 'js', 'db.js'));
  const db = new NotesDB();
  await db.init();
  const old = { id: 'a', body: '原文', images: [{ id: 'shared' }, { id: 'own' }] };
  await db.saveNote(old);
  await db.saveNote({ ...old, body: '另一分頁的新文字' });
  await db.changeCards(notes => ({ put: [{ ...notes.find(n => n.id === old.id), pinned: true }] }));
  assert.equal((await db.getNote('a')).body, '另一分頁的新文字');
  await db.saveNote({ id: 'b', images: [{ id: 'shared' }] });
  await db.putImage({ id: 'shared' });
  await db.putImage({ id: 'own' });
  await db.changeCards(notes => ({ remove: notes.filter(n => n.id === 'a') }));
  assert.equal(await db.getNote('a'), null);
  assert.equal(await db.getImage('own'), null);
  assert.ok(await db.getImage('shared'));
  assert.equal(await db.changeCards(() => null), null);
});

test('Telegram 自動抓取 Chat ID：去重、最新優先與空結果提示', async () => {
  await assert.rejects(() => TELEGRAM.detectChatIds({ botToken: '' }), /請先輸入 Bot Token/);

  const emptyFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, result: [] })
  });
  await assert.rejects(
    () => TELEGRAM.detectChatIds({ botToken: '123:ABC' }, emptyFetch),
    /目前沒有偵測到對話紀錄/
  );

  let calledUrl = '';
  const multiFetch = async (url) => {
    calledUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        result: [
          { update_id: 1, message: { chat: { id: 111222, type: 'private', first_name: '小明', username: 'ming' } } },
          { update_id: 2, message: { chat: { id: -100999888, type: 'supergroup', title: '傳來傳去' } } },
          { update_id: 3, message: { chat: { id: 111222, type: 'private', first_name: '小明', username: 'ming' } } }
        ]
      })
    };
  };
  const chats = await TELEGRAM.detectChatIds({ botToken: '123:ABC' }, multiFetch);
  assert.match(calledUrl, /\/getUpdates$/);
  assert.equal(chats.length, 2);
  assert.equal(chats[0].id, '111222');
  assert.match(chats[0].label, /個人對話 · 小明 \(@ming\)/);
  assert.equal(chats[1].id, '-100999888');
  assert.equal(chats[1].label, '群組 · 傳來傳去');
});

function createMemoryDirHandle(name = '本機便箋資料') {
  const files = new Map();
  const dirs = new Map();

  const makeFileHandle = (fileName) => ({
    kind: 'file',
    name: fileName,
    async getFile() {
      if (!files.has(fileName)) {
        const err = new Error('Not found');
        err.name = 'NotFoundError';
        throw err;
      }
      const data = files.get(fileName);
      const blob = data instanceof Blob ? data : new Blob([data]);
      return {
        name: fileName,
        type: blob.type || '',
        size: blob.size,
        text: () => blob.text(),
        arrayBuffer: () => blob.arrayBuffer()
      };
    },
    async createWritable() {
      const chunks = [];
      return {
        async write(chunk) { chunks.push(chunk); },
        async close() {
          const first = chunks.length === 1 ? chunks[0] : new Blob(chunks);
          files.set(fileName, first);
        },
        async abort() {}
      };
    }
  });

  const handle = {
    kind: 'directory',
    name,
    _files: files,
    _dirs: dirs,
    async getFileHandle(fileName, opts = {}) {
      if (!files.has(fileName) && !opts.create) {
        const err = new Error('Not found');
        err.name = 'NotFoundError';
        throw err;
      }
      if (!files.has(fileName) && opts.create) {
        files.set(fileName, '');
      }
      return makeFileHandle(fileName);
    },
    async getDirectoryHandle(dirName, opts = {}) {
      if (!dirs.has(dirName)) {
        if (!opts.create) {
          const err = new Error('Not found');
          err.name = 'NotFoundError';
          throw err;
        }
        dirs.set(dirName, createMemoryDirHandle(dirName));
      }
      return dirs.get(dirName);
    },
    async *entries() {
      for (const fileName of files.keys()) {
        yield [fileName, makeFileHandle(fileName)];
      }
      for (const [dirName, dirHandle] of dirs.entries()) {
        yield [dirName, dirHandle];
      }
    },
    async removeEntry(entryName) {
      files.delete(entryName);
      dirs.delete(entryName);
    }
  };
  return handle;
}

test('本機資料夾同步：支援性偵測與預設／自選路徑參數', async () => {
  assert.deepEqual(FOLDER_SYNC.buildPickerOptions('default'), {
    id: 'keep-notes-default',
    mode: 'readwrite',
    startIn: 'documents'
  });
  assert.deepEqual(FOLDER_SYNC.buildPickerOptions('custom'), {
    id: 'keep-notes-custom',
    mode: 'readwrite',
    startIn: 'desktop'
  });

  const fileRes = FOLDER_SYNC.getSupportInfo({ showDirectoryPicker: () => {} }, { protocol: 'file:', hostname: '' });
  assert.equal(fileRes.supported, false);
  assert.match(fileRes.reason, /file:\/\//);

  const okRes = FOLDER_SYNC.getSupportInfo({ showDirectoryPicker: () => {} }, { protocol: 'https:', hostname: 'lianghao02.github.io' });
  assert.equal(okRes.supported, true);

  const noApiRes = FOLDER_SYNC.getSupportInfo({}, { protocol: 'https:', hostname: 'lianghao02.github.io' });
  assert.equal(noApiRes.supported, false);

  const persistRes = await FOLDER_SYNC.requestPersistentStorage({
    storage: { persisted: async () => false, persist: async () => true }
  });
  assert.deepEqual(persistRes, { supported: true, persisted: true });
});

test('本機資料夾同步：寫入硬碟、瀏覽器清空後一鍵還原、雙向合併與安全孤兒清理', async () => {
  const NotesDB = require(path.join(ROOT, 'js', 'db.js'));
  const dir = createMemoryDirHandle('本機便箋資料');
  const fakeImgHelper = {
    async processImageBlob(blob, name, id) {
      return {
        meta: { id, name, mime: blob.type || 'image/png', size: blob.size, width: 10, height: 10 },
        dbRecord: { id, name, mime: blob.type || 'image/png', size: blob.size, blob, thumbBlob: blob }
      };
    }
  };

  // 1) 瀏覽器 A 寫入便箋與圖片並首次同步到空資料夾
  const dbA = new NotesDB();
  await dbA.init();
  const imgBlob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' });
  await dbA.putImage({ id: 'img_case1', name: 'evidence.png', mime: 'image/png', size: imgBlob.size, blob: imgBlob });
  const note1 = DOMAIN.createNoteRecord({
    id: 'note_case1',
    title: '重要紀錄',
    body: '內容一',
    images: [{ id: 'img_case1', name: 'evidence.png', mime: 'image/png', size: imgBlob.size }],
    updatedAt: 1000
  }, 1000);
  await dbA.saveNote(note1);

  const firstSync = await FOLDER_SYNC.syncFolderBidirectional(dir, dbA, fakeImgHelper);
  assert.equal(firstSync.noteCount, 1);
  assert.equal(firstSync.writtenImages, 1);
  assert.ok(dir._files.has('notes.json'));
  assert.ok(dir._files.has('README.txt'));
  assert.ok(dir._dirs.get('images')._files.has('img_case1.png'));

  // 模擬使用者在 images/ 自己放了一個非本工具檔案，確認同步清理絕不誤刪
  dir._dirs.get('images')._files.set('user_keep_me.png', new Blob([new Uint8Array([9, 9])], { type: 'image/png' }));

  // 2) 模擬 Chrome 網站資料被整個清零（全新空 DB B），連結同一個硬碟資料夾即可完整救回
  const dbB = new NotesDB();
  await dbB.init();
  assert.equal((await dbB.getAllNotes()).length, 0);

  const restoreSync = await FOLDER_SYNC.syncFolderBidirectional(dir, dbB, fakeImgHelper);
  assert.equal(restoreSync.folderHadData, true);
  assert.equal(restoreSync.addedCount, 1);
  assert.equal(restoreSync.importedImages, 1);
  assert.equal((await dbB.getAllNotes()).length, 1);
  assert.equal((await dbB.getNote('note_case1')).title, '重要紀錄');
  assert.ok(await dbB.getImage('img_case1'));

  // 3) 雙向合併：B 新增一則便箋並更新 note_case1 為較新版，同步後兩邊皆最新且複用既有圖檔
  await dbB.saveNote(DOMAIN.createNoteRecord({
    id: 'note_case1',
    title: '重要紀錄（更新）',
    body: '最新內容',
    images: [],
    updatedAt: 2000
  }, 2000));
  await dbB.saveNote(DOMAIN.createNoteRecord({
    id: 'note_case2',
    title: '第二筆',
    body: '獨立新增',
    updatedAt: 2100
  }, 2100));

  const writeAfterDeleteImg = await FOLDER_SYNC.writeSnapshotToFolder(dir, dbB, { pruneOrphanImages: true });
  assert.equal(writeAfterDeleteImg.noteCount, 2);
  assert.equal(writeAfterDeleteImg.removedOrphanImages, 1);
  assert.equal(dir._dirs.get('images')._files.has('img_case1.png'), false);
  assert.equal(dir._dirs.get('images')._files.has('user_keep_me.png'), true);
});

test('本機資料夾獨立檔 tg-settings.local.json：選配寫入、清空瀏覽器後自動載回與清除', async () => {
  const dir = createMemoryDirHandle('本機便箋資料');
  let memSettings = { botToken: '999:SECRET_TOKEN', chatId: '123456', remember: true };
  const fakeTg = {
    getSettings: () => ({ ...memSettings }),
    saveSettings: (next) => { memSettings = { ...next }; return memSettings; }
  };

  // 1) 未啟用 allowWrite 且資料夾無檔時不寫入
  const resOff = await FOLDER_SYNC.syncTelegramSettingsWithFolder(dir, fakeTg, { allowWrite: false });
  assert.equal(resOff.action, 'none');
  assert.equal(dir._files.has('tg-settings.local.json'), false);

  // 2) 啟用 allowWrite 後寫入獨立檔 tg-settings.local.json
  const resWrite = await FOLDER_SYNC.syncTelegramSettingsWithFolder(dir, fakeTg, { allowWrite: true });
  assert.equal(resWrite.action, 'written');
  assert.equal(dir._files.has('tg-settings.local.json'), true);

  // 3) 模擬瀏覽器被清空（無 TG 設定），重新連結資料夾即自動載回
  memSettings = { botToken: '', chatId: '', remember: false };
  const resRestore = await FOLDER_SYNC.syncTelegramSettingsWithFolder(dir, fakeTg, { allowWrite: false });
  assert.equal(resRestore.action, 'restored');
  assert.equal(memSettings.botToken, '999:SECRET_TOKEN');
  assert.equal(memSettings.chatId, '123456');
  assert.equal(memSettings.remember, true);

  // 4) 清除設定時移除獨立檔
  const resRemove = await FOLDER_SYNC.removeTelegramSettingsFromFolder(dir);
  assert.equal(resRemove.removed, true);
  assert.equal(dir._files.has('tg-settings.local.json'), false);
});
