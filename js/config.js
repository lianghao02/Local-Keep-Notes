/* ==========================================================================
   本機便箋手帳 — 集中設定檔 (Config-First)
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = Object.freeze({
    APP_ID: 'LocalKeepNotes',
    APP_NAME: '本機便箋手帳',
    APP_VERSION: '1.3.3',
    SCHEMA_VERSION: 1,

    DB_NAME: 'LocalKeepNotesDB',
    DB_VERSION: 1,
    STORES: Object.freeze({
      NOTES: 'notes',
      IMAGES: 'images',
      META: 'meta'
    }),

    NOTE_COLORS: Object.freeze([
      Object.freeze({ id: 'paper', label: '紙白', hex: '#FFFDF7' }),
      Object.freeze({ id: 'butter', label: '鵝黃', hex: '#FEF6D5' }),
      Object.freeze({ id: 'apricot', label: '淺杏', hex: '#FCE9D6' }),
      Object.freeze({ id: 'sage', label: '鼠尾草綠', hex: '#E7F3EA' }),
      Object.freeze({ id: 'mist', label: '霧藍', hex: '#E7F0FA' }),
      Object.freeze({ id: 'lavender', label: '淺薰衣草', hex: '#F0E9FA' }),
      Object.freeze({ id: 'rose', label: '淺玫瑰', hex: '#FCE8EC' })
    ]),

    IMAGE_LIMITS: Object.freeze({
      maxFileBytes: 25 * 1024 * 1024, // 單張最大 25 MB
      maxImagesPerNote: 24,
      thumbMaxSide: 480,
      thumbQuality: 0.82,
      acceptedMimePrefix: 'image/'
    }),

    TAG_LIMITS: Object.freeze({
      maxLength: 24,
      maxPerNote: 12
    }),

    BACKUP_LIMITS: Object.freeze({
      maxZipFiles: 1000,
      maxUncompressedBytes: 500 * 1024 * 1024 // 500 MB 上限防 ZIP 炸彈
    }),

    LIGHTBOX: Object.freeze({
      minZoom: 0.25,
      maxZoom: 5.0,
      zoomStep: 0.25
    })
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CONFIG;
  }
  root.KeepNotesConfig = CONFIG;
})(typeof globalThis !== 'undefined' ? globalThis : window);
