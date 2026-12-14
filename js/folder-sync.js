/* ==========================================================================
   本機便箋手帳 — 本機資料夾自動同步引擎（File System Access API）
   支援「預設位置（文件）」與「自選路徑（D 槽／桌面／隨身碟）」雙模式，
   100% 本機離線寫檔，免疫瀏覽器清除網站資料。
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig || (typeof require === 'function' ? require('./config.js') : null);
  const DOMAIN = root.KeepNotesDomain || (typeof require === 'function' ? require('./domain.js') : null);

  const NOTES_FILENAME = 'notes.json';
  const IMAGES_DIRNAME = 'images';
  const README_FILENAME = 'README.txt';
  const TG_SETTINGS_FILENAME = 'tg-settings.local.json';
  const HANDLE_META_KEY = 'folderSyncHandle';
  const INFO_META_KEY = 'folderSyncInfo';

  const README_CONTENT = [
    '這是「本機便箋手帳」的自動同步資料夾。',
    '- notes.json：保存所有便箋文字、標籤、清單與排序（UTF-8 JSON）。',
    '- images/：保存便箋原始圖片檔案。',
    '- tg-settings.local.json（選配）：若勾選同步 Telegram 設定，憑證將獨立存於此檔，絕不寫入 ZIP 備份。',
    '提醒：請勿手動編輯 notes.json，避免格式毀損；如需搬移至其他電腦，請複製整個資料夾即可。',
    ''
  ].join('\r\n');

  function getSupportInfo(win, loc) {
    const targetWin = win || (typeof window !== 'undefined' ? window : null);
    const targetLoc = loc || (typeof location !== 'undefined' ? location : null);
    const protocol = targetLoc && targetLoc.protocol ? targetLoc.protocol : '';
    const hostname = targetLoc && targetLoc.hostname ? targetLoc.hostname : '';
    const isSecureContext =
      protocol === 'https:' ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1';

    if (protocol === 'file:') {
      return {
        supported: false,
        reason: '目前為本機檔案直開（file://），瀏覽器基於安全限制不開放資料夾自動寫入；請改用線上版或使用「匯出／匯入 ZIP 備份」。'
      };
    }

    if (!isSecureContext) {
      return {
        supported: false,
        reason: '本機資料夾自動同步僅支援 HTTPS 或 localhost 環境，目前請使用「匯出／匯入 ZIP 備份」。'
      };
    }

    if (!targetWin || typeof targetWin.showDirectoryPicker !== 'function') {
      return {
        supported: false,
        reason: '目前瀏覽器（如手機瀏覽器或 Firefox／Safari）不支援本機資料夾直接寫入，請改用電腦版 Chrome／Edge，或使用「匯出／匯入 ZIP 備份」。'
      };
    }

    return { supported: true, reason: '' };
  }

  function buildPickerOptions(preset) {
    const mode = preset === 'custom' ? 'custom' : 'default';
    if (mode === 'default') {
      return {
        id: 'keep-notes-default',
        mode: 'readwrite',
        startIn: 'documents'
      };
    }
    return {
      id: 'keep-notes-custom',
      mode: 'readwrite',
      startIn: 'desktop'
    };
  }

  async function pickSyncDirectory(preset, win) {
    const targetWin = win || (typeof window !== 'undefined' ? window : null);
    const support = getSupportInfo(targetWin);
    if (!support.supported) {
      throw new Error(support.reason);
    }
    const mode = preset === 'custom' ? 'custom' : 'default';
    const options = buildPickerOptions(mode);
    const handle = await targetWin.showDirectoryPicker(options);
    return {
      handle,
      preset: mode,
      name: handle && handle.name ? handle.name : '本機便箋資料'
    };
  }

  async function queryDirectoryPermission(handle) {
    if (!handle || typeof handle.queryPermission !== 'function') {
      return 'denied';
    }
    try {
      return await handle.queryPermission({ mode: 'readwrite' });
    } catch {
      return 'denied';
    }
  }

  async function requestDirectoryPermission(handle) {
    if (!handle || typeof handle.requestPermission !== 'function') {
      return false;
    }
    const current = await queryDirectoryPermission(handle);
    if (current === 'granted') return true;
    try {
      const next = await handle.requestPermission({ mode: 'readwrite' });
      return next === 'granted';
    } catch {
      return false;
    }
  }

  async function requestPersistentStorage(nav) {
    const targetNav = nav || (typeof navigator !== 'undefined' ? navigator : null);
    if (!targetNav || !targetNav.storage) {
      return { supported: false, persisted: false };
    }
    try {
      let persisted = false;
      if (typeof targetNav.storage.persisted === 'function') {
        persisted = Boolean(await targetNav.storage.persisted());
      }
      if (!persisted && typeof targetNav.storage.persist === 'function') {
        persisted = Boolean(await targetNav.storage.persist());
      }
      return { supported: true, persisted };
    } catch {
      return { supported: true, persisted: false };
    }
  }

  async function saveStoredFolderMeta(db, handle, info) {
    if (!db || typeof db.setMeta !== 'function') return;
    try {
      await db.setMeta(HANDLE_META_KEY, handle || null);
      await db.setMeta(INFO_META_KEY, info || null);
    } catch {
      // 某些瀏覽器或暫存模式若無法序列化 Handle，忽略不影響本次同步
    }
  }

  async function loadStoredFolderMeta(db) {
    if (!db || typeof db.getMeta !== 'function') {
      return { handle: null, info: null };
    }
    try {
      const [handle, info] = await Promise.all([
        db.getMeta(HANDLE_META_KEY),
        db.getMeta(INFO_META_KEY)
      ]);
      return { handle: handle || null, info: info || null };
    } catch {
      return { handle: null, info: null };
    }
  }

  async function clearStoredFolderMeta(db) {
    await saveStoredFolderMeta(db, null, null);
  }

  async function readTextFileIfExists(dirHandle, filename) {
    try {
      const fileHandle = await dirHandle.getFileHandle(filename, { create: false });
      const file = await fileHandle.getFile();
      return await file.text();
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.code === 'ENOENT')) {
        return null;
      }
      throw err;
    }
  }

  async function writeFileAtomically(dirHandle, filename, data) {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(data);
      await writable.close();
    } catch (err) {
      if (typeof writable.abort === 'function') {
        await writable.abort().catch(() => {});
      }
      throw err;
    }
  }

  async function readFolderImagesIndex(dirHandle) {
    const index = new Map(); // imageId -> { filename, handle }
    let imagesDir = null;
    try {
      imagesDir = await dirHandle.getDirectoryHandle(IMAGES_DIRNAME, { create: false });
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.code === 'ENOENT')) {
        return { imagesDir: null, index, existingFilenames: new Set() };
      }
      throw err;
    }

    const existingFilenames = new Set();
    if (imagesDir && typeof imagesDir.entries === 'function') {
      for await (const [entryName, entryHandle] of imagesDir.entries()) {
        if (!entryHandle || entryHandle.kind !== 'file') continue;
        existingFilenames.add(entryName);
        const dotIdx = entryName.lastIndexOf('.');
        const imgId = dotIdx > 0 ? entryName.slice(0, dotIdx) : entryName;
        if (imgId && !index.has(imgId)) {
          index.set(imgId, { filename: entryName, handle: entryHandle });
        }
      }
    }
    return { imagesDir, index, existingFilenames };
  }

  async function restoreImageFromFolder(imgId, folderImagesIndex, imageMetaById, db, imageHelper) {
    const entry = folderImagesIndex.get(imgId);
    if (!entry || !entry.handle) return false;
    const file = await entry.handle.getFile();
    const meta = imageMetaById.get(imgId) || {};
    const mime = file.type || meta.mime || DOMAIN.getMimeFromFilename(entry.filename);
    const typedBlob = file.type ? file : new Blob([await file.arrayBuffer()], { type: mime });
    const processed = await imageHelper.processImageBlob(
      typedBlob,
      meta.name || entry.filename,
      imgId
    );
    await db.putImage(processed.dbRecord);
    return true;
  }

  async function ensureReadmeFile(dirHandle) {
    try {
      await dirHandle.getFileHandle(README_FILENAME, { create: false });
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.code === 'ENOENT')) {
        await writeFileAtomically(dirHandle, README_FILENAME, README_CONTENT).catch(() => {});
      }
    }
  }

  async function writeSnapshotToFolder(dirHandle, db, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const notes = await db.getAllNotes();
    const sortedNotes = DOMAIN.filterAndSortNotes(notes, {});

    if (opts.minExpectedNotes > 0 && sortedNotes.length === 0) {
      throw new Error('安全防護已中止寫入：偵測到空資料狀態，避免覆蓋硬碟既有便箋。');
    }

    const syncedAt = Date.now();
    const imagesDir = await dirHandle.getDirectoryHandle(IMAGES_DIRNAME, { create: true });

    const existingImageFiles = new Map(); // filename -> size
    if (typeof imagesDir.entries === 'function') {
      for await (const [entryName, entryHandle] of imagesDir.entries()) {
        if (!entryHandle || entryHandle.kind !== 'file') continue;
        let size = 0;
        try {
          const file = await entryHandle.getFile();
          size = Number(file && file.size) || 0;
        } catch {
          size = 0;
        }
        existingImageFiles.set(entryName, size);
      }
    }

    const referencedIds = new Set();
    const expectedFilenames = new Set();
    let writtenImages = 0;
    let reusedImages = 0;
    const missingImages = [];

    for (const note of sortedNotes) {
      for (const imgMeta of note.images || []) {
        if (!imgMeta || !imgMeta.id || referencedIds.has(imgMeta.id)) continue;
        referencedIds.add(imgMeta.id);

        const rec = await db.getImage(imgMeta.id);
        if (!rec || !rec.blob) {
          missingImages.push(imgMeta.id);
          continue;
        }

        const ext = DOMAIN.getExtensionFromMime(rec.mime || imgMeta.mime);
        const filename = imgMeta.id + '.' + ext;
        expectedFilenames.add(filename);

        const existingSize = existingImageFiles.get(filename) || 0;
        if (existingSize > 0) {
          reusedImages += 1;
          continue;
        }

        await writeFileAtomically(imagesDir, filename, rec.blob);
        writtenImages += 1;
      }
    }

    const payload = {
      app: CONFIG.APP_ID,
      appVersion: CONFIG.APP_VERSION,
      schemaVersion: CONFIG.SCHEMA_VERSION,
      exportedAt: syncedAt,
      noteCount: sortedNotes.length,
      imageCount: expectedFilenames.size,
      notes: sortedNotes
    };

    const notesJsonText = JSON.stringify(payload, null, 2);
    await writeFileAtomically(dirHandle, NOTES_FILENAME, notesJsonText);
    await ensureReadmeFile(dirHandle);

    // 僅在寫入成功且確認無異常缺圖時，清理 images/ 中屬於本工具（img_ 前綴）且已無引用的舊圖檔
    let removedOrphanImages = 0;
    if (opts.pruneOrphanImages !== false && missingImages.length === 0 && typeof imagesDir.removeEntry === 'function') {
      for (const existingName of existingImageFiles.keys()) {
        if (!existingName.startsWith('img_')) continue;
        if (expectedFilenames.has(existingName)) continue;
        try {
          await imagesDir.removeEntry(existingName);
          removedOrphanImages += 1;
        } catch {
          // 清理失敗不影響已完成的寫入
        }
      }
    }

    return {
      syncedAt,
      noteCount: sortedNotes.length,
      imageCount: expectedFilenames.size,
      writtenImages,
      reusedImages,
      removedOrphanImages,
      missingImages
    };
  }

  async function syncFolderBidirectional(dirHandle, db, imageHelper) {
    const rawNotesText = await readTextFileIfExists(dirHandle, NOTES_FILENAME);
    let folderNotes = [];
    let folderHadData = false;
    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let importedImages = 0;
    let repairedImages = 0;
    let failedImages = 0;

    if (rawNotesText !== null && rawNotesText.trim().length > 0) {
      let parsed;
      try {
        parsed = JSON.parse(rawNotesText);
      } catch {
        throw new Error('資料夾內的 notes.json 格式損毀，已中止同步以保護原有檔案。');
      }

      const validation = DOMAIN.validateBackupPayload(parsed);
      if (!validation.ok) {
        throw new Error('資料夾內的 notes.json 驗證失敗：' + validation.error);
      }

      folderNotes = validation.notes;
      folderHadData = folderNotes.length > 0;

      const localNotes = await db.getAllNotes();
      const plan = DOMAIN.planBackupMerge(localNotes, folderNotes);
      const { index: folderImagesIndex } = await readFolderImagesIndex(dirHandle);

      const notesToWrite = [...plan.toAdd, ...plan.toUpdate];
      const imageMetaById = new Map();
      for (const note of notesToWrite) {
        for (const img of note.images || []) {
          if (img && img.id && !imageMetaById.has(img.id)) {
            imageMetaById.set(img.id, img);
          }
        }
      }

      // 補救本機既有便箋但遺失原圖的項目
      const repairImageIds = [];
      const checkedRepairIds = new Set(plan.referencedImageIds || []);
      for (const note of localNotes) {
        for (const img of note.images || []) {
          if (!img || !img.id || checkedRepairIds.has(img.id)) continue;
          checkedRepairIds.add(img.id);
          if (!folderImagesIndex.has(img.id)) continue;
          const localRec = await db.getImage(img.id);
          if (!localRec || !localRec.blob) {
            repairImageIds.push(img.id);
            imageMetaById.set(img.id, img);
          }
        }
      }

      for (const imgId of plan.referencedImageIds || []) {
        if (!folderImagesIndex.has(imgId)) {
          failedImages += 1;
          continue;
        }
        try {
          await restoreImageFromFolder(imgId, folderImagesIndex, imageMetaById, db, imageHelper);
          importedImages += 1;
        } catch {
          failedImages += 1;
        }
      }

      for (const imgId of repairImageIds) {
        try {
          await restoreImageFromFolder(imgId, folderImagesIndex, imageMetaById, db, imageHelper);
          repairedImages += 1;
        } catch {
          failedImages += 1;
        }
      }

      if (notesToWrite.length > 0) {
        await db.saveNotesBatch(notesToWrite);
      }

      addedCount = plan.toAdd.length;
      updatedCount = plan.toUpdate.length;
      skippedCount = plan.toSkip.length;
    }

    const writeRes = await writeSnapshotToFolder(dirHandle, db, {
      minExpectedNotes: folderHadData ? 1 : 0,
      pruneOrphanImages: !folderHadData // 首次連結合併時不主動刪硬碟舊圖，避免跨機誤刪
    });

    return {
      folderHadData,
      addedCount,
      updatedCount,
      skippedCount,
      importedImages,
      repairedImages,
      failedImages,
      syncedAt: writeRes.syncedAt,
      noteCount: writeRes.noteCount,
      imageCount: writeRes.imageCount,
      writtenImages: writeRes.writtenImages,
      reusedImages: writeRes.reusedImages,
      missingImages: writeRes.missingImages
    };
  }

  async function readTelegramSettingsFromFolder(dirHandle) {
    const rawText = await readTextFileIfExists(dirHandle, TG_SETTINGS_FILENAME);
    if (!rawText || !rawText.trim()) return null;
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object') return null;
      const botToken = typeof parsed.botToken === 'string' ? parsed.botToken.trim() : '';
      const chatId = typeof parsed.chatId === 'string' ? parsed.chatId.trim() : '';
      if (!botToken || !chatId) return null;
      return {
        botToken,
        chatId,
        updatedAt: Number(parsed.updatedAt) || 0
      };
    } catch {
      return null;
    }
  }

  async function writeTelegramSettingsToFolder(dirHandle, settings) {
    const botToken = settings && typeof settings.botToken === 'string' ? settings.botToken.trim() : '';
    const chatId = settings && typeof settings.chatId === 'string' ? settings.chatId.trim() : '';
    if (!botToken || !chatId) {
      return removeTelegramSettingsFromFolder(dirHandle);
    }
    const payload = {
      app: CONFIG.APP_ID,
      schemaVersion: CONFIG.SCHEMA_VERSION,
      updatedAt: Date.now(),
      botToken,
      chatId
    };
    await writeFileAtomically(dirHandle, TG_SETTINGS_FILENAME, JSON.stringify(payload, null, 2));
    return { written: true };
  }

  async function removeTelegramSettingsFromFolder(dirHandle) {
    if (!dirHandle || typeof dirHandle.removeEntry !== 'function') {
      return { removed: false };
    }
    try {
      await dirHandle.removeEntry(TG_SETTINGS_FILENAME);
      return { removed: true };
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.code === 'ENOENT')) {
        return { removed: false };
      }
      throw err;
    }
  }

  async function syncTelegramSettingsWithFolder(dirHandle, telegramApi, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const allowWrite = Boolean(opts.allowWrite);
    if (!dirHandle || !telegramApi) {
      return { action: 'none', hasFolderFile: false };
    }

    const local = typeof telegramApi.getSettings === 'function' ? telegramApi.getSettings() : null;
    const hasLocal = Boolean(local && local.botToken && local.chatId);
    const folder = await readTelegramSettingsFromFolder(dirHandle);
    const hasFolder = Boolean(folder && folder.botToken && folder.chatId);

    if (!hasLocal && hasFolder) {
      if (typeof telegramApi.saveSettings === 'function') {
        telegramApi.saveSettings({
          botToken: folder.botToken,
          chatId: folder.chatId,
          remember: true
        });
      }
      return { action: 'restored', hasFolderFile: true };
    }

    if (allowWrite && hasLocal) {
      await writeTelegramSettingsToFolder(dirHandle, local);
      return { action: 'written', hasFolderFile: true };
    }

    return { action: 'none', hasFolderFile: hasFolder };
  }

  const API = {
    NOTES_FILENAME,
    IMAGES_DIRNAME,
    TG_SETTINGS_FILENAME,
    HANDLE_META_KEY,
    INFO_META_KEY,
    getSupportInfo,
    buildPickerOptions,
    pickSyncDirectory,
    queryDirectoryPermission,
    requestDirectoryPermission,
    requestPersistentStorage,
    saveStoredFolderMeta,
    loadStoredFolderMeta,
    clearStoredFolderMeta,
    writeSnapshotToFolder,
    syncFolderBidirectional,
    readTelegramSettingsFromFolder,
    writeTelegramSettingsToFolder,
    removeTelegramSettingsFromFolder,
    syncTelegramSettingsWithFolder
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  root.KeepNotesFolderSync = API;
})(typeof globalThis !== 'undefined' ? globalThis : window);
