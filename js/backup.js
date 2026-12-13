/* ==========================================================================
   本機便箋手帳 — ZIP 完整備份匯出與「驗證 ➜ 預覽 ➜ 合併」還原引擎
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig || (typeof require === 'function' ? require('./config.js') : null);
  const DOMAIN = root.KeepNotesDomain || (typeof require === 'function' ? require('./domain.js') : null);

  function canUseBrowserBlob(JSZipLib) {
    return typeof FileReader !== 'undefined' && Boolean(JSZipLib.support && JSZipLib.support.blob);
  }

  function requireJSZip() {
    const JSZipLib = root.JSZip;
    if (!JSZipLib) {
      throw new Error('找不到本機 JSZip 套件（vendor/jszip.min.js），無法執行 ZIP 備份。');
    }
    return JSZipLib;
  }

  async function exportBackupZip(db) {
    const JSZipLib = requireJSZip();
    const notes = await db.getAllNotes();
    const sortedNotes = DOMAIN.filterAndSortNotes(notes, {});
    const zip = new JSZipLib();

    const exportedAt = Date.now();
    const imageFileMap = new Map();
    const missingImages = [];

    for (const note of sortedNotes) {
      for (const imgMeta of note.images || []) {
        if (imageFileMap.has(imgMeta.id)) continue;
        const record = await db.getImage(imgMeta.id);
        if (!record || !record.blob) {
          missingImages.push(imgMeta.id);
          continue;
        }
        const ext = DOMAIN.getExtensionFromMime(record.mime || imgMeta.mime);
        const path = 'images/' + imgMeta.id + '.' + ext;
        imageFileMap.set(imgMeta.id, path);
        // 圖片本身多已壓縮，採 STORE 避免主執行緒空轉；非瀏覽器 Blob 環境自動轉 Uint8Array
        const fileData = canUseBrowserBlob(JSZipLib)
          ? record.blob
          : new Uint8Array(await record.blob.arrayBuffer());
        zip.file(path, fileData, { compression: 'STORE' });
      }
    }

    const payload = {
      app: CONFIG.APP_ID,
      appVersion: CONFIG.APP_VERSION,
      schemaVersion: CONFIG.SCHEMA_VERSION,
      exportedAt,
      noteCount: sortedNotes.length,
      imageCount: imageFileMap.size,
      notes: sortedNotes
    };

    zip.file('notes.json', JSON.stringify(payload, null, 2), { compression: 'DEFLATE' });

    const blob = canUseBrowserBlob(JSZipLib)
      ? await zip.generateAsync({ type: 'blob' })
      : new Blob([await zip.generateAsync({ type: 'uint8array' })], { type: 'application/zip' });
    const filename = '本機便箋備份-' + DOMAIN.formatDateStampForFile(exportedAt) + '.zip';

    return {
      blob,
      filename,
      noteCount: sortedNotes.length,
      imageCount: imageFileMap.size,
      missingImages,
      exportedAt
    };
  }

  async function inspectBackupZip(file, existingNotes) {
    const JSZipLib = requireJSZip();
    if (!file) {
      throw new Error('尚未選擇備份檔案。');
    }

    let zip;
    try {
      zip = await JSZipLib.loadAsync(file);
    } catch {
      throw new Error('無法解壓此檔案，請確認選擇的是本工具匯出的 .zip 備份包。');
    }

    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    if (entries.length > CONFIG.BACKUP_LIMITS.maxZipFiles) {
      throw new Error(
        '備份包內檔案數量超過安全上限（' + CONFIG.BACKUP_LIMITS.maxZipFiles + ' 檔），已停止匯入。'
      );
    }

    let totalUncompressed = 0;
    for (const entry of entries) {
      const size = entry._data && Number(entry._data.uncompressedSize);
      if (Number.isFinite(size) && size > 0) {
        totalUncompressed += size;
      }
    }
    if (totalUncompressed > CONFIG.BACKUP_LIMITS.maxUncompressedBytes) {
      throw new Error('備份包解壓總容量超過安全上限（500 MB），已停止匯入。');
    }

    const notesEntry = zip.file('notes.json');
    if (!notesEntry) {
      throw new Error('備份包缺少 notes.json，這不是本機便箋手帳的備份格式。');
    }

    let rawJson;
    try {
      rawJson = JSON.parse(await notesEntry.async('string'));
    } catch {
      throw new Error('notes.json 格式損毀，無法解析。');
    }

    const validation = DOMAIN.validateBackupPayload(rawJson);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    // 建立 zip 內的圖片路徑索引（images/<id>.<ext>）
    const zipImageIndex = new Map();
    for (const entry of entries) {
      const match = entry.name.match(/^images\/([^/]+)\.[a-z0-9]+$/i);
      if (match) {
        zipImageIndex.set(match[1], entry);
      }
    }

    const plan = DOMAIN.planBackupMerge(existingNotes, validation.notes);
    let foundImageCount = 0;
    let missingImageCount = 0;
    for (const imgId of plan.referencedImageIds) {
      if (zipImageIndex.has(imgId)) {
        foundImageCount += 1;
      } else {
        missingImageCount += 1;
      }
    }

    return {
      filename: file.name || 'backup.zip',
      exportedAt: validation.exportedAt,
      skippedInvalid: validation.skippedInvalid,
      plan,
      zipImageIndex,
      foundImageCount,
      missingImageCount
    };
  }

  async function applyBackupPlan(inspection, db, imageHelper) {
    const { plan, zipImageIndex } = inspection;
    const notesToWrite = [...plan.toAdd, ...plan.toUpdate];
    const imageMetaById = new Map();

    for (const note of notesToWrite) {
      for (const img of note.images || []) {
        if (!imageMetaById.has(img.id)) {
          imageMetaById.set(img.id, img);
        }
      }
    }

    let importedImages = 0;
    let failedImages = 0;

    for (const imgId of plan.referencedImageIds) {
      const entry = zipImageIndex.get(imgId);
      if (!entry) {
        failedImages += 1;
        continue;
      }
      try {
        const meta = imageMetaById.get(imgId) || {};
        const mime = meta.mime || DOMAIN.getMimeFromFilename(entry.name);
        const JSZipLib = requireJSZip();
        let typedBlob;
        if (canUseBrowserBlob(JSZipLib)) {
          const rawBlob = await entry.async('blob');
          typedBlob = rawBlob.type ? rawBlob : new Blob([rawBlob], { type: mime });
        } else {
          const rawBytes = await entry.async('uint8array');
          typedBlob = new Blob([rawBytes], { type: mime });
        }
        const processed = await imageHelper.processImageBlob(
          typedBlob,
          meta.name || entry.name.replace(/^images\//, ''),
          imgId
        );
        await db.putImage(processed.dbRecord);
        importedImages += 1;
      } catch {
        failedImages += 1;
      }
    }

    if (notesToWrite.length > 0) {
      await db.saveNotesBatch(notesToWrite);
    }

    return {
      addedCount: plan.toAdd.length,
      updatedCount: plan.toUpdate.length,
      skippedCount: plan.toSkip.length,
      importedImages,
      failedImages
    };
  }

  const API = {
    exportBackupZip,
    inspectBackupZip,
    applyBackupPlan
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  root.KeepNotesBackup = API;
})(typeof globalThis !== 'undefined' ? globalThis : window);
