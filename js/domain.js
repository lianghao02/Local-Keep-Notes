/* ==========================================================================
   本機便箋手帳 — 純函式核心領域邏輯 (零 DOM 相依，供 UI 與 Node 測試共用)
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG =
    root.KeepNotesConfig ||
    (typeof require === 'function' ? require('./config.js') : null);

  const VALID_COLOR_IDS = new Set(
    (CONFIG ? CONFIG.NOTE_COLORS : []).map((c) => c.id)
  );
  const TAG_MAX_LEN = CONFIG ? CONFIG.TAG_LIMITS.maxLength : 24;
  const TAG_MAX_COUNT = CONFIG ? CONFIG.TAG_LIMITS.maxPerNote : 12;

  function generateId(prefix) {
    const tag = prefix || 'id';
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return tag + '_' + crypto.randomUUID().replace(/-/g, '');
    }
    const rand = Math.random().toString(36).slice(2, 10);
    return tag + '_' + Date.now().toString(36) + '_' + rand;
  }

  function normalizeColor(colorId) {
    const id = typeof colorId === 'string' ? colorId.trim() : '';
    return VALID_COLOR_IDS.has(id) ? id : 'paper';
  }

  function normalizeTag(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ');
    if (!cleaned) return '';
    return cleaned.slice(0, TAG_MAX_LEN);
  }

  function parseTagsInput(input) {
    const rawList = Array.isArray(input)
      ? input
      : typeof input === 'string'
        ? input.split(/[,，、\n]+/)
        : [];
    const seen = new Set();
    const result = [];
    for (const item of rawList) {
      const tag = normalizeTag(String(item || ''));
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(tag);
      if (result.length >= TAG_MAX_COUNT) break;
    }
    return result;
  }

  function normalizeImageMeta(img) {
    if (!img || typeof img !== 'object') return null;
    const id = typeof img.id === 'string' && img.id.trim() ? img.id.trim() : '';
    if (!id) return null;
    return {
      id,
      name: typeof img.name === 'string' && img.name.trim() ? img.name.trim() : '圖片.png',
      mime: typeof img.mime === 'string' && img.mime.startsWith('image/') ? img.mime : 'image/png',
      size: Number.isFinite(Number(img.size)) && Number(img.size) >= 0 ? Number(img.size) : 0,
      width: Number.isFinite(Number(img.width)) && Number(img.width) > 0 ? Math.round(Number(img.width)) : 0,
      height: Number.isFinite(Number(img.height)) && Number(img.height) > 0 ? Math.round(Number(img.height)) : 0,
      createdAt: Number.isFinite(Number(img.createdAt)) ? Number(img.createdAt) : Date.now()
    };
  }

  function normalizeChecklistItem(item) {
    if (!item || typeof item !== 'object') return null;
    const text = typeof item.text === 'string' ? item.text.replace(/\r?\n/g, ' ') : '';
    return {
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : generateId('chk'),
      text,
      done: Boolean(item.done)
    };
  }

  function textToChecklist(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const items = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let done = false;
      let cleaned = trimmed;
      if (/^(\[x\]|\[X\]|☑|✔|✓)\s*/.test(cleaned)) {
        done = true;
        cleaned = cleaned.replace(/^(\[x\]|\[X\]|☑|✔|✓)\s*/, '');
      } else if (/^(\[\s?\]|☐|[-*•])\s+/.test(cleaned)) {
        cleaned = cleaned.replace(/^(\[\s?\]|☐|[-*•])\s+/, '');
      }
      if (!cleaned) continue;
      items.push({
        id: generateId('chk'),
        text: cleaned,
        done
      });
    }
    return items;
  }

  function checklistToText(checklist) {
    const list = Array.isArray(checklist) ? checklist : [];
    return list
      .map((item) => {
        if (!item || typeof item.text !== 'string') return '';
        const text = item.text.trim();
        if (!text) return '';
        return (item.done ? '[x] ' : '[ ] ') + text;
      })
      .filter(Boolean)
      .join('\n');
  }

  function tokenizeTextWithUrls(text) {
    const src = String(text || '');
    if (!src) return [];
    const regex = /https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+/gi;
    const tokens = [];
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(src)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({ type: 'text', value: src.slice(lastIndex, match.index) });
      }
      let rawUrl = match[0];
      let trailing = '';
      // 剝除句尾常見中英文標點或成對收尾括號
      while (rawUrl.length > 8 && /[.,;:!?，。；：！？、）」』】\]>]+$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      if (rawUrl.endsWith(')') && (rawUrl.split('(').length < rawUrl.split(')').length)) {
        trailing = ')' + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      if (/^https?:\/\/.+/i.test(rawUrl)) {
        tokens.push({ type: 'url', value: rawUrl, href: rawUrl });
      } else {
        tokens.push({ type: 'text', value: rawUrl });
      }
      if (trailing) {
        tokens.push({ type: 'text', value: trailing });
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < src.length) {
      tokens.push({ type: 'text', value: src.slice(lastIndex) });
    }
    return tokens;
  }

  function createNoteRecord(input, nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const src = input && typeof input === 'object' ? input : {};
    const title = typeof src.title === 'string' ? src.title.trim() : '';
    const body = typeof src.body === 'string' ? src.body.replace(/\r\n/g, '\n').trimEnd() : '';
    const mode = src.mode === 'checklist' ? 'checklist' : 'text';
    const checklist = Array.isArray(src.checklist)
      ? src.checklist.map(normalizeChecklistItem).filter(Boolean)
      : [];
    const images = Array.isArray(src.images)
      ? src.images.map(normalizeImageMeta).filter(Boolean)
      : [];
    const createdAt = Number.isFinite(Number(src.createdAt)) && Number(src.createdAt) > 0
      ? Number(src.createdAt)
      : now;
    const updatedAt = Number.isFinite(Number(src.updatedAt)) && Number(src.updatedAt) > 0
      ? Number(src.updatedAt)
      : now;
    const sortOrder = src.sortOrder !== null && src.sortOrder !== undefined && Number.isFinite(Number(src.sortOrder))
      ? Number(src.sortOrder)
      : null;
    const deletedAt = src.deletedAt !== null && src.deletedAt !== undefined && Number.isFinite(Number(src.deletedAt)) && Number(src.deletedAt) > 0
      ? Number(src.deletedAt)
      : null;

    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('note'),
      title,
      body,
      mode,
      checklist,
      color: normalizeColor(src.color),
      pinned: Boolean(src.pinned),
      tags: parseTagsInput(src.tags),
      images,
      sortOrder,
      deletedAt,
      createdAt,
      updatedAt
    };
  }

  function isNoteEmpty(note) {
    if (!note || typeof note !== 'object') return true;
    const hasTitle = typeof note.title === 'string' && note.title.trim().length > 0;
    const hasBody = typeof note.body === 'string' && note.body.trim().length > 0;
    const hasChecklist = Array.isArray(note.checklist) &&
      note.checklist.some((item) => item && typeof item.text === 'string' && item.text.trim().length > 0);
    const hasImages = Array.isArray(note.images) && note.images.length > 0;
    return !hasTitle && !hasBody && !hasChecklist && !hasImages;
  }

  function isNoteTrashed(note) {
    return Boolean(note && typeof note.deletedAt === 'number' && Number.isFinite(note.deletedAt) && note.deletedAt > 0);
  }

  function firstMatch(text, query) {
    if (!text || !query || !query.trim()) return null;
    const lower = text.toLowerCase();
    let hit = null;
    for (const term of query.toLowerCase().trim().split(/\s+/)) {
      const index = lower.indexOf(term);
      if (index >= 0 && (!hit || index < hit.index)) hit = { index, length: term.length };
    }
    return hit;
  }

  function filterAndSortNotes(notes, criteria) {
    const list = Array.isArray(notes) ? notes : [];
    const filter = criteria && typeof criteria === 'object' ? criteria : {};
    const rawQuery = typeof filter.query === 'string' ? filter.query.trim().toLowerCase() : '';
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const targetTag = typeof filter.tag === 'string' && filter.tag.trim()
      ? filter.tag.trim().toLowerCase()
      : '';
    const targetColor = typeof filter.color === 'string' && filter.color.trim()
      ? filter.color.trim()
      : '';
    const onlyPinned = Boolean(filter.onlyPinned);
    const onlyWithImages = Boolean(filter.onlyWithImages);
    const onlyTrashed = Boolean(filter.onlyTrashed);

    const filtered = list.filter((note) => {
      if (filter.onlyPending && !(note?.mode === 'checklist' &&
        note.checklist?.some(item => !item.done && item.text.trim()))) return false;
      if (!note) return false;
      const trashed = isNoteTrashed(note);
      if (onlyTrashed) {
        if (!trashed) return false;
      } else {
        if (trashed) return false;
      }
      if (!onlyTrashed && onlyPinned && !note.pinned) return false;
      if (onlyWithImages && (!Array.isArray(note.images) || note.images.length === 0)) return false;
      if (targetColor && note.color !== targetColor) return false;
      if (targetTag) {
        const noteTags = Array.isArray(note.tags) ? note.tags : [];
        const hasTag = noteTags.some((t) => String(t).toLowerCase() === targetTag);
        if (!hasTag) return false;
      }
      if (tokens.length > 0) {
        const checklistText = Array.isArray(note.checklist)
          ? note.checklist.map((c) => (c && c.text) || '').join('\n')
          : '';
        const haystack = [
          note.title || '',
          note.body || '',
          checklistText,
          Array.isArray(note.tags) ? note.tags.join(' ') : ''
        ].join('\n').toLowerCase();
        for (const token of tokens) {
          if (!haystack.includes(token)) return false;
        }
      }
      return true;
    });

    if (onlyTrashed) {
      return filtered.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    }

    return filtered.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      if (filter.order === 'recent' && b.updatedAt !== a.updatedAt) {
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      }
      const hasOrderA = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder);
      const hasOrderB = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder);
      if (hasOrderA && hasOrderB && a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      if (hasOrderA !== hasOrderB) {
        return hasOrderA ? -1 : 1;
      }
      if ((b.updatedAt || 0) !== (a.updatedAt || 0)) {
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      }
      if ((b.createdAt || 0) !== (a.createdAt || 0)) {
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  function getNextTopSortOrder(notes, pinned) {
    const sameGroup = (Array.isArray(notes) ? notes : []).filter(
      (n) => n && !isNoteTrashed(n) && Boolean(n.pinned) === Boolean(pinned)
    );
    let minOrder = Infinity;
    for (const item of sameGroup) {
      if (typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder)) {
        if (item.sortOrder < minOrder) minOrder = item.sortOrder;
      }
    }
    return Number.isFinite(minOrder) ? minOrder - 1000 : 0;
  }

  function reorderNotesInGroup(allNotes, draggedId, targetId, insertAfter) {
    if (!draggedId || !targetId || draggedId === targetId) return null;
    const sorted = filterAndSortNotes(allNotes, {});
    const dragged = sorted.find((n) => n.id === draggedId);
    const target = sorted.find((n) => n.id === targetId);
    if (!dragged || !target) return null;
    // 僅允許同一區塊（同為已釘選或同為其他便箋）互相移動
    if (Boolean(dragged.pinned) !== Boolean(target.pinned)) return null;

    const groupPinned = Boolean(dragged.pinned);
    const group = sorted.filter((n) => Boolean(n.pinned) === groupPinned);
    const withoutDragged = group.filter((n) => n.id !== draggedId);
    const targetIdx = withoutDragged.findIndex((n) => n.id === targetId);
    if (targetIdx === -1) return null;

    const insertIdx = insertAfter ? targetIdx + 1 : targetIdx;
    withoutDragged.splice(insertIdx, 0, dragged);

    const changed = [];
    withoutDragged.forEach((note, index) => {
      const nextOrder = index * 1000;
      if (note.sortOrder !== nextOrder) {
        changed.push(Object.assign({}, note, { sortOrder: nextOrder }));
      }
    });
    return changed;
  }

  function collectTagStats(notes) {
    const map = new Map();
    const list = Array.isArray(notes) ? notes : [];
    for (const note of list) {
      if (!note || isNoteTrashed(note) || !Array.isArray(note.tags)) continue;
      for (const rawTag of note.tags) {
        const tag = normalizeTag(rawTag);
        if (!tag) continue;
        const key = tag.toLowerCase();
        const entry = map.get(key);
        if (entry) {
          entry.count += 1;
        } else {
          map.set(key, { name: tag, count: 1 });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
  }

  function validateBackupPayload(payload) {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: '備份檔內容不是有效的 JSON 物件。', notes: [], skippedInvalid: 0 };
    }
    if (!Array.isArray(payload.notes)) {
      return { ok: false, error: '備份檔缺少 notes 便箋陣列，請確認是否為本工具匯出的備份。', notes: [], skippedInvalid: 0 };
    }
    const maxSchema = CONFIG ? CONFIG.SCHEMA_VERSION : 1;
    if (payload.schemaVersion && Number(payload.schemaVersion) > maxSchema) {
      return {
        ok: false,
        error: '這份備份來自較新版本的本機便箋手帳（v' + payload.schemaVersion + '），目前版本無法直接讀取。',
        notes: [],
        skippedInvalid: 0
      };
    }

    const validNotes = [];
    const seenIds = new Set();
    let skippedInvalid = 0;

    for (const item of payload.notes) {
      if (!item || typeof item !== 'object') {
        skippedInvalid += 1;
        continue;
      }
      const normalized = createNoteRecord(item, Number(item.updatedAt) || Date.now());
      if (isNoteEmpty(normalized)) {
        skippedInvalid += 1;
        continue;
      }
      if (seenIds.has(normalized.id)) {
        skippedInvalid += 1;
        continue;
      }
      seenIds.add(normalized.id);
      validNotes.push(normalized);
    }

    return {
      ok: true,
      error: null,
      notes: validNotes,
      skippedInvalid,
      exportedAt: Number(payload.exportedAt) || null
    };
  }

  function planBackupMerge(existingNotes, incomingNotes) {
    const existingList = Array.isArray(existingNotes) ? existingNotes : [];
    const incomingList = Array.isArray(incomingNotes) ? incomingNotes : [];
    const existingMap = new Map(existingList.map((n) => [n.id, n]));

    const toAdd = [];
    const toUpdate = [];
    const toSkip = [];
    const mergedMap = new Map(existingMap);

    for (const incoming of incomingList) {
      const current = existingMap.get(incoming.id);
      if (!current) {
        toAdd.push(incoming);
        mergedMap.set(incoming.id, incoming);
      } else if ((incoming.updatedAt || 0) > (current.updatedAt || 0)) {
        toUpdate.push(incoming);
        mergedMap.set(incoming.id, incoming);
      } else {
        toSkip.push(incoming);
      }
    }

    const referencedImageIds = new Set();
    for (const note of [...toAdd, ...toUpdate]) {
      for (const img of note.images || []) {
        referencedImageIds.add(img.id);
      }
    }

    return {
      toAdd,
      toUpdate,
      toSkip,
      mergedNotes: filterAndSortNotes(Array.from(mergedMap.values()), {}),
      referencedImageIds: Array.from(referencedImageIds),
      summary: {
        incomingTotal: incomingList.length,
        addCount: toAdd.length,
        updateCount: toUpdate.length,
        skipCount: toSkip.length,
        imageCount: referencedImageIds.size
      }
    };
  }

  function getExtensionFromMime(mime) {
    const map = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/bmp': 'bmp',
      'image/svg+xml': 'svg',
      'image/avif': 'avif'
    };
    return map[String(mime || '').toLowerCase()] || 'png';
  }

  function getMimeFromFilename(name) {
    const lower = String(name || '').toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    if (lower.endsWith('.avif')) return 'image/avif';
    return 'image/png';
  }

  function formatBytes(bytes) {
    const val = Number(bytes) || 0;
    if (val < 1024) return val + ' B';
    if (val < 1024 * 1024) return (val / 1024).toFixed(1) + ' KB';
    return (val / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatTimestamp(ts, nowMs) {
    const time = Number(ts);
    if (!Number.isFinite(time) || time <= 0) return '';
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const diffSec = Math.floor((now - time) / 1000);
    if (diffSec >= 0 && diffSec < 60) return '剛剛';
    if (diffSec >= 60 && diffSec < 3600) return Math.floor(diffSec / 60) + ' 分鐘前';

    const d = new Date(time);
    const cur = new Date(now);
    const pad = (n) => String(n).padStart(2, '0');
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    const sameYear = d.getFullYear() === cur.getFullYear();
    const sameDay = sameYear && d.getMonth() === cur.getMonth() && d.getDate() === cur.getDate();
    if (sameDay) return '今天 ' + hm;
    if (sameYear) return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + hm;
  }

  function formatDateStampForFile(nowMs) {
    const d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getFullYear() +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      '-' +
      pad(d.getHours()) +
      pad(d.getMinutes())
    );
  }

  const API = {
    generateId,
    normalizeColor,
    normalizeTag,
    parseTagsInput,
    normalizeImageMeta,
    normalizeChecklistItem,
    textToChecklist,
    checklistToText,
    tokenizeTextWithUrls,
    createNoteRecord,
    isNoteEmpty,
    isNoteTrashed,
    firstMatch,
    filterAndSortNotes,
    getNextTopSortOrder,
    reorderNotesInGroup,
    collectTagStats,
    validateBackupPayload,
    planBackupMerge,
    getExtensionFromMime,
    getMimeFromFilename,
    formatBytes,
    formatTimestamp,
    formatDateStampForFile
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  root.KeepNotesDomain = API;
})(typeof globalThis !== 'undefined' ? globalThis : window);
