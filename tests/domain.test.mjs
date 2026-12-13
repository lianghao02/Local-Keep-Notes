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
  assert.equal(DOMAIN.checklistToText(items), '買牛奶\n寄信\n一般事項');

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
