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

  function resolveBackupLimits(options) {
    const custom = options && options.limits && typeof options.limits === 'object'
      ? options.limits
      : {};
    const maxZipFiles = Number.isFinite(Number(custom.maxZipFiles)) && Number(custom.maxZipFiles) > 0
      ? Math.floor(Number(custom.maxZipFiles))
      : CONFIG.BACKUP_LIMITS.maxZipFiles;
    const maxUncompressedBytes =
      Number.isFinite(Number(custom.maxUncompressedBytes)) && Number(custom.maxUncompressedBytes) > 0
        ? Math.floor(Number(custom.maxUncompressedBytes))
        : CONFIG.BACKUP_LIMITS.maxUncompressedBytes;
    return { maxZipFiles, maxUncompressedBytes };
  }

  function getUtf8ByteLength(text) {
    const str = String(text || '');
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).byteLength;
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.byteLength(str, 'utf8');
    }
    return new Blob([str]).size;
  }

  function assertBackupLimits(fileCount, totalBytes, limits, mode) {
    const isExport = mode === 'export';
    if (fileCount > limits.maxZipFiles) {
      const maxImages = Math.max(0, limits.maxZipFiles - 1);
      if (isExport) {
        throw new Error(
          '備份檔案數（' + fileCount + ' 檔，含索引與圖片）超過單一備份安全上限（' +
          limits.maxZipFiles + ' 檔，最多 ' + maxImages +
          ' 張圖片），已中止匯出。請先整理或刪除不需要的舊圖片便箋後再試。'
        );
      }
      throw new Error(
        '備份包內檔案數量（' + fileCount + ' 檔）超過安全上限（' +
        limits.maxZipFiles + ' 檔），已停止匯入。'
      );
    }
    if (totalBytes > limits.maxUncompressedBytes) {
      const actualLabel = DOMAIN.formatBytes(totalBytes);
      const limitLabel = DOMAIN.formatBytes(limits.maxUncompressedBytes);
      if (isExport) {
        throw new Error(
          '備份資料總容量（' + actualLabel + '）超過單一備份安全上限（' +
          limitLabel + '），已中止匯出。請先清理較大的圖片便箋後再試。'
        );
      }
      throw new Error(
        '備份包解壓總容量（' + actualLabel + '）超過安全上限（' +
        limitLabel + '），已停止匯入。'
      );
    }
  }

  async function exportBackupZip(db, options) {
    const JSZipLib = requireJSZip();
    const limits = resolveBackupLimits(options);
    const notes = await db.getAllNotes();
    const sortedNotes = DOMAIN.filterAndSortNotes(notes, {});

    const exportedAt = Date.now();
    const imageFileMap = new Map();
    const imageEntries = [];
    const missingImages = [];
    const seenMissing = new Set();
    let totalImageBytes = 0;

    for (const note of sortedNotes) {
      for (const imgMeta of note.images || []) {
        if (!imgMeta || !imgMeta.id) continue;
        if (imageFileMap.has(imgMeta.id) || seenMissing.has(imgMeta.id)) continue;

        const record = await db.getImage(imgMeta.id);
        if (!record || !record.blob) {
          seenMissing.add(imgMeta.id);
          missingImages.push(imgMeta.id);
          continue;
        }

        const ext = DOMAIN.getExtensionFromMime(record.mime || imgMeta.mime);
        const path = 'images/' + imgMeta.id + '.' + ext;
        imageFileMap.set(imgMeta.id, path);

        // 先檢核檔案數（1 個 notes.json + 去重圖片數），避免超限仍大量讀入記憶體
        const nextFileCount = 1 + imageFileMap.size;
        if (nextFileCount > limits.maxZipFiles) {
          assertBackupLimits(nextFileCount, totalImageBytes, limits, 'export');
        }

        // 圖片本身多已壓縮，採 STORE 避免主執行緒空轉；非瀏覽器 Blob 環境自動轉 Uint8Array
        const fileData = canUseBrowserBlob(JSZipLib)
          ? record.blob
          : new Uint8Array(await record.blob.arrayBuffer());
        const byteLength = typeof fileData.byteLength === 'number'
          ? fileData.byteLength
          : Number(fileData.size) || 0;
        totalImageBytes += byteLength;

        if (totalImageBytes > limits.maxUncompressedBytes) {
          assertBackupLimits(nextFileCount, totalImageBytes, limits, 'export');
        }

        imageEntries.push({ path, fileData });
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

    const notesJsonText = JSON.stringify(payload, null, 2);
    const notesJsonBytes = getUtf8ByteLength(notesJsonText);
    const totalFileCount = 1 + imageEntries.length;
    const totalUncompressedBytes = notesJsonBytes + totalImageBytes;

    // 與匯入共用相同邊界檢核，避免匯出同版無法讀取的 ZIP
    assertBackupLimits(totalFileCount, totalUncompressedBytes, limits, 'export');

    const zip = new JSZipLib();
    for (const item of imageEntries) {
      zip.file(item.path, item.fileData, { compression: 'STORE' });
    }
    zip.file('notes.json', notesJsonText, { compression: 'DEFLATE' });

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
      exportedAt,
      totalFileCount,
      totalUncompressedBytes
    };
  }

  async function inspectBackupZip(file, existingNotes, options) {
    const JSZipLib = requireJSZip();
    const opts = options && typeof options === 'object' ? options : {};
    const limits = resolveBackupLimits(opts);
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
    let totalUncompressed = 0;
    for (const entry of entries) {
      const size = entry._data && Number(entry._data.uncompressedSize);
      if (Number.isFinite(size) && size > 0) {
        totalUncompressed += size;
      }
    }
    assertBackupLimits(entries.length, totalUncompressed, limits, 'import');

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

    // 針對被略過的便箋，檢查本機現存引用但缺原圖、且 ZIP 內有原檔的圖片以供補回
    const repairImageIds = [];
    const repairImageMetaById = new Map();
    if (opts.db && typeof opts.db.getImage === 'function' && plan.toSkip.length > 0) {
      const existingById = new Map(
        (Array.isArray(existingNotes) ? existingNotes : []).map((n) => [n.id, n])
      );
      const alreadyPlannedIds = new Set(plan.referencedImageIds);
      const checkedIds = new Set();

      for (const skippedIncoming of plan.toSkip) {
        const current = existingById.get(skippedIncoming.id);
        if (!current || !Array.isArray(current.images)) continue;
        for (const imgMeta of current.images) {
          const imgId = imgMeta && imgMeta.id;
          if (!imgId || alreadyPlannedIds.has(imgId) || checkedIds.has(imgId)) continue;
          checkedIds.add(imgId);
          if (!zipImageIndex.has(imgId)) continue;
          const localRec = await opts.db.getImage(imgId);
          if (!localRec || !localRec.blob) {
            repairImageIds.push(imgId);
            repairImageMetaById.set(imgId, imgMeta);
          }
        }
      }
    }

    return {
      filename: file.name || 'backup.zip',
      exportedAt: validation.exportedAt,
      skippedInvalid: validation.skippedInvalid,
      plan,
      zipImageIndex,
      foundImageCount,
      missingImageCount,
      repairImageIds,
      repairImageCount: repairImageIds.length,
      repairImageMetaById
    };
  }

  async function restoreSingleZipImage(imgId, zipImageIndex, imageMetaById, db, imageHelper) {
    const entry = zipImageIndex.get(imgId);
    if (!entry) return false;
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
    return true;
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
    if (inspection.repairImageMetaById instanceof Map) {
      for (const [id, meta] of inspection.repairImageMetaById.entries()) {
        if (!imageMetaById.has(id)) {
          imageMetaById.set(id, meta);
        }
      }
    }

    let importedImages = 0;
    let repairedImages = 0;
    let failedImages = 0;
    let missingInZipImages = 0;
    const failedReferencedImageIds = [];
    const failedRepairImageIds = [];

    for (const imgId of plan.referencedImageIds || []) {
      if (!zipImageIndex.has(imgId)) {
        failedImages += 1;
        missingInZipImages += 1;
        continue;
      }
      try {
        await restoreSingleZipImage(imgId, zipImageIndex, imageMetaById, db, imageHelper);
        importedImages += 1;
      } catch {
        failedImages += 1;
        failedReferencedImageIds.push(imgId);
      }
    }

    for (const imgId of inspection.repairImageIds || []) {
      if (!zipImageIndex.has(imgId)) {
        failedImages += 1;
        missingInZipImages += 1;
        continue;
      }
      try {
        await restoreSingleZipImage(imgId, zipImageIndex, imageMetaById, db, imageHelper);
        repairedImages += 1;
      } catch {
        failedImages += 1;
        failedRepairImageIds.push(imgId);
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
      repairedImages,
      failedImages,
      missingInZipImages,
      failedReferencedImageIds,
      failedRepairImageIds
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
