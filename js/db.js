/* ==========================================================================
   本機便箋手帳 — IndexedDB 本機資料層（含受限環境記憶體安全降級與狀態回報）
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig || (typeof require === 'function' ? require('./config.js') : null);

  function checkNoteConflict(current, options) {
    if (!current) {
      if (options.requireExisting) {
        return { ok: false, conflict: 'deleted', current: null };
      }
      return null;
    }
    const isTrashed =
      typeof current.deletedAt === 'number' &&
      Number.isFinite(current.deletedAt) &&
      current.deletedAt > 0;
    if (!options.allowTrashed && isTrashed) {
      return { ok: false, conflict: 'trashed', current };
    }
    if (
      options.expectedUpdatedAt !== null &&
      options.expectedUpdatedAt !== undefined &&
      current.updatedAt !== options.expectedUpdatedAt
    ) {
      return { ok: false, conflict: 'stale', current };
    }
    return null;
  }

  function createConflictError(conflictResult) {
    const err = new Error('偵測到便箋版本衝突（' + conflictResult.conflict + '）');
    err.code = 'NOTE_CONFLICT';
    err.conflict = conflictResult.conflict;
    err.current = conflictResult.current;
    return err;
  }

  class NotesDatabase {
    constructor() {
      this.db = null;
      this.mode = 'indexeddb'; // 'indexeddb' | 'memory'
      this.fallbackReason = '';
      this.memNotes = new Map();
      this.memImages = new Map();
      this.memMeta = new Map();
    }

    async init() {
      if (typeof indexedDB === 'undefined') {
        this._enableMemoryFallback('目前瀏覽器不支援 IndexedDB');
        return this.getStatus();
      }

      try {
        this.db = await new Promise((resolve, reject) => {
          const req = indexedDB.open(CONFIG.DB_NAME, CONFIG.DB_VERSION);
          req.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(CONFIG.STORES.NOTES)) {
              db.createObjectStore(CONFIG.STORES.NOTES, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(CONFIG.STORES.IMAGES)) {
              db.createObjectStore(CONFIG.STORES.IMAGES, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(CONFIG.STORES.META)) {
              db.createObjectStore(CONFIG.STORES.META, { keyPath: 'key' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error || new Error('無法開啟本機資料庫'));
          req.onblocked = () => reject(new Error('本機資料庫遭到其他分頁鎖定'));
        });
        this.mode = 'indexeddb';
        this.fallbackReason = '';
      } catch (err) {
        this._enableMemoryFallback(err && err.message ? err.message : '本機資料庫存取受限');
      }

      return this.getStatus();
    }

    _enableMemoryFallback(reason) {
      this.db = null;
      this.mode = 'memory';
      this.fallbackReason = reason;
    }

    getStatus() {
      return {
        mode: this.mode,
        fallbackReason: this.fallbackReason,
        isFileProtocol: typeof location !== 'undefined' && location.protocol === 'file:'
      };
    }

    _runTx(storeNames, mode, executor) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeNames, mode);
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('本機資料庫交易失敗'));
        tx.onabort = () => reject(tx.error || new Error('本機資料庫交易中止'));
        try {
          executor(tx, (val) => {
            result = val;
          });
        } catch (err) {
          reject(err);
        }
      });
    }

    async getAllNotes() {
      if (this.mode === 'memory') {
        return Array.from(this.memNotes.values());
      }
      return this._runTx([CONFIG.STORES.NOTES], 'readonly', (tx, setResult) => {
        const req = tx.objectStore(CONFIG.STORES.NOTES).getAll();
        req.onsuccess = () => setResult(req.result || []);
      });
    }

    async getNote(noteId) {
      if (!noteId) return null;
      if (this.mode === 'memory') {
        return this.memNotes.get(noteId) || null;
      }
      return this._runTx([CONFIG.STORES.NOTES], 'readonly', (tx, setResult) => {
        const req = tx.objectStore(CONFIG.STORES.NOTES).get(noteId);
        req.onsuccess = () => setResult(req.result || null);
      });
    }

    async saveNote(note, options) {
      const opts = options && typeof options === 'object' ? options : null;
      const checkConflict = Boolean(opts && opts.checkConflict);

      if (this.mode === 'memory') {
        if (checkConflict) {
          const current = this.memNotes.get(note.id) || null;
          const conflict = checkNoteConflict(current, opts);
          if (conflict) {
            throw createConflictError(conflict);
          }
        }
        this.memNotes.set(note.id, note);
        await this.markDirty();
        return note;
      }

      if (checkConflict) {
        const outcome = await this._runTx(
          [CONFIG.STORES.NOTES, CONFIG.STORES.META],
          'readwrite',
          (tx, setResult) => {
            const noteStore = tx.objectStore(CONFIG.STORES.NOTES);
            const metaStore = tx.objectStore(CONFIG.STORES.META);
            const getReq = noteStore.get(note.id);
            getReq.onsuccess = () => {
              const current = getReq.result || null;
              const conflict = checkNoteConflict(current, opts);
              if (conflict) {
                setResult(conflict);
                return;
              }
              noteStore.put(note);
              const dirtyReq = metaStore.get('dirtyChanges');
              dirtyReq.onsuccess = () => {
                const count = Number(dirtyReq.result ? dirtyReq.result.value : 0) || 0;
                metaStore.put({ key: 'dirtyChanges', value: count + 1 });
                metaStore.put({ key: 'lastChangedAt', value: Date.now() });
                setResult({ ok: true, note });
              };
            };
          }
        );
        if (!outcome || !outcome.ok) {
          throw createConflictError(outcome || { ok: false, conflict: 'stale', current: null });
        }
        return note;
      }

      await this._runTx([CONFIG.STORES.NOTES], 'readwrite', (tx) => {
        tx.objectStore(CONFIG.STORES.NOTES).put(note);
      });
      await this.markDirty();
      return note;
    }

    async saveNoteConditional(note, options) {
      const opts = Object.assign({}, options && typeof options === 'object' ? options : {}, {
        checkConflict: true
      });
      try {
        const saved = await this.saveNote(note, opts);
        return { ok: true, note: saved };
      } catch (err) {
        if (err && err.code === 'NOTE_CONFLICT') {
          return {
            ok: false,
            conflict: err.conflict,
            current: err.current || null
          };
        }
        throw err;
      }
    }

    // 在同一筆交易讀取最新便箋、計算卡片操作、回寫差異並清理不再引用的圖。
    // plan 必須同步回傳 { put, remove }，回傳 null 表示操作對象已改變。
    async changeCards(plan) {
      const prepare = (notes) => {
        const changes = plan(notes);
        if (!changes) return null;
        const { put = [], remove = [] } = changes;
        const imageIds = new Set();
        if (remove.length) {
          const removedIds = new Set(remove.map(n => n.id));
          for (const n of remove) for (const img of n.images || []) imageIds.add(img.id);
          for (const n of notes) {
            if (!removedIds.has(n.id)) for (const img of n.images || []) imageIds.delete(img.id);
          }
        }
        return { put, remove, imageIds: [...imageIds] };
      };

      if (this.mode === 'memory') {
        const changes = prepare([...this.memNotes.values()]);
        if (!changes) return null;
        for (const n of changes.put) this.memNotes.set(n.id, n);
        for (const n of changes.remove) this.memNotes.delete(n.id);
        for (const id of changes.imageIds) this.memImages.delete(id);
        await this.markDirty();
        return changes;
      }

      const { NOTES, META, IMAGES } = CONFIG.STORES;
      return this._runTx([NOTES, META, IMAGES], 'readwrite', (tx, setResult) => {
        const store = tx.objectStore(NOTES);
        const meta = tx.objectStore(META);
        const request = store.getAll();
        request.onsuccess = () => {
          const changes = prepare(request.result);
          setResult(changes);
          if (!changes) return;
          for (const n of changes.put) store.put(n);
          for (const n of changes.remove) store.delete(n.id);
          for (const id of changes.imageIds) tx.objectStore(IMAGES).delete(id);
          const dirty = meta.get('dirtyChanges');
          dirty.onsuccess = () => {
            meta.put({ key: 'dirtyChanges', value: (Number(dirty.result?.value) || 0) + 1 });
            meta.put({ key: 'lastChangedAt', value: Date.now() });
          };
        };
      });
    }

    async saveNotesBatch(notes) {
      if (!Array.isArray(notes) || notes.length === 0) return;
      if (this.mode === 'memory') {
        for (const note of notes) {
          this.memNotes.set(note.id, note);
        }
        await this.markDirty();
        return;
      }
      await this._runTx([CONFIG.STORES.NOTES], 'readwrite', (tx) => {
        const store = tx.objectStore(CONFIG.STORES.NOTES);
        for (const note of notes) {
          store.put(note);
        }
      });
      await this.markDirty();
    }

    async deleteNote(noteId) {
      if (this.mode === 'memory') {
        this.memNotes.delete(noteId);
        await this.markDirty();
        return;
      }
      await this._runTx([CONFIG.STORES.NOTES], 'readwrite', (tx) => {
        tx.objectStore(CONFIG.STORES.NOTES).delete(noteId);
      });
      await this.markDirty();
    }

    async putImage(record) {
      if (this.mode === 'memory') {
        this.memImages.set(record.id, record);
        return record;
      }
      await this._runTx([CONFIG.STORES.IMAGES], 'readwrite', (tx) => {
        tx.objectStore(CONFIG.STORES.IMAGES).put(record);
      });
      return record;
    }

    async getImage(imageId) {
      if (this.mode === 'memory') {
        return this.memImages.get(imageId) || null;
      }
      return this._runTx([CONFIG.STORES.IMAGES], 'readonly', (tx, setResult) => {
        const req = tx.objectStore(CONFIG.STORES.IMAGES).get(imageId);
        req.onsuccess = () => setResult(req.result || null);
      });
    }

    async getAllImages() {
      if (this.mode === 'memory') {
        return Array.from(this.memImages.values());
      }
      return this._runTx([CONFIG.STORES.IMAGES], 'readonly', (tx, setResult) => {
        const req = tx.objectStore(CONFIG.STORES.IMAGES).getAll();
        req.onsuccess = () => setResult(req.result || []);
      });
    }

    async deleteImages(imageIds) {
      const ids = Array.isArray(imageIds) ? imageIds.filter(Boolean) : [];
      if (ids.length === 0) return;
      if (this.mode === 'memory') {
        for (const id of ids) this.memImages.delete(id);
        return;
      }
      await this._runTx([CONFIG.STORES.IMAGES], 'readwrite', (tx) => {
        const store = tx.objectStore(CONFIG.STORES.IMAGES);
        for (const id of ids) store.delete(id);
      });
    }

    async getMeta(key) {
      if (this.mode === 'memory') {
        return this.memMeta.has(key) ? this.memMeta.get(key) : null;
      }
      return this._runTx([CONFIG.STORES.META], 'readonly', (tx, setResult) => {
        const req = tx.objectStore(CONFIG.STORES.META).get(key);
        req.onsuccess = () => setResult(req.result ? req.result.value : null);
      });
    }

    async setMeta(key, value) {
      if (this.mode === 'memory') {
        this.memMeta.set(key, value);
        return;
      }
      await this._runTx([CONFIG.STORES.META], 'readwrite', (tx) => {
        tx.objectStore(CONFIG.STORES.META).put({ key, value });
      });
    }

    async markDirty() {
      const count = Number(await this.getMeta('dirtyChanges')) || 0;
      await this.setMeta('dirtyChanges', count + 1);
      await this.setMeta('lastChangedAt', Date.now());
    }

    async markBackedUp(nowMs) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      await this.setMeta('dirtyChanges', 0);
      await this.setMeta('lastBackupAt', ts);
    }

    async markBackedUpIfUnchanged(nowMs, expectedDirtyChanges, expectedLastChangedAt) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const expDirty = Number(expectedDirtyChanges) || 0;
      const expChanged = Number(expectedLastChangedAt) || 0;

      if (this.mode === 'memory') {
        const curDirty = Number(this.memMeta.get('dirtyChanges')) || 0;
        const curChanged = Number(this.memMeta.get('lastChangedAt')) || 0;
        this.memMeta.set('lastBackupAt', ts);
        if (curDirty === expDirty && curChanged === expChanged) {
          this.memMeta.set('dirtyChanges', 0);
          return { clearedDirty: true };
        }
        return { clearedDirty: false };
      }

      return this._runTx([CONFIG.STORES.META], 'readwrite', (tx, setResult) => {
        const store = tx.objectStore(CONFIG.STORES.META);
        const dirtyReq = store.get('dirtyChanges');
        dirtyReq.onsuccess = () => {
          const curDirty = Number(dirtyReq.result ? dirtyReq.result.value : 0) || 0;
          const changedReq = store.get('lastChangedAt');
          changedReq.onsuccess = () => {
            const curChanged = Number(changedReq.result ? changedReq.result.value : 0) || 0;
            store.put({ key: 'lastBackupAt', value: ts });
            if (curDirty === expDirty && curChanged === expChanged) {
              store.put({ key: 'dirtyChanges', value: 0 });
              setResult({ clearedDirty: true });
            } else {
              setResult({ clearedDirty: false });
            }
          };
        };
      });
    }

    async getBackupMeta() {
      const [dirtyChanges, lastBackupAt, lastChangedAt] = await Promise.all([
        this.getMeta('dirtyChanges'),
        this.getMeta('lastBackupAt'),
        this.getMeta('lastChangedAt')
      ]);
      return {
        dirtyChanges: Number(dirtyChanges) || 0,
        lastBackupAt: Number(lastBackupAt) || 0,
        lastChangedAt: Number(lastChangedAt) || 0
      };
    }

    async clearAll() {
      if (this.mode === 'memory') {
        this.memNotes.clear();
        this.memImages.clear();
        this.memMeta.clear();
        return;
      }
      await this._runTx(
        [CONFIG.STORES.NOTES, CONFIG.STORES.IMAGES, CONFIG.STORES.META],
        'readwrite',
        (tx) => {
          tx.objectStore(CONFIG.STORES.NOTES).clear();
          tx.objectStore(CONFIG.STORES.IMAGES).clear();
          tx.objectStore(CONFIG.STORES.META).clear();
        }
      );
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = NotesDatabase;
  }
  root.KeepNotesDB = NotesDatabase;
})(typeof globalThis !== 'undefined' ? globalThis : window);
