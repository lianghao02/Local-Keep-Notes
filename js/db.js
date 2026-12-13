/* ==========================================================================
   本機便箋手帳 — IndexedDB 本機資料層（含受限環境記憶體安全降級與狀態回報）
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig;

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

    async saveNote(note) {
      if (this.mode === 'memory') {
        this.memNotes.set(note.id, note);
        await this.markDirty();
        return note;
      }
      await this._runTx([CONFIG.STORES.NOTES], 'readwrite', (tx) => {
        tx.objectStore(CONFIG.STORES.NOTES).put(note);
      });
      await this.markDirty();
      return note;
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

  root.KeepNotesDB = NotesDatabase;
})(typeof globalThis !== 'undefined' ? globalThis : window);
