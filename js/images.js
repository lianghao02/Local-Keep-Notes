/* ==========================================================================
   本機便箋手帳 — 圖片縮圖生成、Object URL 回收池與剪貼簿／拖曳提取
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig;
  const DOMAIN = root.KeepNotesDomain;

  class ImageUrlPool {
    constructor() {
      this.urls = new Map();
    }

    getOrCreate(key, blob) {
      if (!blob) return '';
      if (this.urls.has(key)) {
        return this.urls.get(key);
      }
      const url = URL.createObjectURL(blob);
      this.urls.set(key, url);
      return url;
    }

    revoke(key) {
      const url = this.urls.get(key);
      if (url) {
        URL.revokeObjectURL(url);
        this.urls.delete(key);
      }
    }

    revokeByPrefix(prefix) {
      for (const [key, url] of Array.from(this.urls.entries())) {
        if (key.startsWith(prefix)) {
          URL.revokeObjectURL(url);
          this.urls.delete(key);
        }
      }
    }

    revokeAll() {
      for (const url of this.urls.values()) {
        URL.revokeObjectURL(url);
      }
      this.urls.clear();
    }
  }

  function decodeImageElement(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('無法解碼圖片檔案，檔案可能已損毀或格式不受瀏覽器支援。'));
      };
      img.src = url;
    });
  }

  async function loadImageDimensionsAndThumb(blob) {
    const maxSide = CONFIG.IMAGE_LIMITS.thumbMaxSide;
    const quality = CONFIG.IMAGE_LIMITS.thumbQuality;

    // SVG 向量圖直接使用原檔作縮圖，保留清晰度並避免 Canvas 汙染
    if (blob.type === 'image/svg+xml') {
      try {
        const img = await decodeImageElement(blob);
        return {
          width: img.naturalWidth || 480,
          height: img.naturalHeight || 480,
          thumbBlob: blob
        };
      } catch {
        return { width: 480, height: 480, thumbBlob: blob };
      }
    }

    let source = null;
    let width = 0;
    let height = 0;
    let cleanup = null;

    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(blob);
        source = bmp;
        width = bmp.width;
        height = bmp.height;
        cleanup = () => bmp.close();
      } catch {
        // 交由 Image 元素回退解碼
      }
    }

    if (!source) {
      const img = await decodeImageElement(blob);
      source = img;
      width = img.naturalWidth || img.width || 0;
      height = img.naturalHeight || img.height || 0;
    }

    try {
      const longest = Math.max(width, height, 1);
      // 已經是小圖且檔案夠輕，直接沿用原檔避免二次壓縮失真
      if (longest <= maxSide && blob.size <= 140 * 1024) {
        return { width, height, thumbBlob: blob };
      }

      const scale = Math.min(1, maxSide / longest);
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return { width, height, thumbBlob: blob };
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, targetW, targetH);

      const thumbBlob = await new Promise((resolve) => {
        canvas.toBlob(
          (out) => {
            if (out && out.size > 0 && out.size < blob.size) {
              resolve(out);
            } else if (out && out.size > 0 && longest > maxSide) {
              resolve(out);
            } else {
              resolve(blob);
            }
          },
          'image/webp',
          quality
        );
      });

      // 部分環境不支援 webp 編碼會退回 png 且體積過大，再試 jpeg
      if (thumbBlob.type === 'image/png' && thumbBlob.size > 200 * 1024) {
        const jpegBlob = await new Promise((resolve) => {
          canvas.toBlob((out) => resolve(out || thumbBlob), 'image/jpeg', quality);
        });
        return { width, height, thumbBlob: jpegBlob };
      }

      return { width, height, thumbBlob };
    } finally {
      if (cleanup) cleanup();
    }
  }

  async function processImageBlob(blob, rawName, existingId) {
    if (!blob || !(blob instanceof Blob)) {
      throw new Error('無效的圖片資料');
    }
    const mime = blob.type && blob.type.startsWith(CONFIG.IMAGE_LIMITS.acceptedMimePrefix)
      ? blob.type
      : DOMAIN.getMimeFromFilename(rawName);
    if (!mime.startsWith(CONFIG.IMAGE_LIMITS.acceptedMimePrefix)) {
      throw new Error('僅支援圖片檔案（PNG / JPG / WebP / GIF 等）');
    }
    if (blob.size > CONFIG.IMAGE_LIMITS.maxFileBytes) {
      throw new Error(
        '圖片「' + (rawName || '未命名') + '」超過單張上限（' +
        DOMAIN.formatBytes(CONFIG.IMAGE_LIMITS.maxFileBytes) + '）'
      );
    }

    const now = Date.now();
    const id = existingId || DOMAIN.generateId('img');
    const ext = DOMAIN.getExtensionFromMime(mime);
    const name = rawName && rawName.trim()
      ? rawName.trim()
      : '截圖-' + DOMAIN.formatDateStampForFile(now) + '.' + ext;

    const { width, height, thumbBlob } = await loadImageDimensionsAndThumb(blob);

    const meta = {
      id,
      name,
      mime,
      size: blob.size,
      width,
      height,
      createdAt: now
    };
    const dbRecord = {
      id,
      name,
      mime,
      size: blob.size,
      width,
      height,
      createdAt: now,
      blob,
      thumbBlob
    };
    return { meta, dbRecord };
  }

  function extractImageFilesFromClipboard(clipboardEvent) {
    const dt = clipboardEvent && clipboardEvent.clipboardData;
    if (!dt) return [];
    const files = [];
    if (dt.items && dt.items.length > 0) {
      for (let i = 0; i < dt.items.length; i += 1) {
        const item = dt.items[i];
        if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    } else if (dt.files && dt.files.length > 0) {
      for (let i = 0; i < dt.files.length; i += 1) {
        const f = dt.files[i];
        if (f && f.type && f.type.startsWith('image/')) {
          files.push(f);
        }
      }
    }
    return files;
  }

  function extractImageFilesFromFileList(fileList) {
    const files = [];
    let ignoredCount = 0;
    const list = fileList ? Array.from(fileList) : [];
    for (const file of list) {
      const isImg =
        (file.type && file.type.startsWith('image/')) ||
        /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(file.name || '');
      if (isImg) {
        files.push(file);
      } else {
        ignoredCount += 1;
      }
    }
    return { files, ignoredCount };
  }

  root.KeepNotesImages = {
    ImageUrlPool,
    processImageBlob,
    extractImageFilesFromClipboard,
    extractImageFilesFromFileList
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
