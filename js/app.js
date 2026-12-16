/* ==========================================================================
   本機便箋手帳 — 主互動控制器
   特色：零行內 on* 事件委派、安全 DOM 渲染、Ctrl+V 貼圖、拖曳多圖、ZIP 驗證預覽合併
   ========================================================================== */
(function (root) {
  'use strict';

  const CONFIG = root.KeepNotesConfig;
  const DOMAIN = root.KeepNotesDomain;
  const DBClass = root.KeepNotesDB;
  const IMAGES = root.KeepNotesImages;
  const BACKUP = root.KeepNotesBackup;
  const FOLDER_SYNC = root.KeepNotesFolderSync;
  const TELEGRAM = root.KeepNotesTelegram;
  const LightboxClass = root.KeepNotesLightbox;

  function $(id) {
    return document.getElementById(id);
  }

  const state = {
    db: new DBClass(),
    dbStatus: null,
    backupMeta: { dirtyChanges: 0, lastBackupAt: 0, lastChangedAt: 0 },
    notes: [],
    filters: {
      query: '',
      mode: 'all',
      order: 'manual',
      tag: '',
      color: ''
    },
    composer: {
      expanded: false,
      mode: 'text', // 'text' | 'checklist'
      checklist: [],
      color: 'paper',
      pinned: false,
      tags: [],
      images: [], // Array<{ meta, dbRecord, previewUrl, savedInDb }>
      removedImageIds: [],
      draftNoteId: null,
      savedVersion: null,
      draftCreatedAt: null,
      draftSortOrder: null,
      autoSaveTimer: null,
      isSaving: false,
      pendingSave: false,
      activeSavePromise: null,
      pendingImageTasks: new Set(),
      isComposing: false
    },
    editor: {
      noteId: null,
      mode: 'text',
      checklist: [],
      color: 'paper',
      pinned: false,
      tags: [],
      images: [], // Array<{ meta, dbRecord?, previewUrl, savedInDb }>
      removedImageIds: [],
      autoSaveTimer: null,
      isSaving: false,
      pendingSave: false,
      activeSavePromise: null,
      pendingForceOverwrite: false,
      pendingImageTasks: new Set(),
      baseUpdatedAt: null,
      baseCreatedAt: null,
      basePinned: false,
      baseSortOrder: null,
      baseSnapshot: '',
      hasConflict: false,
      conflictState: null,
      isComposing: false
    },
    pendingImport: null,
    pendingTelegramNoteId: null,
    isExporting: false,
    dragDepth: 0,
    draggingNoteId: null,
    draggingNotePinned: null,
    permDeleteConfirmId: null,
    permDeleteConfirmTimer: null,
    emptyTrashConfirmTimer: null,
    emptyTrashConfirmSnapshot: null,
    folderSync: {
      supported: false,
      unsupportedReason: '',
      persistSupported: false,
      persisted: false,
      handle: null,
      folderName: '',
      preset: 'default',
      syncTelegram: false,
      status: 'unlinked', // 'unlinked' | 'needs_permission' | 'syncing' | 'synced' | 'error'
      initialSynced: false,
      lastSyncedAt: 0,
      lastError: '',
      bannerDismissed: false,
      timer: null,
      activePromise: null,
      pendingWrite: false
    }
  };

  const cardThumbPool = new IMAGES.ImageUrlPool();
  const draftThumbPool = new IMAGES.ImageUrlPool();
  const splitMediaQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 960px)')
    : null;
  let lightbox = null;
  let cardRenderSeq = 0;
  let editorOpenSeq = 0;
  let lastFocusBeforeEditor = null;

  /* ------------------------------------------------------------------------
     輕量白話 Toast 通知（支援 5 秒復原動作按鈕）與安全網址渲染
     ------------------------------------------------------------------------ */
  function showToast(message, type, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const duration = Number(opts.durationMs) > 0 ? Number(opts.durationMs) : 3400;
    const container = $('toastContainer');
    while (container.children.length >= 2) {
      const oldest = container.firstElementChild;
      if (!oldest) break;
      oldest.remove();
    }
    const div = document.createElement('div');
    div.className = 'toast' + (type ? ' toast-' + type : '');

    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    div.appendChild(textSpan);

    let timer = null;
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-undo-btn';
      btn.setAttribute('data-testid', 'toast-undo-btn');
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', () => {
        if (timer) clearTimeout(timer);
        div.remove();
        opts.onAction();
      });
      div.appendChild(btn);
    }

    container.appendChild(div);
    timer = setTimeout(() => {
      div.remove();
    }, duration);
  }

  function appendSearchText(parent, value) {
    const hit = DOMAIN.firstMatch(value, state.filters.query);
    if (!hit) {
      parent.append(value);
      return;
    }
    const mark = document.createElement('mark');
    mark.textContent = value.slice(hit.index, hit.index + hit.length);
    parent.append(value.slice(0, hit.index), mark, value.slice(hit.index + hit.length));
  }

  // 僅裁切預覽文字，保留網址的完整連結。
  function appendLinkedText(parentEl, text) {
    const hit = DOMAIN.firstMatch(text, state.filters.query);
    const start = hit ? Math.max(0, hit.index - 16) : 0;
    let offset = 0;
    if (start) parentEl.append('…');
    for (const token of DOMAIN.tokenizeTextWithUrls(text)) {
      const skip = Math.max(0, start - offset);
      offset += token.value.length;
      if (offset <= start) continue;
      const value = token.value.slice(skip);
      if (token.type === 'url') {
        const a = document.createElement('a');
        a.className = 'note-link';
        a.href = token.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        appendSearchText(a, value);
        parentEl.appendChild(a);
      } else {
        appendSearchText(parentEl, hit ? value.replace(/\s+/g, ' ') : value);
      }
    }
  }

  /* ------------------------------------------------------------------------
     待辦清單編輯元件（底部新增與編輯彈窗共用）
     ------------------------------------------------------------------------ */
  function renderChecklistEditor(items, listEl, draftObj, onAutoSave, focusIndex) {
    listEl.textContent = '';
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'checklist-item' + (item.done ? ' is-done' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'checklist-checkbox';
      cb.checked = Boolean(item.done);
      cb.setAttribute('aria-label', '勾選待辦項目');
      cb.addEventListener('change', () => {
        item.done = cb.checked;
        row.classList.toggle('is-done', item.done);
        onAutoSave(true);
      });

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'checklist-text-input';
      input.value = item.text || '';
      input.placeholder = '輸入待辦事項…（按 Enter 新增下一項）';
      input.setAttribute('aria-label', '待辦事項內容');
      input.addEventListener('compositionstart', () => { draftObj.isComposing = true; });
      input.addEventListener('compositionend', () => {
        draftObj.isComposing = false;
        item.text = input.value;
        onAutoSave(false);
      });
      input.addEventListener('input', () => {
        item.text = input.value;
        onAutoSave(false);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !draftObj.isComposing) {
          event.preventDefault();
          items.splice(idx + 1, 0, { id: DOMAIN.generateId('chk'), text: '', done: false });
          renderChecklistEditor(items, listEl, draftObj, onAutoSave, idx + 1);
          onAutoSave(true);
        } else if (event.key === 'Backspace' && !input.value && items.length > 1) {
          event.preventDefault();
          items.splice(idx, 1);
          renderChecklistEditor(items, listEl, draftObj, onAutoSave, Math.max(0, idx - 1));
          onAutoSave(true);
        }
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'checklist-remove-btn';
      rmBtn.setAttribute('aria-label', '移除此待辦項目');
      rmBtn.textContent = '✕';
      rmBtn.addEventListener('click', () => {
        items.splice(idx, 1);
        if (items.length === 0) {
          items.push({ id: DOMAIN.generateId('chk'), text: '', done: false });
        }
        renderChecklistEditor(items, listEl, draftObj, onAutoSave);
        onAutoSave(true);
      });

      row.appendChild(cb);
      row.appendChild(input);
      row.appendChild(rmBtn);
      listEl.appendChild(row);

      if (focusIndex === idx) {
        setTimeout(() => input.focus(), 0);
      }
    });
  }

  function toggleDraftChecklistMode(target) {
    const isEditor = target === 'editor';
    const draft = isEditor ? state.editor : state.composer;
    const bodyEl = $(isEditor ? 'editorBodyInput' : 'composerBodyInput');

    if (!isEditor && !state.composer.expanded) {
      setComposerExpanded(true);
    }

    if (draft.mode === 'text') {
      const converted = DOMAIN.textToChecklist(bodyEl.value);
      draft.checklist = converted.length > 0
        ? converted
        : [{ id: DOMAIN.generateId('chk'), text: '', done: false }];
      draft.mode = 'checklist';
      if (isEditor) {
        renderEditorDraftUI(draft.checklist.length - 1);
        scheduleEditorAutoSave(true);
      } else {
        renderComposerDraftUI(draft.checklist.length - 1);
        scheduleComposerAutoSave(true);
      }
    } else {
      bodyEl.value = DOMAIN.checklistToText(draft.checklist);
      draft.checklist = [];
      draft.mode = 'text';
      if (isEditor) {
        renderEditorDraftUI();
        autoResizeEditorBody();
        scheduleEditorAutoSave(true);
      } else {
        renderComposerDraftUI();
        scheduleComposerAutoSave(true);
      }
      bodyEl.focus();
    }
  }

  /* ------------------------------------------------------------------------
     色票選擇器渲染（新增／編輯／篩選共用）
     ------------------------------------------------------------------------ */
  function renderColorPicker(container, selectedColor, onSelect) {
    container.textContent = '';
    for (const color of CONFIG.NOTE_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch';
      btn.setAttribute('data-note-color', color.id);
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(selectedColor === color.id));
      btn.setAttribute('aria-label', '紙色：' + color.label);
      btn.title = color.label;
      btn.addEventListener('click', () => onSelect(color.id));
      container.appendChild(btn);
    }
  }

  function renderColorFilterList() {
    const container = $('colorFilterList');
    container.textContent = '';
    for (const color of CONFIG.NOTE_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch filter-color-dot' + (state.filters.color === color.id ? ' is-active' : '');
      btn.setAttribute('data-note-color', color.id);
      btn.setAttribute('data-filter-color', color.id);
      btn.setAttribute('aria-pressed', String(state.filters.color === color.id));
      btn.setAttribute('aria-label', '篩選紙色：' + color.label);
      btn.title = '篩選「' + color.label + '」紙色';
      container.appendChild(btn);
    }
  }

  /* ------------------------------------------------------------------------
     狀態膠囊更新（本機狀態與未備份提醒）
     ------------------------------------------------------------------------ */
  function renderStorageStatus() {
    const badge = $('storageStatusBadge');
    const backupHint = $('manualBackupMetaHint');
    const fsState = state.folderSync;
    const dirty = state.backupMeta.dirtyChanges || 0;

    if (backupHint) {
      if (state.backupMeta.lastBackupAt) {
        backupHint.textContent = '上次備份：' + DOMAIN.formatTimestamp(state.backupMeta.lastBackupAt);
      } else if (dirty > 0 && state.notes.length > 0) {
        backupHint.textContent = '目前有未手動備份的變更';
      } else {
        backupHint.textContent = '尚未手動匯出 ZIP';
      }
    }

    if (!badge) return;
    badge.className = 'status-indicator';

    if (state.dbStatus && state.dbStatus.mode === 'memory') {
      badge.classList.add('status-danger');
      badge.textContent = '暫存，請備份';
      badge.title = '瀏覽器限制 IndexedDB（' + state.dbStatus.fallbackReason + '），關閉分頁前請務必至「⚙ 設定」匯出 ZIP 備份。';
      return;
    }

    if (fsState.status === 'syncing') {
      badge.classList.add('status-warn');
      badge.textContent = '同步硬碟中…';
      badge.title = '正在將最新便箋寫入本機資料夾「' + (fsState.folderName || '') + '」。';
      return;
    }

    if (fsState.status === 'error') {
      badge.classList.add('status-danger');
      badge.textContent = '硬碟同步異常';
      badge.title = (fsState.lastError || '本機資料夾寫入失敗') + '（請至「⚙ 設定」重新連結或檢查）';
      return;
    }

    if (fsState.status === 'needs_permission' && fsState.folderName) {
      badge.classList.add('status-warn');
      badge.textContent = '待恢復同步';
      badge.title = '上次同步資料夾「' + fsState.folderName + '」待恢復授權，可至「⚙ 設定」或上方橫幅恢復同步。';
      return;
    }

    if (fsState.status === 'synced' && fsState.initialSynced) {
      badge.classList.add('status-ok');
      if (fsState.folderName) {
        const shortName = fsState.folderName.length > 8 ? fsState.folderName.slice(0, 8) + '…' : fsState.folderName;
        badge.textContent = '已同步：' + shortName;
      } else {
        badge.textContent = '已同步硬碟';
      }
      badge.title =
        '已同步至本機資料夾「' + (fsState.folderName || '') + '」' +
        (fsState.lastSyncedAt ? '（' + DOMAIN.formatTimestamp(fsState.lastSyncedAt) + '）' : '');
      return;
    }

    if (dirty > 0 && state.notes.length > 0) {
      badge.classList.add('status-warn');
      badge.textContent = '本機已存・待備份';
      badge.title = '所有變更已自動寫入本機瀏覽器資料庫，建議至「⚙ 設定」連結本機資料夾或匯出 ZIP 備份。';
      return;
    }

    badge.classList.add('status-ok');
    if (state.backupMeta.lastBackupAt) {
      badge.textContent = '本機已備份';
      badge.title = '上次備份時間：' + DOMAIN.formatTimestamp(state.backupMeta.lastBackupAt);
    } else {
      badge.textContent = '本機已就緒';
      badge.title = fsState.persisted
        ? '已啟用瀏覽器持久儲存保護；可至「⚙ 設定」另連結本機資料夾雙重備援。'
        : '所有便箋與圖片僅存放於這台裝置的瀏覽器本機資料庫。';
    }
  }

  /* ------------------------------------------------------------------------
     標籤膠囊與既有標籤快速建議（新增與編輯共用）
     ------------------------------------------------------------------------ */
  function renderDraftTags(tags, listEl, suggestionsEl, onRemove, onAdd) {
    listEl.textContent = '';
    for (const tag of tags) {
      const pill = document.createElement('span');
      pill.className = 'tag-pill';
      const label = document.createElement('span');
      label.textContent = '#' + tag;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'tag-pill-remove';
      removeBtn.setAttribute('aria-label', '移除標籤 ' + tag);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => onRemove(tag));
      pill.appendChild(label);
      pill.appendChild(removeBtn);
      listEl.appendChild(pill);
    }

    const existingStats = DOMAIN.collectTagStats(state.notes);
    const currentSet = new Set(tags.map((t) => t.toLowerCase()));
    const available = existingStats.filter((item) => !currentSet.has(item.name.toLowerCase())).slice(0, 8);

    suggestionsEl.textContent = '';
    if (available.length === 0) {
      suggestionsEl.classList.add('hidden');
      return;
    }

    suggestionsEl.classList.remove('hidden');
    const hint = document.createElement('span');
    hint.className = 'tag-suggest-label';
    hint.textContent = '常用標籤：';
    suggestionsEl.appendChild(hint);

    for (const item of available) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-suggest-btn';
      btn.textContent = '+ ' + item.name;
      btn.addEventListener('click', () => onAdd(item.name));
      suggestionsEl.appendChild(btn);
    }
  }

  function appendTagsToArray(targetArray, rawInput) {
    const parsed = DOMAIN.parseTagsInput([...targetArray, ...DOMAIN.parseTagsInput(rawInput)]);
    targetArray.length = 0;
    for (const t of parsed) targetArray.push(t);
  }

  /* ------------------------------------------------------------------------
     草稿縮圖列表渲染（新增與編輯共用）
     ------------------------------------------------------------------------ */
  function renderDraftImages(images, containerEl, onPreview, onRemove) {
    containerEl.textContent = '';
    if (!images || images.length === 0) {
      containerEl.classList.add('hidden');
      return;
    }
    containerEl.classList.remove('hidden');

    images.forEach((entry, idx) => {
      const item = document.createElement('div');
      item.className = 'draft-thumb-item';

      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.className = 'draft-thumb-btn';
      thumbBtn.setAttribute('aria-label', '點開預覽圖片 ' + entry.meta.name);
      thumbBtn.title = '點開大圖預覽：' + entry.meta.name;
      thumbBtn.addEventListener('click', () => onPreview(idx));

      const img = document.createElement('img');
      img.className = 'draft-thumb-img';
      img.alt = entry.meta.name;
      img.draggable = false;
      if (entry.previewUrl) {
        img.src = entry.previewUrl;
      }
      thumbBtn.appendChild(img);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'draft-thumb-remove';
      removeBtn.setAttribute('aria-label', '移除圖片 ' + entry.meta.name);
      removeBtn.title = '移除圖片';
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        onRemove(idx);
      });

      item.appendChild(thumbBtn);
      item.appendChild(removeBtn);
      containerEl.appendChild(item);
    });
  }

  /* ------------------------------------------------------------------------
     快速新增便箋（Composer）
     ------------------------------------------------------------------------ */
  function setAutoSaveStatus(elId, text, mode) {
    const el = $(elId);
    if (!el) return;
    el.textContent = text;
    el.className = 'autosave-status' + (mode ? ' is-' + mode : '');
  }

  function setRetryButtonVisible(btnId, visible) {
    const btn = $(btnId);
    if (!btn) return;
    btn.classList.toggle('hidden', !visible);
  }

  function serializeNoteContentSnapshot(data) {
    const mode = data && data.mode === 'checklist' ? 'checklist' : 'text';
    const checklist = mode === 'checklist'
      ? (Array.isArray(data.checklist) ? data.checklist : [])
          .filter((item) => item && typeof item.text === 'string' && item.text.trim())
          .map((item) => ({
            id: item.id || '',
            text: item.text.replace(/\r?\n/g, ' '),
            done: Boolean(item.done)
          }))
      : [];
    return JSON.stringify({
      title: typeof data.title === 'string' ? data.title.trim() : '',
      body: mode === 'checklist'
        ? ''
        : (typeof data.body === 'string' ? data.body.replace(/\r?\n/g, '\n').trimEnd() : ''),
      mode,
      checklist,
      color: DOMAIN.normalizeColor(data.color),
      pinned: Boolean(data.pinned),
      tags: DOMAIN.parseTagsInput(data.tags),
      images: (Array.isArray(data.images) ? data.images : []).map((img) => img.id)
    });
  }

  async function waitForPendingImages(target) {
    const draft = target === 'editor' ? state.editor : state.composer;
    while (draft.pendingImageTasks.size > 0) {
      await Promise.allSettled(Array.from(draft.pendingImageTasks));
    }
  }

  function setComposerExpanded(expanded) {
    state.composer.expanded = Boolean(expanded);
    const card = $('quickComposer');
    card.setAttribute('data-expanded', String(state.composer.expanded));
    if (state.composer.expanded) {
      renderComposerDraftUI();
    }
  }

  function renderComposerDraftUI(focusCheckIndex) {
    const card = $('quickComposer');
    card.setAttribute('data-note-color', state.composer.color);
    $('composerPinBtn').setAttribute('aria-pressed', String(state.composer.pinned));

    const isChecklist = state.composer.mode === 'checklist';
    $('composerChecklistToggleBtn').setAttribute('aria-pressed', String(isChecklist));
    $('composerBodyInput').classList.toggle('hidden', isChecklist && state.composer.expanded);
    $('composerChecklistWrap').classList.toggle('hidden', !isChecklist || !state.composer.expanded);
    if (isChecklist && state.composer.expanded) {
      renderChecklistEditor(
        state.composer.checklist,
        $('composerChecklistList'),
        state.composer,
        scheduleComposerAutoSave,
        focusCheckIndex
      );
    }

    renderColorPicker($('composerColorPicker'), state.composer.color, (colorId) => {
      state.composer.color = colorId;
      renderComposerDraftUI();
      scheduleComposerAutoSave(true);
    });

    renderDraftTags(
      state.composer.tags,
      $('composerTagsList'),
      $('composerTagSuggestions'),
      (tagToRemove) => {
        state.composer.tags = state.composer.tags.filter((t) => t !== tagToRemove);
        renderComposerDraftUI();
        scheduleComposerAutoSave(true);
      },
      (tagToAdd) => {
        appendTagsToArray(state.composer.tags, tagToAdd);
        renderComposerDraftUI();
        scheduleComposerAutoSave(true);
      }
    );

    renderDraftImages(
      state.composer.images,
      $('composerImages'),
      (idx) => {
        const metas = state.composer.images.map((item) => item.meta);
        const byId = new Map(state.composer.images.map((item) => [item.meta.id, item.dbRecord]));
        lightbox.open(metas, idx, async (meta) => byId.get(meta.id) || (await state.db.getImage(meta.id)));
      },
      (idx) => {
        const removed = state.composer.images.splice(idx, 1)[0];
        if (removed) {
          draftThumbPool.revoke('composer:' + removed.meta.id);
          if (removed.savedInDb) {
            state.composer.removedImageIds.push(removed.meta.id);
          }
        }
        renderComposerDraftUI();
        scheduleComposerAutoSave(true);
      }
    );
  }

  function resetComposer(collapse) {
    if (state.composer.autoSaveTimer) {
      clearTimeout(state.composer.autoSaveTimer);
      state.composer.autoSaveTimer = null;
    }
    $('composerTitleInput').value = '';
    $('composerBodyInput').value = '';
    $('composerTagInput').value = '';
    state.composer.mode = 'text';
    state.composer.checklist = [];
    state.composer.color = 'paper';
    state.composer.pinned = false;
    state.composer.tags = [];
    state.composer.removedImageIds = [];
    state.composer.draftNoteId = null;
    state.composer.savedVersion = null;
    state.composer.draftCreatedAt = null;
    state.composer.draftSortOrder = null;
    state.composer.pendingSave = false;
    for (const img of state.composer.images) {
      draftThumbPool.revoke('composer:' + img.meta.id);
    }
    state.composer.images = [];
    setRetryButtonVisible('composerRetrySaveBtn', false);
    setAutoSaveStatus('composerAutoSaveStatus', '輸入或貼圖會自動儲存', '');
    renderComposerDraftUI();
    if (collapse) {
      setComposerExpanded(false);
    }
  }

  async function addFilesToDraft(files, target) {
    const isEditor = target === 'editor';
    const draft = isEditor ? state.editor : state.composer;
    const targetImages = draft.images;
    const prefix = isEditor ? 'editor:' : 'composer:';

    const { files: imageFiles, ignoredCount } = IMAGES.extractImageFilesFromFileList(files);
    if (ignoredCount > 0) {
      showToast('已略過 ' + ignoredCount + ' 個非圖片檔案', 'error');
    }
    if (imageFiles.length === 0) return;

    if (!isEditor && !state.composer.expanded) {
      setComposerExpanded(true);
    }

    const decodeTask = (async () => {
      let addedCount = 0;
      for (const file of imageFiles) {
        if (targetImages.length >= CONFIG.IMAGE_LIMITS.maxImagesPerNote) {
          showToast('單張便箋最多附加 ' + CONFIG.IMAGE_LIMITS.maxImagesPerNote + ' 張圖片', 'error');
          break;
        }
        try {
          const processed = await IMAGES.processImageBlob(file, file.name);
          const previewUrl = draftThumbPool.getOrCreate(
            prefix + processed.meta.id,
            processed.dbRecord.thumbBlob || processed.dbRecord.blob
          );
          targetImages.push({
            meta: processed.meta,
            dbRecord: processed.dbRecord,
            previewUrl,
            savedInDb: false
          });
          addedCount += 1;
        } catch (err) {
          showToast(err && err.message ? err.message : '圖片處理失敗', 'error');
        }
      }
      if (addedCount > 0) {
        if (isEditor) {
          renderEditorDraftUI();
        } else {
          renderComposerDraftUI();
        }
      }
      return addedCount;
    })();

    draft.pendingImageTasks.add(decodeTask);
    let added = 0;
    try {
      added = await decodeTask;
    } finally {
      draft.pendingImageTasks.delete(decodeTask);
    }

    if (added > 0) {
      const saveRes = isEditor
        ? await flushEditorAutoSave(false)
        : await flushComposerAutoSave(false);
      if (saveRes && saveRes.ok) {
        showToast('已加入 ' + added + ' 張圖片並自動儲存', 'success');
      } else if (saveRes && saveRes.reason === 'conflict') {
        showToast('已加入 ' + added + ' 張圖片預覽，請先處理編輯衝突後儲存', 'error');
      } else {
        showToast('已加入 ' + added + ' 張圖片預覽，但本機儲存失敗，請點重試', 'error');
      }
    }
  }

  function scheduleComposerAutoSave(immediate) {
    if (state.composer.autoSaveTimer) {
      clearTimeout(state.composer.autoSaveTimer);
      state.composer.autoSaveTimer = null;
    }
    if (immediate) {
      flushComposerAutoSave(false);
      return;
    }
    if (state.composer.isComposing) return;
    setAutoSaveStatus('composerAutoSaveStatus', '自動儲存中…', 'saving');
    state.composer.autoSaveTimer = setTimeout(() => {
      state.composer.autoSaveTimer = null;
      flushComposerAutoSave(false);
    }, 450);
  }

  async function executeComposerSaveOnce() {
    const title = $('composerTitleInput').value;
    const isChecklist = state.composer.mode === 'checklist';
    const body = isChecklist ? '' : $('composerBodyInput').value;
    const checklist = isChecklist
      ? state.composer.checklist.filter((item) => item && item.text.trim())
      : [];
    const hasContent = Boolean(
      title.trim() ||
      body.trim() ||
      checklist.length > 0 ||
      state.composer.images.length > 0
    );

    // 若使用者把剛自動建好的便箋全部清光，自動撤回空便箋不留垃圾
    if (!hasContent) {
      if (state.composer.draftNoteId) {
        const oldId = state.composer.draftNoteId;
        try {
          const changes = await state.db.changeCards(notes => {
            const draft = notes.find(n => n.id === oldId);
            return draft && !DOMAIN.isNoteTrashed(draft) && draft.updatedAt === state.composer.savedVersion
              ? { remove: [draft] } : null;
          });
          if (changes) for (const id of changes.imageIds) cardThumbPool.revoke('card:' + id);
          state.composer.savedVersion = null;
          state.composer.draftNoteId = null;
          state.composer.draftCreatedAt = null;
          state.composer.draftSortOrder = null;
          await reloadNotesAndRender(true);
        } catch (err) {
          setRetryButtonVisible('composerRetrySaveBtn', true);
          setAutoSaveStatus('composerAutoSaveStatus', '撤回草稿失敗，請重試', 'error');
          return { ok: false, reason: 'error', error: err };
        }
      }
      setRetryButtonVisible('composerRetrySaveBtn', false);
      setAutoSaveStatus('composerAutoSaveStatus', '輸入或貼圖會自動儲存', '');
      return { ok: true, reason: 'retracted' };
    }

    setAutoSaveStatus('composerAutoSaveStatus', '自動儲存中…', 'saving');

    try {
      const now = Date.now();
      const existingNote = state.composer.draftNoteId
        ? state.notes.find((n) => n.id === state.composer.draftNoteId)
        : null;

      if (!state.composer.draftNoteId) {
        state.composer.draftNoteId = DOMAIN.generateId('note');
        state.composer.draftCreatedAt = now;
        state.composer.draftSortOrder = DOMAIN.getNextTopSortOrder(state.notes, state.composer.pinned);
      } else if (existingNote && Boolean(existingNote.pinned) !== Boolean(state.composer.pinned)) {
        state.composer.draftSortOrder = DOMAIN.getNextTopSortOrder(state.notes, state.composer.pinned);
      }

      const record = DOMAIN.createNoteRecord({
        id: state.composer.draftNoteId,
        title,
        body,
        mode: state.composer.mode,
        checklist,
        color: state.composer.color,
        pinned: state.composer.pinned,
        tags: state.composer.tags,
        images: state.composer.images.map((item) => item.meta),
        sortOrder: state.composer.draftSortOrder,
        deletedAt: null,
        createdAt: state.composer.draftCreatedAt || now,
        updatedAt: now
      }, now);

      for (const img of state.composer.images) {
        if (!img.savedInDb && img.dbRecord) {
          await state.db.putImage(img.dbRecord);
          img.savedInDb = true;
        }
      }

      const version = state.composer.savedVersion;
      record.updatedAt = Math.max(now, (version || 0) + 1);
      const result = await state.db.saveNoteConditional(record, {
        expectedUpdatedAt: version, requireExisting: version !== null
      });
      if (!result.ok) {
        // 其他分頁已處理這張卡片，保留兩份，避免重新建立被刪除的原始 ID。
        record.id = DOMAIN.generateId('note');
        record.createdAt = now;
        for (const img of state.composer.images) {
          if (img.dbRecord) await state.db.putImage(img.dbRecord);
        }
        await state.db.saveNote(record);
        state.composer.draftNoteId = record.id;
        state.composer.draftCreatedAt = now;
        showToast('另一分頁已變更便箋，目前草稿已另存為新便箋');
      }
      state.composer.savedVersion = record.updatedAt;

      if (state.composer.removedImageIds.length > 0) {
        const latestNotes = await state.db.getAllNotes();
        const usedElsewhere = collectReferencedImageIdsExcept(record.id, latestNotes);
        const safeToDelete = state.composer.removedImageIds.filter((id) => !usedElsewhere.has(id));
        state.composer.removedImageIds = [];
        await state.db.deleteImages(safeToDelete);
        for (const id of safeToDelete) cardThumbPool.revoke('card:' + id);
      }

      await reloadNotesAndRender(true);
      setRetryButtonVisible('composerRetrySaveBtn', false);
      setAutoSaveStatus('composerAutoSaveStatus', '已自動儲存', 'saved');
      return { ok: true, reason: 'saved', note: record };
    } catch (err) {
      setRetryButtonVisible('composerRetrySaveBtn', true);
      setAutoSaveStatus('composerAutoSaveStatus', '儲存失敗，請點重試或檢查空間', 'error');
      return { ok: false, reason: 'error', error: err };
    }
  }

  function flushComposerAutoSave(commitPendingTag) {
    if (state.composer.autoSaveTimer) {
      clearTimeout(state.composer.autoSaveTimer);
      state.composer.autoSaveTimer = null;
    }
    if (commitPendingTag) {
      const pendingTagText = $('composerTagInput').value.trim();
      if (pendingTagText) {
        appendTagsToArray(state.composer.tags, pendingTagText);
        $('composerTagInput').value = '';
        renderComposerDraftUI();
      }
    }

    if (state.composer.activeSavePromise) {
      state.composer.pendingSave = true;
      return state.composer.activeSavePromise;
    }

    const runLoop = async () => {
      let lastResult = { ok: true, reason: 'skipped' };
      try {
        do {
          state.composer.pendingSave = false;
          lastResult = await executeComposerSaveOnce();
          if (!lastResult.ok) {
            state.composer.pendingSave = false;
            break;
          }
        } while (state.composer.pendingSave);
      } finally {
        state.composer.isSaving = false;
        state.composer.activeSavePromise = null;
      }
      return lastResult;
    };

    state.composer.isSaving = true;
    state.composer.activeSavePromise = runLoop();
    return state.composer.activeSavePromise;
  }

  async function finishComposerNote(showHidden = false) {
    const originalId = state.composer.draftNoteId;
    await waitForPendingImages('composer');
    const res = await flushComposerAutoSave(true);
    if (!res || !res.ok) {
      showToast('便箋儲存失敗，已保留目前草稿，請檢查空間後重試', 'error');
      return false;
    }
    const id = state.composer.draftNoteId;
    resetComposer(true);
    if (showHidden && id && hasActiveFilter() &&
        !Array.from(document.querySelectorAll('.note-card')).some(card => card.dataset.noteId === id)) {
      showToast('已儲存，這則便箋不在目前的篩選結果中', '', {
        actionLabel: '查看便箋', durationMs: 6000,
        onAction: () => {
          state.filters.mode = 'all';
          $('clearFiltersBtn').click();
          openEditor(id);
        }
      });
    }
    // 衝突時已另存，取消針對舊卡片的後續動作。
    return !originalId || originalId === id;
  }

  /* ------------------------------------------------------------------------
     篩選列與 Keep 卡片牆渲染
     ------------------------------------------------------------------------ */
  function renderFilterBar() {
    document.querySelectorAll('[data-filter-mode]').forEach((btn) => {
      const mode = btn.getAttribute('data-filter-mode');
      btn.classList.toggle('is-active', state.filters.mode === mode);
      btn.setAttribute('aria-pressed', String(state.filters.mode === mode));
    });

    const color = CONFIG.NOTE_COLORS.find(c => c.id === state.filters.color);
    const labels = [state.filters.tag && '#' + state.filters.tag, color?.label].filter(Boolean);
    $('filterSummary').textContent = labels.length ? labels.join(' · ') : '標籤與紙色';
    $('filterSummary').classList.toggle('is-active', !!labels.length);
    $('orderSelect').hidden = state.filters.mode === 'trash';
    $('pinnedHeading').querySelector('.section-label-hint').hidden = state.filters.order !== 'manual';

    const trashCount = state.notes.filter((n) => DOMAIN.isNoteTrashed(n)).length;
    $('trashCountBadge').textContent = '(' + trashCount + ')';

    const tagContainer = $('tagFilterList');
    tagContainer.textContent = '';
    const stats = DOMAIN.collectTagStats(state.notes);

    // 若目前選中的標籤已被清空，自動解除
    if (state.filters.tag && !stats.some((s) => s.name.toLowerCase() === state.filters.tag.toLowerCase())) {
      state.filters.tag = '';
    }

    for (const item of stats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = state.filters.tag.toLowerCase() === item.name.toLowerCase();
      btn.className = 'filter-chip' + (active ? ' is-active' : '');
      btn.setAttribute('data-filter-tag', item.name);
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = '#' + item.name + ' (' + item.count + ')';
      tagContainer.appendChild(btn);
    }

    renderColorFilterList();
  }

  function buildNoteCardElement(note) {
    const isTrashed = DOMAIN.isNoteTrashed(note);
    const isEditingThis = Boolean(isEditorOpen() && state.editor.noteId === note.id);
    const splitActive = isSplitViewActive();
    const card = document.createElement('article');
    card.className = 'note-card' +
      (isTrashed ? ' is-trashed' : '') +
      (isEditingThis ? ' is-editing' : '');
    card.draggable = !isTrashed && !splitActive && state.filters.order === 'manual';
    card.setAttribute('data-note-id', note.id);
    card.setAttribute('data-note-pinned', String(Boolean(note.pinned)));
    card.setAttribute('data-note-color', note.color);
    card.setAttribute('data-testid', 'note-card');
    if (isEditingThis) {
      card.setAttribute('aria-current', 'true');
    }

    const noteImages = Array.isArray(note.images) ? note.images : [];
    const hasImages = noteImages.length > 0;

    // 文字／待辦清單主體（點一般區域開啟編輯，點網址開新分頁、點核取方塊原地勾選、點右側縮圖或膠囊開燈箱）
    const contentArea = document.createElement('div');
    contentArea.className = 'card-content-area';
    if (!isTrashed) {
      contentArea.setAttribute('data-action', 'edit-note');
      contentArea.setAttribute('data-note-id', note.id);
      if (splitActive) {
        contentArea.tabIndex = 0;
        contentArea.setAttribute('role', 'button');
        contentArea.setAttribute('aria-label', '切換編輯便箋：' + (note.title || '無標題便箋'));
      }
    }

    if (splitActive && hasImages) {
      const preview = document.createElement('img');
      preview.className = 'summary-thumb';
      preview.alt = noteImages[0].name || '附件縮圖';
      preview.dataset.thumbImgId = noteImages[0].id;
      preview.draggable = false;
      contentArea.classList.add('has-summary-thumb');
      contentArea.appendChild(preview);
    }

    if (note.title) {
      const titleEl = document.createElement('h3');
      titleEl.className = 'card-title';
      appendSearchText(titleEl, note.title);
      contentArea.appendChild(titleEl);
    }

    const activeChecklist = note.mode === 'checklist' && Array.isArray(note.checklist)
      ? note.checklist.filter((item) => item && item.text && item.text.trim())
      : [];

    const mainRow = document.createElement('div');
    mainRow.className = 'card-main-row';

    const mainText = document.createElement('div');
    mainText.className = 'card-main-text';

    if (activeChecklist.length > 0) {
      const listWrap = document.createElement('div');
      listWrap.className = 'card-checklist';
      const ordered = [
        ...activeChecklist.filter((c) => !c.done),
        ...activeChecklist.filter((c) => c.done)
      ];
      const matchIndex = ordered.findIndex(item => DOMAIN.firstMatch(item.text, state.filters.query));
      if (matchIndex > 0) ordered.unshift(ordered.splice(matchIndex, 1)[0]);
      const maxVisible = ordered.length > 5 ? 4 : 5;
      ordered.slice(0, maxVisible).forEach((item) => {
        const row = document.createElement('label');
        row.className = 'card-check-row' + (item.done ? ' is-done' : '');

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'card-check-box';
        cb.checked = Boolean(item.done);
        cb.disabled = isTrashed;
        cb.setAttribute('data-action', 'toggle-check');
        cb.setAttribute('data-note-id', note.id);
        cb.setAttribute('data-check-id', item.id);

        const textSpan = document.createElement('span');
        textSpan.className = 'card-check-text';
        appendLinkedText(textSpan, item.text);

        row.appendChild(cb);
        row.appendChild(textSpan);
        listWrap.appendChild(row);
      });

      if (ordered.length > maxVisible) {
        const moreEl = document.createElement('div');
        moreEl.className = 'card-check-more';
        moreEl.textContent = '… 還有 ' + (ordered.length - maxVisible) + ' 個項目';
        listWrap.appendChild(moreEl);
      }
      mainText.appendChild(listWrap);
    } else if (note.body) {
      const bodyEl = document.createElement('p');
      bodyEl.className = 'card-body';
      appendLinkedText(bodyEl, note.body);
      mainText.appendChild(bodyEl);
    } else if (hasImages) {
      const imgOnly = document.createElement('p');
      imgOnly.className = 'card-body card-body-muted';
      imgOnly.textContent = '圖片便箋（' + noteImages.length + ' 張）';
      mainText.appendChild(imgOnly);
    }

    mainRow.appendChild(mainText);

    // 卡片牆右側圖片註記（A：方形封面縮圖＋張數角標；B：可點擊「🖼 N 張」膠囊；皆可直開大圖燈箱）
    if (!splitActive && hasImages) {
      const firstImg = noteImages[0];
      const mediaAside = document.createElement('div');
      mediaAside.className = 'card-media-aside';
      mediaAside.setAttribute('data-testid', 'card-media-aside');

      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.className = 'card-side-thumb-btn';
      thumbBtn.setAttribute('data-action', 'preview-image');
      thumbBtn.setAttribute('data-note-id', note.id);
      thumbBtn.setAttribute('data-image-index', '0');
      thumbBtn.setAttribute('data-testid', 'card-side-thumb-btn');
      thumbBtn.setAttribute('aria-label', '開啟大圖預覽：' + (firstImg.name || '圖片'));
      thumbBtn.title = '點開大圖預覽';

      const img = document.createElement('img');
      img.className = 'card-thumb-img';
      img.alt = firstImg.name || '便箋縮圖';
      img.loading = 'lazy';
      img.draggable = false;
      img.setAttribute('data-thumb-img-id', firstImg.id);
      thumbBtn.appendChild(img);

      if (noteImages.length > 1) {
        const more = document.createElement('span');
        more.className = 'card-side-thumb-more';
        more.textContent = '+' + (noteImages.length - 1);
        thumbBtn.appendChild(more);
      }

      const mediaPill = document.createElement('button');
      mediaPill.type = 'button';
      mediaPill.className = 'card-media-pill';
      mediaPill.setAttribute('data-action', 'preview-image');
      mediaPill.setAttribute('data-note-id', note.id);
      mediaPill.setAttribute('data-image-index', '0');
      mediaPill.setAttribute('data-testid', 'card-media-pill');
      mediaPill.setAttribute('aria-label', '檢視全部 ' + noteImages.length + ' 張圖片');
      mediaPill.title = '檢視全部 ' + noteImages.length + ' 張圖片';
      mediaPill.textContent = '🖼 ' + noteImages.length + ' 張';

      mediaAside.appendChild(thumbBtn);
      mediaAside.appendChild(mediaPill);
      mainRow.appendChild(mediaAside);
    }

    contentArea.appendChild(mainRow);
    card.appendChild(contentArea);

    // 標籤膠囊（卡片牆最多顯示 3 個，超過折疊為 +N 以維持單行等高）
    if (Array.isArray(note.tags) && note.tags.length > 0) {
      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'card-tags';
      const maxTags = 3;
      const visibleTags = note.tags.slice(0, maxTags);
      for (const tag of visibleTags) {
        const tagBtn = document.createElement('button');
        tagBtn.type = 'button';
        tagBtn.className = 'card-tag-badge';
        tagBtn.setAttribute('data-action', 'filter-tag');
        tagBtn.setAttribute('data-tag', tag);
        tagBtn.textContent = '#' + tag;
        tagsWrap.appendChild(tagBtn);
      }
      if (note.tags.length > maxTags) {
        const moreTag = document.createElement('span');
        moreTag.className = 'card-tag-more';
        moreTag.textContent = '+' + (note.tags.length - maxTags);
        moreTag.title = '尚有 ' + (note.tags.length - maxTags) + ' 個標籤';
        tagsWrap.appendChild(moreTag);
      }
      card.appendChild(tagsWrap);
    }

    // 底部常駐操作列（卡片牆：上排時間＋下排 4 鈕單行；分割側欄：單行時間與摘要徽章）
    const footer = document.createElement('div');
    footer.className = 'card-footer';

    const metaRow = document.createElement('div');
    metaRow.className = 'card-footer-meta';

    const timeEl = document.createElement('span');
    timeEl.className = 'card-time';
    timeEl.textContent = isTrashed
      ? '刪除於 ' + DOMAIN.formatTimestamp(note.deletedAt)
      : DOMAIN.formatTimestamp(note.updatedAt);
    metaRow.appendChild(timeEl);

    const badges = document.createElement('div');
    badges.className = 'card-summary-badges';

    if (note.pinned && !isTrashed) {
      const pinBadge = document.createElement('span');
      pinBadge.className = 'card-meta-badge';
      pinBadge.textContent = '📌';
      pinBadge.title = '已釘選';
      badges.appendChild(pinBadge);
    }

    if (activeChecklist.length > 0) {
      const doneCount = activeChecklist.filter((item) => item.done).length;
      const checkBadge = document.createElement('span');
      checkBadge.className = 'card-meta-badge';
      checkBadge.textContent = '☑ ' + doneCount + '/' + activeChecklist.length;
      checkBadge.title = '待辦清單進度';
      badges.appendChild(checkBadge);
    }

    if (Array.isArray(note.images) && note.images.length > 0) {
      const imgBadge = document.createElement('span');
      imgBadge.className = 'card-meta-badge';
      imgBadge.setAttribute('data-testid', 'card-summary-img-badge');
      imgBadge.textContent = '🖼 ' + note.images.length;
      imgBadge.title = '含 ' + note.images.length + ' 張圖片';
      badges.appendChild(imgBadge);
    }

    if (isEditingThis) {
      const editingBadge = document.createElement('span');
      editingBadge.className = 'card-meta-badge card-meta-badge-editing';
      editingBadge.setAttribute('data-testid', 'card-editing-badge');
      editingBadge.textContent = '編輯中';
      badges.appendChild(editingBadge);
    }

    metaRow.appendChild(badges);

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    if (isTrashed) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'card-act-btn';
      restoreBtn.setAttribute('data-action', 'restore-note');
      restoreBtn.setAttribute('data-note-id', note.id);
      restoreBtn.setAttribute('data-testid', 'card-restore-btn');
      restoreBtn.textContent = '↩ 復原';

      const isConfirmPerm = state.permDeleteConfirmId === note.id;
      const permDelBtn = document.createElement('button');
      permDelBtn.type = 'button';
      permDelBtn.className = 'card-act-btn card-act-delete' + (isConfirmPerm ? ' is-confirming' : '');
      permDelBtn.setAttribute('data-action', 'perm-delete-note');
      permDelBtn.setAttribute('data-note-id', note.id);
      permDelBtn.setAttribute('data-testid', 'card-perm-delete-btn');
      permDelBtn.textContent = isConfirmPerm ? '確定永久刪除？' : '永久刪除';

      actions.appendChild(restoreBtn);
      actions.appendChild(permDelBtn);
    } else {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'card-act-btn' + (note.pinned ? ' is-pinned' : '');
      pinBtn.setAttribute('data-action', 'toggle-pin');
      pinBtn.setAttribute('data-note-id', note.id);
      pinBtn.setAttribute('aria-pressed', String(Boolean(note.pinned)));
      pinBtn.textContent = note.pinned ? '📌 已釘選' : '📌 釘選';

      const tgBtn = document.createElement('button');
      tgBtn.type = 'button';
      tgBtn.className = 'card-act-btn';
      tgBtn.setAttribute('data-action', 'send-telegram');
      tgBtn.setAttribute('data-note-id', note.id);
      tgBtn.setAttribute('data-testid', 'card-telegram-btn');
      tgBtn.title = '將這則便箋的文字與圖片直接傳送到 Telegram';
      tgBtn.textContent = '✈ 傳送';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'card-act-btn';
      editBtn.setAttribute('data-action', 'edit-note');
      editBtn.setAttribute('data-note-id', note.id);
      editBtn.textContent = '編輯';

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'card-act-btn card-act-delete';
      deleteBtn.setAttribute('data-action', 'delete-note');
      deleteBtn.setAttribute('data-note-id', note.id);
      deleteBtn.setAttribute('data-testid', 'card-delete-btn');
      deleteBtn.textContent = '刪除';

      if (!splitActive && (note.body || note.title || activeChecklist.length)) {
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'card-act-btn copy-note';
        copy.dataset.action = 'copy-note';
        copy.dataset.noteId = note.id;
        copy.textContent = '複製';
        copy.title = activeChecklist.length ? '複製清單與勾選狀態' : note.body ? '複製完整內文' : '複製標題';
        metaRow.appendChild(copy);
      }
      actions.appendChild(pinBtn);
      actions.appendChild(tgBtn);
      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
    }

    footer.appendChild(metaRow);
    footer.appendChild(actions);
    card.appendChild(footer);

    return card;
  }

  async function hydrateVisibleCardThumbs(visibleNotes, seq) {
    const neededKeys = new Set();
    for (const note of visibleNotes) {
      const showCount = Math.min(1, (note.images || []).length);
      for (let i = 0; i < showCount; i += 1) {
        neededKeys.add('card:' + note.images[i].id);
      }
    }

    // 釋放畫面不再顯示的縮圖 Object URL 防記憶體累積
    for (const key of Array.from(cardThumbPool.urls.keys())) {
      if (!neededKeys.has(key)) {
        cardThumbPool.revoke(key);
      }
    }

    const imgEls = document.querySelectorAll('img[data-thumb-img-id]');
    for (const imgEl of imgEls) {
      if (seq !== cardRenderSeq) return;
      const imgId = imgEl.getAttribute('data-thumb-img-id');
      const poolKey = 'card:' + imgId;
      if (cardThumbPool.urls.has(poolKey)) {
        imgEl.src = cardThumbPool.urls.get(poolKey);
        continue;
      }
      const rec = await state.db.getImage(imgId);
      if (seq !== cardRenderSeq) return;
      const blob = rec && (rec.thumbBlob || rec.blob);
      if (blob) {
        imgEl.src = cardThumbPool.getOrCreate(poolKey, blob);
      }
    }
  }

  function hasSubFilter() {
    return Boolean(
      state.filters.query.trim() ||
      state.filters.tag ||
      state.filters.color
    );
  }

  function hasActiveFilter() {
    return Boolean(
      hasSubFilter() ||
      state.filters.mode !== 'all'
    );
  }

  function getTrashScopeStats() {
    const trashedTotal = state.notes.filter((n) => DOMAIN.isNoteTrashed(n)).length;
    const visibleTrashed = DOMAIN.filterAndSortNotes(state.notes, {
      query: state.filters.query,
      tag: state.filters.tag,
      color: state.filters.color,
      onlyTrashed: true
    }).length;
    return {
      trashedTotal,
      visibleTrashed,
      hasSubFilter: hasSubFilter()
    };
  }

  function renderNotesBoard() {
    const seq = ++cardRenderSeq;
    renderFilterBar();

    const isTrashView = state.filters.mode === 'trash';
    const activeTotal = state.notes.filter((n) => !DOMAIN.isNoteTrashed(n)).length;
    const trashedTotal = state.notes.length - activeTotal;

    const filtered = DOMAIN.filterAndSortNotes(state.notes, {
      query: state.filters.query,
      tag: state.filters.tag,
      color: state.filters.color,
      onlyPinned: state.filters.mode === 'pinned',
      onlyWithImages: state.filters.mode === 'images',
      onlyPending: state.filters.mode === 'pending',
      order: state.filters.order,
      onlyTrashed: isTrashView
    });

    if (
      state.emptyTrashConfirmSnapshot &&
      (
        !isTrashView ||
        trashedTotal !== state.emptyTrashConfirmSnapshot.total ||
        filtered.length !== state.emptyTrashConfirmSnapshot.visible
      )
    ) {
      resetEmptyTrashBtn();
    }

    const trashBanner = $('trashBanner');
    trashBanner.classList.toggle('hidden', !isTrashView || trashedTotal === 0);

    const summary = $('noteCountSummary');
    if (isTrashView) {
      if (hasSubFilter()) {
        summary.textContent = '垃圾桶共 ' + trashedTotal + ' 則，目前顯示 ' + filtered.length + ' 則';
      } else {
        summary.textContent = '垃圾桶共 ' + trashedTotal + ' 則';
      }
    } else if (hasActiveFilter()) {
      summary.textContent = '符合 ' + filtered.length + ' / 共 ' + activeTotal + ' 則';
    } else {
      summary.textContent = '共 ' + activeTotal + ' 則便箋';
    }

    const pinned = isTrashView ? [] : filtered.filter((n) => n.pinned);
    const others = isTrashView ? filtered : filtered.filter((n) => !n.pinned);

    const boardPane = $('workspaceBoardPane');
    const prevScrollTop = boardPane ? boardPane.scrollTop : 0;

    const pinnedSection = $('pinnedSection');
    const otherSection = $('otherSection');
    const pinnedGrid = $('pinnedGrid');
    const otherGrid = $('otherGrid');
    const otherHeading = $('otherHeading');
    const otherHeadingText = $('otherHeadingText');
    const otherHeadingHint = $('otherHeadingHint');
    const emptyState = $('emptyState');

    pinnedGrid.textContent = '';
    otherGrid.textContent = '';

    if (filtered.length === 0) {
      pinnedSection.classList.add('hidden');
      otherSection.classList.add('hidden');
      emptyState.classList.remove('hidden');
      const emptyRestoreBtn = $('emptyFolderRestoreBtn');
      const emptyPickDefaultBtn = $('emptyPickDefaultBtn');
      const emptyPickCustomBtn = $('emptyPickCustomBtn');
      const hideEmptyFolderBtns = () => {
        if (emptyRestoreBtn) emptyRestoreBtn.classList.add('hidden');
        if (emptyPickDefaultBtn) emptyPickDefaultBtn.classList.add('hidden');
        if (emptyPickCustomBtn) emptyPickCustomBtn.classList.add('hidden');
      };
      if (isTrashView && trashedTotal === 0) {
        $('emptyStateTitle').textContent = '垃圾桶目前是空的';
        $('emptyStateDesc').textContent = '刪除的便箋會先暫放在這裡，隨時可以復原。';
        $('clearFiltersBtn').classList.add('hidden');
        hideEmptyFolderBtns();
      } else if (isTrashView) {
        $('emptyStateTitle').textContent = '垃圾桶內找不到符合條件的便箋';
        $('emptyStateDesc').textContent =
          '垃圾桶目前共有 ' + trashedTotal + ' 則便箋，清除篩選條件後即可檢視全部。';
        $('clearFiltersBtn').classList.remove('hidden');
        hideEmptyFolderBtns();
      } else if (activeTotal === 0) {
        $('emptyStateTitle').textContent = '還沒有任何便箋';
        $('emptyStateDesc').textContent =
          state.folderSync.supported
            ? '在下方輸入文字或貼上截圖即可開始紀錄；若先前有同步到本機資料夾，直接點下方按鈕即可一鍵載回全部便箋、圖片與 TG 設定。'
            : '在下方輸入文字、貼上截圖或選擇圖片，便箋就會自動儲存在這個瀏覽器。';
        $('clearFiltersBtn').classList.add('hidden');
        if (!state.folderSync.supported) {
          hideEmptyFolderBtns();
        } else if (state.folderSync.status === 'needs_permission' && state.folderSync.handle) {
          if (emptyRestoreBtn) {
            emptyRestoreBtn.classList.remove('hidden');
            emptyRestoreBtn.textContent = '🔄 恢復連結並載回「' + (state.folderSync.folderName || '本機便箋資料') + '」';
          }
          if (emptyPickDefaultBtn) emptyPickDefaultBtn.classList.add('hidden');
          if (emptyPickCustomBtn) emptyPickCustomBtn.classList.add('hidden');
        } else {
          if (emptyRestoreBtn) emptyRestoreBtn.classList.add('hidden');
          if (emptyPickDefaultBtn) emptyPickDefaultBtn.classList.remove('hidden');
          if (emptyPickCustomBtn) emptyPickCustomBtn.classList.remove('hidden');
        }
      } else {
        $('emptyStateTitle').textContent = '找不到符合條件的便箋';
        $('emptyStateDesc').textContent = '試試看調整搜尋關鍵字、標籤或紙色篩選條件。';
        $('clearFiltersBtn').classList.remove('hidden');
        hideEmptyFolderBtns();
      }
      hydrateVisibleCardThumbs([], seq);
      return;
    }

    emptyState.classList.add('hidden');

    if (pinned.length > 0) {
      pinnedSection.classList.remove('hidden');
      const frag = document.createDocumentFragment();
      for (const note of pinned) frag.appendChild(buildNoteCardElement(note));
      pinnedGrid.appendChild(frag);
    } else {
      pinnedSection.classList.add('hidden');
    }

    if (others.length > 0) {
      otherSection.classList.remove('hidden');
      if (otherHeadingText) {
        otherHeadingText.textContent = isTrashView ? '🗑 垃圾桶' : '其他便箋';
      }
      if (otherHeadingHint) {
        otherHeadingHint.classList.toggle('hidden', isTrashView || state.filters.order !== 'manual');
      }
      otherHeading.classList.toggle('hidden', !isTrashView && pinned.length === 0);
      const frag = document.createDocumentFragment();
      for (const note of others) frag.appendChild(buildNoteCardElement(note));
      otherGrid.appendChild(frag);
    } else {
      otherSection.classList.add('hidden');
    }

    if (boardPane) {
      boardPane.scrollTop = prevScrollTop;
    }

    hydrateVisibleCardThumbs(filtered, seq);
  }

  /* ------------------------------------------------------------------------
     編輯彈窗／桌面分割檢視（Editor Modal / Split View）
     ------------------------------------------------------------------------ */
  function isEditorOpen() {
    return !$('editorModal').classList.contains('hidden');
  }

  function isSplitViewActive() {
    if (!isEditorOpen()) return false;
    return splitMediaQuery ? splitMediaQuery.matches : window.innerWidth >= 960;
  }

  function syncEditorAccessibilityAttributes() {
    const modal = $('editorModal');
    if (!modal) return;
    const lockBackground = isEditorOpen() && !isSplitViewActive();
    document.querySelector('.topbar').inert = lockBackground;
    $('workspaceBoardPane').inert = lockBackground;
    $('quickComposer').inert = lockBackground;
    if (isSplitViewActive()) {
      modal.setAttribute('role', 'region');
      modal.setAttribute('aria-modal', 'false');
    } else {
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
    }
  }

  let editorBodyLastLength = 0;

  function measureTextareaCaretOffset(el, index) {
    const mirror = document.createElement('div');
    const style = getComputedStyle(el);
    mirror.className = 'search-measure';
    for (const prop of [
      'boxSizing', 'width', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
      'lineHeight', 'padding', 'letterSpacing', 'wordBreak', 'overflowWrap', 'tabSize'
    ]) {
      mirror.style[prop] = style[prop];
    }
    const safeIndex = Math.max(0, Math.min(index, el.value.length));
    const marker = document.createElement('span');
    const ch = el.value[safeIndex];
    const hasInlineChar = Boolean(ch && ch !== '\n');
    marker.textContent = hasInlineChar ? ch : '\u200b';
    mirror.append(
      el.value.slice(0, safeIndex),
      marker,
      hasInlineChar ? el.value.slice(safeIndex + 1) : el.value.slice(safeIndex)
    );
    document.body.appendChild(mirror);
    try {
      const top = marker.offsetTop;
      const height = marker.offsetHeight || parseFloat(style.lineHeight) || 24;
      return { top, bottom: top + height };
    } finally {
      mirror.remove();
    }
  }

  function ensureEditorCaretVisible(el, pane) {
    if (!el || !pane || document.activeElement !== el) return;
    if (pane.scrollHeight <= pane.clientHeight) return;

    const paneRect = pane.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const caretIndex = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
    const offset = measureTextareaCaretOffset(el, caretIndex);
    const caretTopInPane = elRect.top - paneRect.top + offset.top;
    const caretBottomInPane = elRect.top - paneRect.top + offset.bottom;

    const bottomMargin = 20;
    const topMargin = 14;
    if (caretBottomInPane > pane.clientHeight - bottomMargin) {
      pane.scrollTop += caretBottomInPane - (pane.clientHeight - bottomMargin);
    } else if (caretTopInPane < topMargin) {
      pane.scrollTop -= topMargin - caretTopInPane;
    }
  }

  function autoResizeEditorBody(options) {
    const el = $('editorBodyInput');
    if (!el || el.classList.contains('hidden') || !isEditorOpen()) return;

    const opts = options && typeof options === 'object' ? options : {};
    const allowShrink = opts.allowShrink !== false;
    const followCaret = Boolean(opts.followCaret);
    const pane = $('editorDialog')?.querySelector('.modal-body');
    const prevScrollTop = pane ? pane.scrollTop : 0;
    const prevWindowScrollY = window.scrollY;
    const prevHeight = el.getBoundingClientRect().height;
    let nextHeight = prevHeight;

    if (!allowShrink) {
      // 純輸入與組字期間只做增長、不縮回 height:auto，避免外層捲軸被瀏覽器強行往上推
      if (el.scrollHeight > el.clientHeight) {
        nextHeight = el.scrollHeight;
        el.style.height = nextHeight + 'px';
      }
    } else {
      el.style.height = 'auto';
      nextHeight = el.scrollHeight;
      el.style.height = nextHeight + 'px';
      // 若 height:auto 瞬間讓外層捲軸消失而加寬輸入欄，設回高度後捲軸重現會重新折行，須補校一次真實高度
      if (el.scrollHeight > el.clientHeight) {
        nextHeight = el.scrollHeight;
        el.style.height = nextHeight + 'px';
      }
    }

    editorBodyLastLength = el.value.length;

    if (pane && pane.scrollTop !== prevScrollTop) {
      pane.scrollTop = prevScrollTop;
    }
    if (window.scrollY !== prevWindowScrollY) {
      window.scrollTo(window.scrollX, prevWindowScrollY);
    }

    if (followCaret && pane) {
      const grew = nextHeight > prevHeight + 1;
      const atEndAndNearBottom =
        el.selectionEnd === el.value.length &&
        (el.getBoundingClientRect().bottom - pane.getBoundingClientRect().top) > pane.clientHeight - 20;
      if (grew || atEndAndNearBottom) {
        ensureEditorCaretVisible(el, pane);
      }
    }
  }

  function clearEditorConflict() {
    state.editor.hasConflict = false;
    state.editor.conflictState = null;
    const banner = $('editorConflictBanner');
    if (banner) banner.classList.add('hidden');
  }

  function showEditorConflict(conflictResult) {
    state.editor.hasConflict = true;
    state.editor.conflictState = conflictResult;
    const banner = $('editorConflictBanner');
    const textEl = $('editorConflictText');
    const reloadBtn = $('editorConflictReloadBtn');
    const overwriteBtn = $('editorConflictOverwriteBtn');

    if (conflictResult.conflict === 'trashed') {
      textEl.textContent = '這則便箋已在其他分頁移至垃圾桶，為避免意外還原已暫停自動儲存。你的輸入已保留，請選擇處理方式：';
      reloadBtn.textContent = '放棄並關閉';
      overwriteBtn.textContent = '重新存回本機';
    } else if (conflictResult.conflict === 'deleted') {
      textEl.textContent = '這則便箋已在其他分頁被永久刪除，已暫停自動儲存。你的輸入已保留，請選擇處理方式：';
      reloadBtn.textContent = '放棄並關閉';
      overwriteBtn.textContent = '重新存回本機';
    } else {
      textEl.textContent = '這則便箋已在其他分頁更新，為避免舊值覆蓋已暫停自動儲存。你的輸入已保留，請選擇處理方式：';
      reloadBtn.textContent = '載入最新版';
      overwriteBtn.textContent = '仍以此內容覆蓋';
    }

    setRetryButtonVisible('editorRetrySaveBtn', false);
    setAutoSaveStatus('editorAutoSaveStatus', '偵測到其他分頁變更，請選擇處理方式', 'error');
    if (banner) banner.classList.remove('hidden');
    const modalBody = document.querySelector('#editorDialog .modal-body');
    if (modalBody) modalBody.scrollTop = 0;
  }

  function positionEditor(note) {
    const pane = $('editorDialog').querySelector('.modal-body');
    const query = state.filters.query;
    const body = $('editorBodyInput');
    const title = $('editorTitleInput');
    const checklist = Array.from($('editorChecklistList').querySelectorAll('.checklist-text-input'));
    const fields = note.mode === 'checklist' ? [title, ...checklist] : [title, body];
    const input = fields.find(el => DOMAIN.firstMatch(el.value, query)) ||
      (note.mode === 'checklist' ? title : body);
    const hit = DOMAIN.firstMatch(input.value, query);
    const start = hit?.index || 0;
    input.setSelectionRange(start, start + (hit?.length || 0));
    input.focus({ preventScroll: true });
    pane.scrollTop = 0;
    if (!hit || input === title) return;
    let top = input.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    if (input === body) {
      // 依實際欄寬與換行量出命中行，避免長文與中文自動折行造成定位偏移。
      const mirror = document.createElement('div');
      const style = getComputedStyle(body);
      mirror.className = 'search-measure';
      for (const prop of ['width', 'font', 'lineHeight', 'padding', 'letterSpacing', 'wordBreak', 'overflowWrap']) {
        mirror.style[prop] = style[prop];
      }
      const marker = document.createElement('span');
      marker.textContent = body.value[start];
      mirror.append(body.value.slice(0, start), marker, body.value.slice(start + 1));
      document.body.appendChild(mirror);
      top += marker.offsetTop;
      mirror.remove();
    }
    pane.scrollTop = Math.max(0, top - pane.clientHeight / 3);
  }

  async function openEditor(noteId, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!noteId) return false;

    const alreadyEditingThis = isEditorOpen() && state.editor.noteId === noteId;
    if (alreadyEditingThis && !opts.forceReload) {
      if (state.editor.mode === 'text') {
        $('editorBodyInput').focus();
      } else {
        $('editorTitleInput').focus();
      }
      return true;
    }

    const seq = ++editorOpenSeq;
    const wasOpen = isEditorOpen();
    if (!wasOpen) {
      lastFocusBeforeEditor = document.activeElement;
    }

    // 桌面分割檢視點擊左側切換便箋時，先完成待處理圖片與存檔／衝突檢查；失敗或衝突即中止切換
    if (wasOpen && state.editor.noteId && !opts.skipFlush) {
      await waitForPendingImages('editor');
      if (seq !== editorOpenSeq) return false;
      const flushRes = await flushEditorAutoSave(true);
      if (seq !== editorOpenSeq) return false;
      if (!flushRes || !flushRes.ok) {
        if (flushRes && flushRes.reason === 'conflict') {
          showToast('目前便箋有版本衝突尚未處理，已保留編輯內容', 'error');
        } else if (flushRes && flushRes.reason === 'empty') {
          showToast('目前便箋內容為空，請輸入內容或移至垃圾桶後再切換', 'error');
        } else {
          showToast('目前便箋儲存失敗，已保留編輯內容，請點重試', 'error');
        }
        return false;
      }
    }

    // 若正在編輯的正是底部草稿便箋，先把底部草稿定案收合避免雙邊寫同一筆
    if (state.composer.draftNoteId === noteId) {
      const finished = await finishComposerNote();
      if (!finished || seq !== editorOpenSeq) return false;
    }

    const note = await state.db.getNote(noteId);
    if (seq !== editorOpenSeq) return false;
    if (!note || DOMAIN.isNoteTrashed(note)) {
      await reloadNotesAndRender();
      return false;
    }

    draftThumbPool.revokeByPrefix('editor:');
    clearEditorConflict();
    setRetryButtonVisible('editorRetrySaveBtn', false);

    state.editor.noteId = note.id;
    state.editor.mode = note.mode === 'checklist' ? 'checklist' : 'text';
    state.editor.checklist = state.editor.mode === 'checklist'
      ? (note.checklist && note.checklist.length > 0
        ? note.checklist.map((c) => Object.assign({}, c))
        : [{ id: DOMAIN.generateId('chk'), text: '', done: false }])
      : [];
    state.editor.color = note.color;
    state.editor.pinned = Boolean(note.pinned);
    state.editor.tags = note.tags.slice();
    state.editor.removedImageIds = [];
    state.editor.pendingSave = false;
    state.editor.pendingForceOverwrite = false;
    state.editor.baseUpdatedAt = note.updatedAt;
    state.editor.baseCreatedAt = note.createdAt;
    state.editor.basePinned = Boolean(note.pinned);
    state.editor.baseSortOrder = note.sortOrder;
    state.editor.baseSnapshot = serializeNoteContentSnapshot(note);
    state.editor.images = [];

    const loadedImages = [];
    for (const meta of note.images || []) {
      const rec = await state.db.getImage(meta.id);
      if (seq !== editorOpenSeq) return;
      const blob = rec && (rec.thumbBlob || rec.blob);
      const previewUrl = blob ? draftThumbPool.getOrCreate('editor:' + meta.id, blob) : '';
      loadedImages.push({
        meta: Object.assign({}, meta),
        dbRecord: rec || null,
        previewUrl,
        savedInDb: true
      });
    }
    if (seq !== editorOpenSeq) return;
    state.editor.images = loadedImages;

    $('editorTitleInput').value = note.title || '';
    $('editorBodyInput').value = note.body || '';
    $('editorTagInput').value = '';
    $('editorTimestamp').textContent =
      '建立於 ' + DOMAIN.formatTimestamp(note.createdAt) +
      ' · 最後更新 ' + DOMAIN.formatTimestamp(note.updatedAt);

    setAutoSaveStatus('editorAutoSaveStatus', '變更自動儲存', '');
    renderEditorDraftUI();

    $('editorModal').classList.remove('hidden');
    document.body.classList.add('is-editing-note', 'modal-open');
    syncEditorAccessibilityAttributes();
    renderNotesBoard();
    autoResizeEditorBody();

    const activeCard = document.querySelector('#workspaceBoardPane .note-card.is-editing');
    if (activeCard && isSplitViewActive()) {
      activeCard.scrollIntoView({ block: 'nearest' });
    }

    positionEditor(note);
    return true;
  }

  function renderEditorDraftUI(focusCheckIndex) {
    $('editorDialog').setAttribute('data-note-color', state.editor.color);
    $('editorPinBtn').setAttribute('aria-pressed', String(state.editor.pinned));

    const isChecklist = state.editor.mode === 'checklist';
    $('editorChecklistToggleBtn').setAttribute('aria-pressed', String(isChecklist));
    $('editorBodyInput').classList.toggle('hidden', isChecklist);
    $('editorChecklistWrap').classList.toggle('hidden', !isChecklist);
    if (isChecklist) {
      renderChecklistEditor(
        state.editor.checklist,
        $('editorChecklistList'),
        state.editor,
        scheduleEditorAutoSave,
        focusCheckIndex
      );
    }

    renderColorPicker($('editorColorPicker'), state.editor.color, (colorId) => {
      state.editor.color = colorId;
      renderEditorDraftUI();
      scheduleEditorAutoSave(true);
    });

    renderDraftTags(
      state.editor.tags,
      $('editorTagsList'),
      $('editorTagSuggestions'),
      (tagToRemove) => {
        state.editor.tags = state.editor.tags.filter((t) => t !== tagToRemove);
        renderEditorDraftUI();
        scheduleEditorAutoSave(true);
      },
      (tagToAdd) => {
        appendTagsToArray(state.editor.tags, tagToAdd);
        renderEditorDraftUI();
        scheduleEditorAutoSave(true);
      }
    );

    renderDraftImages(
      state.editor.images,
      $('editorImages'),
      (idx) => {
        const metas = state.editor.images.map((item) => item.meta);
        const map = new Map(state.editor.images.map((item) => [item.meta.id, item.dbRecord]));
        lightbox.open(metas, idx, async (meta) => {
          return map.get(meta.id) || (await state.db.getImage(meta.id));
        });
      },
      (idx) => {
        const removed = state.editor.images.splice(idx, 1)[0];
        if (removed) {
          draftThumbPool.revoke('editor:' + removed.meta.id);
          if (removed.savedInDb) {
            state.editor.removedImageIds.push(removed.meta.id);
          }
        }
        renderEditorDraftUI();
        scheduleEditorAutoSave(true);
      }
    );
  }

  function closeEditor() {
    if (!isEditorOpen()) return;
    editorOpenSeq += 1;
    const closedNoteId = state.editor.noteId;
    if (state.editor.autoSaveTimer) {
      clearTimeout(state.editor.autoSaveTimer);
      state.editor.autoSaveTimer = null;
    }
    $('editorModal').classList.add('hidden');
    $('editorBodyInput').style.height = '';
    editorBodyLastLength = 0;
    document.body.classList.remove('is-editing-note');
    syncEditorAccessibilityAttributes();
    draftThumbPool.revokeByPrefix('editor:');
    clearEditorConflict();
    setRetryButtonVisible('editorRetrySaveBtn', false);
    state.editor.noteId = null;
    state.editor.mode = 'text';
    state.editor.checklist = [];
    state.editor.images = [];
    state.editor.removedImageIds = [];
    state.editor.pendingSave = false;
    state.editor.pendingForceOverwrite = false;
    state.editor.baseUpdatedAt = null;
    state.editor.baseCreatedAt = null;
    state.editor.basePinned = false;
    state.editor.baseSortOrder = null;
    state.editor.baseSnapshot = '';
    if (!document.querySelector('.modal-backdrop:not(.hidden)') && !lightbox.isOpen()) {
      document.body.classList.remove('modal-open');
    }
    renderNotesBoard();

    const prevFocus = lastFocusBeforeEditor;
    lastFocusBeforeEditor = null;
    if (prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    } else if (closedNoteId) {
      const cardBtn = document.querySelector(
        '.note-card[data-note-id="' + closedNoteId + '"] [data-action="edit-note"]'
      );
      if (cardBtn && typeof cardBtn.focus === 'function') {
        cardBtn.focus();
      }
    }
  }

  async function closeEditorWithFlush() {
    if (!isEditorOpen()) return false;
    await waitForPendingImages('editor');
    const res = await flushEditorAutoSave(true);
    if (!res || !res.ok) {
      if (res && res.reason === 'error') {
        showToast('便箋儲存失敗，已保留編輯內容，請點重試', 'error');
      }
      return false;
    }
    closeEditor();
    return true;
  }

  function collectReferencedImageIdsExcept(excludeNoteId, notesList) {
    const used = new Set();
    const list = Array.isArray(notesList) ? notesList : state.notes;
    for (const note of list) {
      if (note.id === excludeNoteId) continue;
      for (const img of note.images || []) used.add(img.id);
    }
    return used;
  }

  function scheduleEditorAutoSave(immediate) {
    if (!isEditorOpen()) return;
    if (state.editor.hasConflict) return;
    if (state.editor.autoSaveTimer) {
      clearTimeout(state.editor.autoSaveTimer);
      state.editor.autoSaveTimer = null;
    }
    if (immediate) {
      flushEditorAutoSave(false);
      return;
    }
    if (state.editor.isComposing) return;
    setAutoSaveStatus('editorAutoSaveStatus', '自動儲存中…', 'saving');
    state.editor.autoSaveTimer = setTimeout(() => {
      state.editor.autoSaveTimer = null;
      flushEditorAutoSave(false);
    }, 450);
  }

  async function executeEditorSaveOnce(forceOverwrite) {
    const noteId = state.editor.noteId;
    if (!noteId) return { ok: true, reason: 'skipped' };

    if (state.editor.hasConflict && !forceOverwrite) {
      return { ok: false, reason: 'conflict' };
    }

    const isChecklist = state.editor.mode === 'checklist';
    const editorBody = isChecklist ? '' : $('editorBodyInput').value;
    const editorChecklist = isChecklist
      ? state.editor.checklist.filter((item) => item && item.text.trim())
      : [];
    const candidateData = {
      title: $('editorTitleInput').value,
      body: editorBody,
      mode: state.editor.mode,
      checklist: editorChecklist,
      color: state.editor.color,
      pinned: state.editor.pinned,
      tags: state.editor.tags,
      images: state.editor.images.map((item) => item.meta)
    };

    const nextSnapshot = serializeNoteContentSnapshot(candidateData);
    const hasUnsavedImages = state.editor.images.some((item) => !item.savedInDb);
    const hasRemovedImages = state.editor.removedImageIds.length > 0;

    if (!forceOverwrite && !hasUnsavedImages && !hasRemovedImages && nextSnapshot === state.editor.baseSnapshot) {
      setRetryButtonVisible('editorRetrySaveBtn', false);
      setAutoSaveStatus('editorAutoSaveStatus', '變更自動儲存', '');
      return { ok: true, reason: 'skipped' };
    }

    const now = Math.max(Date.now(), (state.editor.baseUpdatedAt || 0) + 1);
    const pinChanged = Boolean(state.editor.basePinned) !== Boolean(state.editor.pinned);
    const nextSortOrder = pinChanged
      ? DOMAIN.getNextTopSortOrder(state.notes, state.editor.pinned)
      : state.editor.baseSortOrder;

    const updated = DOMAIN.createNoteRecord({
      id: noteId,
      title: candidateData.title,
      body: candidateData.body,
      mode: candidateData.mode,
      checklist: candidateData.checklist,
      color: candidateData.color,
      pinned: candidateData.pinned,
      tags: candidateData.tags,
      images: candidateData.images,
      sortOrder: nextSortOrder,
      deletedAt: null,
      createdAt: state.editor.baseCreatedAt || now,
      updatedAt: now
    }, now);

    if (DOMAIN.isNoteEmpty(updated)) {
      setRetryButtonVisible('editorRetrySaveBtn', false);
      setAutoSaveStatus('editorAutoSaveStatus', '不可空白，若不要請點刪除', 'error');
      return { ok: false, reason: 'empty' };
    }

    setAutoSaveStatus('editorAutoSaveStatus', '自動儲存中…', 'saving');

    try {
      for (const item of state.editor.images) {
        if (!item.savedInDb && item.dbRecord) {
          await state.db.putImage(item.dbRecord);
          item.savedInDb = true;
        }
      }

      const saveOutcome = await state.db.saveNoteConditional(
        updated,
        forceOverwrite
          ? { requireExisting: false, allowTrashed: true }
          : { expectedUpdatedAt: state.editor.baseUpdatedAt, requireExisting: true }
      );

      if (!saveOutcome.ok) {
        showEditorConflict(saveOutcome);
        return { ok: false, reason: 'conflict', conflict: saveOutcome.conflict };
      }

      clearEditorConflict();

      if (state.editor.removedImageIds.length > 0) {
        const latestNotes = await state.db.getAllNotes();
        const usedElsewhere = collectReferencedImageIdsExcept(noteId, latestNotes);
        const safeToDelete = state.editor.removedImageIds.filter((id) => !usedElsewhere.has(id));
        state.editor.removedImageIds = [];
        await state.db.deleteImages(safeToDelete);
        for (const id of safeToDelete) cardThumbPool.revoke('card:' + id);
      }

      state.editor.baseUpdatedAt = updated.updatedAt;
      state.editor.baseCreatedAt = updated.createdAt;
      state.editor.basePinned = Boolean(updated.pinned);
      state.editor.baseSortOrder = updated.sortOrder;
      state.editor.baseSnapshot = nextSnapshot;

      await reloadNotesAndRender(true);
      if (state.editor.noteId === noteId) {
        $('editorTimestamp').textContent =
          '建立於 ' + DOMAIN.formatTimestamp(updated.createdAt) +
          ' · 最後更新 ' + DOMAIN.formatTimestamp(updated.updatedAt);
        setRetryButtonVisible('editorRetrySaveBtn', false);
        setAutoSaveStatus('editorAutoSaveStatus', '已自動儲存', 'saved');
      }
      return { ok: true, reason: 'saved', note: updated };
    } catch (err) {
      setRetryButtonVisible('editorRetrySaveBtn', true);
      setAutoSaveStatus('editorAutoSaveStatus', '儲存失敗，請點重試或檢查空間', 'error');
      return { ok: false, reason: 'error', error: err };
    }
  }

  function flushEditorAutoSave(commitPendingTag, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (state.editor.autoSaveTimer) {
      clearTimeout(state.editor.autoSaveTimer);
      state.editor.autoSaveTimer = null;
    }
    if (!state.editor.noteId) {
      return Promise.resolve({ ok: true, reason: 'skipped' });
    }

    if (commitPendingTag) {
      const pendingTagText = $('editorTagInput').value.trim();
      if (pendingTagText) {
        appendTagsToArray(state.editor.tags, pendingTagText);
        $('editorTagInput').value = '';
        renderEditorDraftUI();
      }
    }

    if (opts.forceOverwrite) {
      state.editor.pendingForceOverwrite = true;
    }

    if (state.editor.activeSavePromise) {
      state.editor.pendingSave = true;
      return state.editor.activeSavePromise;
    }

    const runLoop = async () => {
      let lastResult = { ok: true, reason: 'skipped' };
      try {
        do {
          state.editor.pendingSave = false;
          const force = state.editor.pendingForceOverwrite;
          state.editor.pendingForceOverwrite = false;
          lastResult = await executeEditorSaveOnce(force);
          if (!lastResult.ok) {
            state.editor.pendingSave = false;
            state.editor.pendingForceOverwrite = false;
            break;
          }
        } while (state.editor.pendingSave || state.editor.pendingForceOverwrite);
      } finally {
        state.editor.isSaving = false;
        state.editor.activeSavePromise = null;
      }
      return lastResult;
    };

    state.editor.isSaving = true;
    state.editor.activeSavePromise = runLoop();
    return state.editor.activeSavePromise;
  }

  async function handleEditorConflictSaveCopy() {
    if (!isEditorOpen()) return;
    await waitForPendingImages('editor');
    const pendingTagText = $('editorTagInput').value.trim();
    if (pendingTagText) {
      appendTagsToArray(state.editor.tags, pendingTagText);
      $('editorTagInput').value = '';
      renderEditorDraftUI();
    }

    const isChecklist = state.editor.mode === 'checklist';
    const editorBody = isChecklist ? '' : $('editorBodyInput').value;
    const editorChecklist = isChecklist
      ? state.editor.checklist.filter((item) => item && item.text.trim())
      : [];
    const now = Date.now();
    const latestNotes = await state.db.getAllNotes();
    const copyRecord = DOMAIN.createNoteRecord({
      id: DOMAIN.generateId('note'),
      title: $('editorTitleInput').value,
      body: editorBody,
      mode: state.editor.mode,
      checklist: editorChecklist,
      color: state.editor.color,
      pinned: state.editor.pinned,
      tags: state.editor.tags,
      images: state.editor.images.map((item) => item.meta),
      sortOrder: DOMAIN.getNextTopSortOrder(latestNotes, state.editor.pinned),
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    }, now);

    if (DOMAIN.isNoteEmpty(copyRecord)) {
      setAutoSaveStatus('editorAutoSaveStatus', '目前內容為空，無法另存為新便箋', 'error');
      return;
    }

    try {
      for (const item of state.editor.images) {
        if (!item.savedInDb && item.dbRecord) {
          await state.db.putImage(item.dbRecord);
          item.savedInDb = true;
        }
      }
      await state.db.saveNote(copyRecord);
      closeEditor();
      await reloadNotesAndRender();
      showToast('已另存為新便箋，原本分頁內容已完整保留', 'success');
    } catch {
      showToast('另存新便箋失敗，請檢查本機空間後重試', 'error');
    }
  }

  async function handleEditorConflictReload() {
    if (!isEditorOpen()) return;
    const noteId = state.editor.noteId;
    const conflictType = state.editor.conflictState && state.editor.conflictState.conflict;
    if (conflictType === 'trashed' || conflictType === 'deleted') {
      closeEditor();
      await reloadNotesAndRender();
      showToast('已放棄目前修改並同步最新狀態');
      return;
    }
    await reloadNotesAndRender();
    await openEditor(noteId, { skipFlush: true, forceReload: true });
    showToast('已載入最新版本');
  }

  async function handleEditorConflictOverwrite() {
    if (!isEditorOpen()) return;
    await waitForPendingImages('editor');
    const res = await flushEditorAutoSave(true, { forceOverwrite: true });
    if (res && res.ok) {
      showToast('已以目前內容覆蓋儲存', 'success');
    } else if (res && res.reason === 'error') {
      showToast('覆蓋儲存失敗，請檢查空間後重試', 'error');
    }
  }

  async function handleEditorDeleteClick() {
    const noteId = state.editor.noteId;
    if (!noteId) return;
    await waitForPendingImages('editor');
    const result = await flushEditorAutoSave(true);
    if (!result.ok && result.reason !== 'empty') return;
    if (state.editor.noteId !== noteId) return;
    closeEditor();
    await moveNoteToTrash(noteId);
  }

  function clearPermDeleteConfirm() {
    if (state.permDeleteConfirmTimer) {
      clearTimeout(state.permDeleteConfirmTimer);
      state.permDeleteConfirmTimer = null;
    }
    state.permDeleteConfirmId = null;
  }

  function resetEmptyTrashBtn() {
    if (state.emptyTrashConfirmTimer) {
      clearTimeout(state.emptyTrashConfirmTimer);
      state.emptyTrashConfirmTimer = null;
    }
    state.emptyTrashConfirmSnapshot = null;
    const btn = $('emptyTrashBtn');
    if (btn) {
      btn.setAttribute('data-confirm-step', '0');
      btn.textContent = '清空垃圾桶';
    }
  }

  async function applyCardChange(plan) {
    try {
      const changes = await state.db.changeCards(plan);
      if (changes) for (const id of changes.imageIds) cardThumbPool.revoke('card:' + id);
      await reloadNotesAndRender(true);
      if (!changes) showToast('便箋狀態已改變，已重新載入，請確認後再操作');
      return changes;
    } catch {
      await reloadNotesAndRender(true).catch(() => {});
      showToast('無法更新便箋，請檢查本機儲存空間後重試', 'error');
      return null;
    }
  }

  async function updateCard(noteId, trashed, getFields) {
    if (state.composer.draftNoteId === noteId && !await finishComposerNote()) return null;
    return applyCardChange(notes => {
      const current = notes.find(n => n.id === noteId);
      if (!current || DOMAIN.isNoteTrashed(current) !== trashed) return null;
      const fields = getFields(current, notes);
      if (!fields) return null;
      const updatedAt = Math.max(Date.now(), current.updatedAt + 1);
      return { put: [{ ...current, ...fields, updatedAt }] };
    });
  }

  async function moveNoteToTrash(noteId) {
    const changes = await updateCard(noteId, false, () => ({ deletedAt: Date.now(), pinned: false }));
    if (!changes) return;

    showToast('已移至垃圾桶', '', {
      actionLabel: '復原',
      durationMs: 5000,
      onAction: () => restoreNoteFromTrash(noteId)
    });
  }

  async function restoreNoteFromTrash(noteId) {
    const changes = await updateCard(noteId, true, (_, notes) => ({
      deletedAt: null, sortOrder: DOMAIN.getNextTopSortOrder(notes, false)
    }));
    if (changes) showToast('已復原便箋', 'success');
  }

  // 只刪除確認當時仍在垃圾桶、且內容與刪除時間皆未改變的便箋。
  function purgeTrash(targets) {
    const expected = new Map(targets.map(n => [n.id, n]));
    return applyCardChange(notes => {
      const remove = notes.filter(n => {
        const old = expected.get(n.id);
        return old && DOMAIN.isNoteTrashed(n) && n.deletedAt === old.deletedAt &&
          n.updatedAt === old.updatedAt;
      });
      return remove.length && remove.length === targets.length ? { remove } : null;
    });
  }

  async function handlePermDeleteClick(noteId) {
    if (state.permDeleteConfirmId !== noteId) {
      clearPermDeleteConfirm();
      state.permDeleteConfirmId = noteId;
      renderNotesBoard();
      state.permDeleteConfirmTimer = setTimeout(() => {
        if (state.permDeleteConfirmId === noteId) {
          clearPermDeleteConfirm();
          renderNotesBoard();
        }
      }, 3500);
      return;
    }
    clearPermDeleteConfirm();
    const target = state.notes.find(n => n.id === noteId);
    if (target && await purgeTrash([target])) showToast('已永久刪除便箋', 'success');
  }

  async function handleEmptyTrashClick() {
    const btn = $('emptyTrashBtn');
    const step = Number(btn.getAttribute('data-confirm-step') || '0');
    const scope = getTrashScopeStats();
    if (scope.trashedTotal === 0) {
      resetEmptyTrashBtn();
      return;
    }

    const snap = state.emptyTrashConfirmSnapshot;
    const scopeMatches = Boolean(
      snap &&
      snap.total === scope.trashedTotal &&
      snap.visible === scope.visibleTrashed
    );

    if (step === 0 || !scopeMatches) {
      resetEmptyTrashBtn();
      state.emptyTrashConfirmSnapshot = {
        total: scope.trashedTotal,
        visible: scope.visibleTrashed
      };
      const hiddenCount = Math.max(0, scope.trashedTotal - scope.visibleTrashed);
      btn.setAttribute('data-confirm-step', '1');
      btn.textContent = hiddenCount > 0
        ? '確定永久清空全部 ' + scope.trashedTotal + ' 則（含未顯示 ' + hiddenCount + ' 則）？'
        : '確定永久清空全部 ' + scope.trashedTotal + ' 則？';
      state.emptyTrashConfirmTimer = setTimeout(resetEmptyTrashBtn, 4500);
      return;
    }

    resetEmptyTrashBtn();
    const trashedNotes = state.notes.filter((n) => DOMAIN.isNoteTrashed(n));
    if (await purgeTrash(trashedNotes)) {
      showToast('已清空垃圾桶（永久刪除 ' + trashedNotes.length + ' 則）', 'success');
    }
  }

  async function toggleCheckItemOnCard(noteId, checkId, checked) {
    await updateCard(noteId, false, note => {
      if (note.mode !== 'checklist' || !note.checklist.some(item => item.id === checkId)) return null;
      return { checklist: note.checklist.map(item => item.id === checkId ? { ...item, done: checked } : item) };
    });
  }

  /* ------------------------------------------------------------------------
     統一設定彈窗（頁籤 1：資料與備份 ／ 頁籤 2：Telegram 轉傳）
     ------------------------------------------------------------------------ */
  function setSettingsModalTab(tabName) {
    const isTelegram = tabName === 'telegram';
    const dataTab = $('settingsTabData');
    const tgTab = $('settingsTabTelegram');
    const dataPanel = $('settingsPanelData');
    const tgPanel = $('settingsPanelTelegram');
    const dataFooter = $('settingsDataFooter');
    const tgFooter = $('settingsTgFooter');
    const modalBody = $('settingsModalBody');

    if (dataTab && tgTab) {
      dataTab.classList.toggle('is-active', !isTelegram);
      dataTab.setAttribute('aria-selected', String(!isTelegram));
      tgTab.classList.toggle('is-active', isTelegram);
      tgTab.setAttribute('aria-selected', String(isTelegram));
    }
    if (dataPanel) dataPanel.classList.toggle('hidden', isTelegram);
    if (tgPanel) tgPanel.classList.toggle('hidden', !isTelegram);
    if (dataFooter) dataFooter.classList.toggle('hidden', isTelegram);
    if (tgFooter) tgFooter.classList.toggle('hidden', !isTelegram);
    if (modalBody) modalBody.scrollTop = 0;
  }

  function hydrateTelegramForm() {
    const s = TELEGRAM.getSettings();
    const tokenEl = $('tgBotTokenInput');
    const chatIdEl = $('tgChatIdInput');
    const rememberEl = $('tgRememberInput');
    if (tokenEl) tokenEl.value = s.botToken || '';
    if (chatIdEl) chatIdEl.value = s.chatId || '';
    if (rememberEl) rememberEl.checked = Boolean(s.remember);
  }

  function setTgStatusMsg(text, tone) {
    const msg = $('tgStatusMsg');
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = 'tg-status-msg' + (tone === 'ok' ? ' is-ok' : tone === 'error' ? ' is-error' : '');
  }

  function clearDetectedChats() {
    const wrap = $('tgDetectedChats');
    if (!wrap) return;
    wrap.textContent = '';
    wrap.classList.add('hidden');
  }

  function renderDetectedChats(chats, selectedId) {
    const wrap = $('tgDetectedChats');
    if (!wrap) return;
    wrap.textContent = '';
    if (!Array.isArray(chats) || chats.length <= 1) {
      wrap.classList.add('hidden');
      return;
    }
    for (const chat of chats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tg-chat-chip' + (chat.id === selectedId ? ' is-selected' : '');
      btn.setAttribute('data-chat-id', chat.id);
      btn.textContent = chat.label + '（' + chat.id + '）';
      btn.addEventListener('click', () => {
        $('tgChatIdInput').value = chat.id;
        renderDetectedChats(chats, chat.id);
        setTgStatusMsg('已選取目標對話：' + chat.label + '（' + chat.id + '）', 'ok');
      });
      wrap.appendChild(btn);
    }
    wrap.classList.remove('hidden');
  }

  function openSettingsModal(initialTab, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const tab = initialTab === 'telegram' ? 'telegram' : 'data';
    state.pendingTelegramNoteId = opts.pendingNoteId || null;

    renderFolderSyncUI();
    if (state.folderSync.lastError) {
      setFolderSyncStatusMsg(state.folderSync.lastError, 'error');
    } else {
      setFolderSyncStatusMsg('', '');
    }

    hydrateTelegramForm();
    clearDetectedChats();
    setTgStatusMsg(
      state.pendingTelegramNoteId ? '填妥 Bot Token 與 Chat ID 並儲存，即可立刻傳送該則便箋。' : '',
      ''
    );
    const guideDetails = $('tgGuideDetails');
    if (guideDetails) guideDetails.open = false;

    setSettingsModalTab(tab);
    $('settingsModal').classList.remove('hidden');
    document.body.classList.add('modal-open');

    if (tab === 'telegram') {
      const tokenEl = $('tgBotTokenInput');
      if (tokenEl) tokenEl.focus();
    } else {
      const firstBtn = state.folderSync.supported ? $('folderPickDefaultBtn') : $('exportBackupBtn');
      if (firstBtn) firstBtn.focus();
    }
  }

  function closeSettingsModal() {
    $('settingsModal').classList.add('hidden');
    state.pendingTelegramNoteId = null;
    if (!document.querySelector('.modal-backdrop:not(.hidden)') && !lightbox.isOpen()) {
      document.body.classList.remove('modal-open');
    }
  }

  function openTelegramModal(pendingNoteId) {
    openSettingsModal('telegram', { pendingNoteId: pendingNoteId || null });
  }

  function closeTelegramModal() {
    closeSettingsModal();
  }

  async function handleTelegramDetectChatId() {
    const msg = $('tgStatusMsg');
    const btn = $('tgDetectChatIdBtn');
    const token = $('tgBotTokenInput').value.trim();
    clearDetectedChats();
    msg.textContent = '正在查詢最近對話紀錄…';
    msg.className = 'tg-status-msg';
    if (btn) btn.disabled = true;
    try {
      const chats = await TELEGRAM.detectChatIds({ botToken: token });
      const first = chats[0];
      $('tgChatIdInput').value = first.id;
      renderDetectedChats(chats, first.id);
      msg.textContent = chats.length === 1
        ? '已自動填入 Chat ID：' + first.id + '（' + first.label + '）'
        : '偵測到 ' + chats.length + ' 個對話，已填入最新一筆（可點下方項目切換）：' + first.label;
      msg.className = 'tg-status-msg is-ok';
    } catch (err) {
      msg.textContent = err && err.message ? err.message : '自動抓取 Chat ID 失敗';
      msg.className = 'tg-status-msg is-error';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleTelegramTest() {
    const msg = $('tgStatusMsg');
    const token = $('tgBotTokenInput').value.trim();
    msg.textContent = '連線測試中…';
    msg.className = 'tg-status-msg';
    try {
      const info = await TELEGRAM.testConnection({ botToken: token });
      msg.textContent = '連線成功：' + info.username + (info.firstName ? '（' + info.firstName + '）' : '');
      msg.className = 'tg-status-msg is-ok';
    } catch (err) {
      msg.textContent = err && err.message ? err.message : '連線失敗';
      msg.className = 'tg-status-msg is-error';
    }
  }

  async function handleTelegramSave() {
    const botToken = $('tgBotTokenInput').value.trim();
    const chatId = $('tgChatIdInput').value.trim();
    const remember = $('tgRememberInput').checked;
    const msg = $('tgStatusMsg');

    if (!botToken || !chatId) {
      msg.textContent = '請同時輸入 Bot Token 與目標 Chat ID。';
      msg.className = 'tg-status-msg is-error';
      return;
    }

    TELEGRAM.saveSettings({ botToken, chatId, remember });
    if (
      remember &&
      FOLDER_SYNC &&
      state.folderSync.handle &&
      state.folderSync.syncTelegram &&
      (state.folderSync.status === 'synced' || state.folderSync.status === 'syncing')
    ) {
      FOLDER_SYNC.writeTelegramSettingsToFolder(state.folderSync.handle, { botToken, chatId }).catch(() => {});
    }
    const pendingId = state.pendingTelegramNoteId;
    closeTelegramModal();
    showToast(
      remember
        ? (state.folderSync.syncTelegram && state.folderSync.status === 'synced'
            ? '已儲存 Telegram 設定並同步至 tg-settings.local.json'
            : '已儲存 Telegram 設定（本機記憶）')
        : '已套用 Telegram 設定（僅本次分頁有效）',
      'success'
    );

    if (pendingId) {
      await handleSendNoteToTelegram(pendingId);
    }
  }

  function handleTelegramClear() {
    TELEGRAM.clearSettings();
    if (
      FOLDER_SYNC &&
      state.folderSync.handle &&
      state.folderSync.syncTelegram &&
      (state.folderSync.status === 'synced' || state.folderSync.status === 'syncing')
    ) {
      FOLDER_SYNC.removeTelegramSettingsFromFolder(state.folderSync.handle).catch(() => {});
    }
    $('tgBotTokenInput').value = '';
    $('tgChatIdInput').value = '';
    $('tgRememberInput').checked = false;
    clearDetectedChats();
    const msg = $('tgStatusMsg');
    msg.textContent = '已清除本機儲存的 Telegram 憑證。';
    msg.className = 'tg-status-msg is-ok';
  }

  async function copyCardText(noteId) {
    try {
      if (state.composer.draftNoteId === noteId) {
        await waitForPendingImages('composer');
        if (!(await flushComposerAutoSave(true)).ok) return;
        if (state.composer.draftNoteId !== noteId) return;
      }
      const note = await state.db.getNote(noteId);
      if (!note || DOMAIN.isNoteTrashed(note)) {
        await reloadNotesAndRender(true);
        showToast('這則便箋已移除，請重新選取');
        return;
      }
      const content = note.mode === 'checklist' ? DOMAIN.checklistToText(note.checklist) : note.body;
      if (!content && !note.title) return showToast('這則便箋沒有可複製的文字');
      await navigator.clipboard.writeText(content || note.title);
      showToast(content ? '已複製完整內容' : '已複製標題', 'success');
    } catch {
      showToast('無法直接複製，請開啟便箋後選取文字複製', 'error');
    }
  }

  async function handleSendNoteToTelegram(noteId, triggerBtn) {
    if (!TELEGRAM.isConfigured()) {
      openTelegramModal(noteId);
      return;
    }

    const note = state.notes.find((n) => n.id === noteId);
    if (!note) return;

    const origText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = '傳送中…';
    }

    try {
      const res = await TELEGRAM.sendNoteToTelegram(
        note,
        (meta) => state.db.getImage(meta.id)
      );
      const parts = [];
      if (res.sentText) parts.push('文字');
      if (res.sentImages > 0) parts.push(res.sentImages + ' 張圖片');
      showToast('已傳送到 Telegram（' + parts.join('＋') + '）', 'success');
    } catch (err) {
      showToast(err && err.message ? err.message : '傳送到 Telegram 失敗', 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText;
      }
    }
  }

  async function togglePinOnCard(noteId) {
    const shown = state.notes.find(n => n.id === noteId);
    if (!shown) return;
    const pinned = !shown.pinned;
    const changes = await updateCard(noteId, false, (_, notes) => ({
      pinned, sortOrder: DOMAIN.getNextTopSortOrder(notes, pinned)
    }));
    if (changes) showToast(pinned ? '已釘選置頂' : '已取消釘選', 'success');
  }

  function openLightboxForNote(noteId, imageIndex) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note || !Array.isArray(note.images) || note.images.length === 0) return;
    lightbox.open(note.images, imageIndex, async (meta) => state.db.getImage(meta.id));
  }

  /* ------------------------------------------------------------------------
     ZIP 匯出備份與驗證預覽合併還原
     ------------------------------------------------------------------------ */
  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function composerHasPendingInput() {
    return Boolean(
      state.composer.draftNoteId ||
      state.composer.autoSaveTimer ||
      state.composer.activeSavePromise ||
      state.composer.pendingImageTasks.size > 0 ||
      $('composerTitleInput').value.trim() ||
      $('composerBodyInput').value.trim() ||
      $('composerTagInput').value.trim() ||
      state.composer.images.length > 0 ||
      state.composer.checklist.some((item) => item && item.text && item.text.trim())
    );
  }

  async function flushPendingDraftsBeforeExport() {
    await waitForPendingImages('editor');
    await waitForPendingImages('composer');

    if (isEditorOpen()) {
      const edRes = await flushEditorAutoSave(true);
      if (!edRes || !edRes.ok) {
        showToast('目前編輯中的便箋尚未儲存成功，已中止匯出，請先處理儲存錯誤', 'error');
        return false;
      }
    }

    if (composerHasPendingInput()) {
      const compRes = await flushComposerAutoSave(true);
      if (!compRes || !compRes.ok) {
        showToast('底部草稿尚未儲存成功，已中止匯出，請先處理儲存錯誤', 'error');
        return false;
      }
    }
    return true;
  }

  async function handleExportBackup() {
    if (state.isExporting) return;
    state.isExporting = true;
    const btn = $('exportBackupBtn');
    const preBtn = $('importPreBackupBtn');
    if (btn) btn.disabled = true;
    if (preBtn) preBtn.disabled = true;
    try {
      const flushed = await flushPendingDraftsBeforeExport();
      if (!flushed) return;

      const metaBefore = await state.db.getBackupMeta();
      const res = await BACKUP.exportBackupZip(state.db);
      triggerBlobDownload(res.blob, res.filename);

      const missingCount = Array.isArray(res.missingImages) ? res.missingImages.length : 0;
      if (missingCount > 0) {
        state.backupMeta = await state.db.getBackupMeta();
        renderStorageStatus();
        showToast(
          '已匯出部分備份（' + res.noteCount + ' 則便箋、' + res.imageCount +
          ' 張圖片），但缺少 ' + missingCount + ' 張圖片原檔，未標記為完整備份',
          'error',
          { durationMs: 5500 }
        );
        return;
      }

      const markRes = await state.db.markBackedUpIfUnchanged(
        res.exportedAt,
        metaBefore.dirtyChanges,
        metaBefore.lastChangedAt
      );
      state.backupMeta = await state.db.getBackupMeta();
      renderStorageStatus();
      if (markRes && !markRes.clearedDirty) {
        showToast(
          '已匯出備份（' + res.noteCount + ' 則便箋、' + res.imageCount +
          ' 張圖片）；匯出期間有新變更，請留意待備份狀態',
          'success',
          { durationMs: 4500 }
        );
      } else {
        showToast(
          '已匯出備份（' + res.noteCount + ' 則便箋、' + res.imageCount + ' 張圖片）',
          'success'
        );
      }
    } catch (err) {
      showToast(err && err.message ? err.message : '匯出備份失敗', 'error', { durationMs: 5500 });
    } finally {
      state.isExporting = false;
      if (btn) btn.disabled = false;
      if (preBtn) preBtn.disabled = false;
    }
  }

  async function handleImportFileSelected(file) {
    if (!file) return;
    try {
      const latestNotes = await state.db.getAllNotes();
      state.notes = latestNotes;
      const inspection = await BACKUP.inspectBackupZip(file, latestNotes, { db: state.db });
      state.pendingImport = inspection;

      const exportedText = inspection.exportedAt
        ? '備份時間：' + DOMAIN.formatTimestamp(inspection.exportedAt)
        : '備份時間：未標記';
      const repairCount = inspection.repairImageCount || 0;
      const totalImageCount = inspection.foundImageCount + repairCount;

      $('importFileInfo').textContent = '檔案：' + inspection.filename + '（' + exportedText + '）';
      $('importAddCount').textContent = String(inspection.plan.summary.addCount);
      $('importUpdateCount').textContent = String(inspection.plan.summary.updateCount);
      $('importSkipCount').textContent = String(inspection.plan.summary.skipCount);
      $('importImageCount').textContent = String(totalImageCount);

      const repairSub = $('importRepairSub');
      if (repairSub) {
        if (repairCount > 0) {
          repairSub.textContent = inspection.foundImageCount > 0
            ? '含補回缺圖 ' + repairCount + ' 張'
            : '可補回缺圖 ' + repairCount + ' 張';
          repairSub.classList.remove('hidden');
        } else {
          repairSub.textContent = '';
          repairSub.classList.add('hidden');
        }
      }

      const warnings = [];
      if (inspection.skippedInvalid > 0) {
        warnings.push('已自動略過 ' + inspection.skippedInvalid + ' 筆空白或異常格式便箋。');
      }
      if (inspection.missingImageCount > 0) {
        warnings.push('備份包內缺少 ' + inspection.missingImageCount + ' 張對應圖片原檔，文字仍會正常匯入。');
      }
      const warnBox = $('importWarningBox');
      if (warnings.length > 0) {
        warnBox.textContent = warnings.join(' ');
        warnBox.classList.remove('hidden');
      } else {
        warnBox.classList.add('hidden');
      }

      const hasNoteChanges =
        inspection.plan.summary.addCount > 0 || inspection.plan.summary.updateCount > 0;
      const nothingToImport = !hasNoteChanges && repairCount === 0;
      $('importConfirmBtn').disabled = nothingToImport;
      if (nothingToImport) {
        $('importConfirmBtn').textContent = '無需更新（本機已是最新）';
      } else if (!hasNoteChanges && repairCount > 0) {
        $('importConfirmBtn').textContent = '補回遺失圖片（' + repairCount + ' 張）';
      } else {
        $('importConfirmBtn').textContent = '確認合併匯入';
      }

      if (!$('settingsModal').classList.contains('hidden')) {
        closeSettingsModal();
      }
      $('importModal').classList.remove('hidden');
      document.body.classList.add('modal-open');
    } catch (err) {
      showToast(err && err.message ? err.message : '無法讀取備份檔', 'error', { durationMs: 5500 });
    }
  }

  function closeImportModal() {
    $('importModal').classList.add('hidden');
    state.pendingImport = null;
    if (!document.querySelector('.modal-backdrop:not(.hidden)') && !lightbox.isOpen()) {
      document.body.classList.remove('modal-open');
    }
  }

  async function confirmImportBackup() {
    if (!state.pendingImport) return;
    const btn = $('importConfirmBtn');
    btn.disabled = true;
    btn.textContent = '匯入中…';
    try {
      const currentInspection = state.pendingImport;
      const result = await BACKUP.applyBackupPlan(currentInspection, state.db, IMAGES);
      cardThumbPool.revokeAll();
      await reloadNotesAndRender();

      if (isEditorOpen() && state.editor.noteId) {
        const freshOpenNote = state.notes.find((n) => n.id === state.editor.noteId);
        if (!freshOpenNote || DOMAIN.isNoteTrashed(freshOpenNote)) {
          closeEditor();
        } else if (freshOpenNote.updatedAt !== state.editor.baseUpdatedAt) {
          const isChecklist = state.editor.mode === 'checklist';
          const curSnapshot = serializeNoteContentSnapshot({
            title: $('editorTitleInput').value,
            body: isChecklist ? '' : $('editorBodyInput').value,
            mode: state.editor.mode,
            checklist: isChecklist ? state.editor.checklist : [],
            color: state.editor.color,
            pinned: state.editor.pinned,
            tags: state.editor.tags,
            images: state.editor.images.map((item) => item.meta)
          });
          const hasLocalUnsaved =
            curSnapshot !== state.editor.baseSnapshot ||
            state.editor.images.some((item) => !item.savedInDb) ||
            state.editor.removedImageIds.length > 0;
          if (!hasLocalUnsaved) {
            await openEditor(freshOpenNote.id, { skipFlush: true, forceReload: true });
          }
        }
      }

      const retryRefIds = result.failedReferencedImageIds || [];
      const retryRepairIds = result.failedRepairImageIds || [];
      const retryTotal = retryRefIds.length + retryRepairIds.length;

      if (retryTotal > 0) {
        state.pendingImport = Object.assign({}, currentInspection, {
          plan: Object.assign({}, currentInspection.plan, {
            toAdd: [],
            toUpdate: [],
            toSkip: [],
            referencedImageIds: retryRefIds
          }),
          repairImageIds: retryRepairIds,
          repairImageCount: retryRepairIds.length
        });

        const warnBox = $('importWarningBox');
        warnBox.textContent =
          '有 ' + retryTotal + ' 張圖片還原失敗（可能是本機儲存空間不足或檔案損毀）。已成功的便箋與圖片均已保存，可按下方按鈕僅重試失敗圖片。';
        warnBox.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = '重試失敗圖片（' + retryTotal + ' 張）';
        showToast(
          '匯入部分完成：有 ' + retryTotal + ' 張圖片失敗，請確認空間後重試',
          'error',
          { durationMs: 5500 }
        );
        return;
      }

      closeImportModal();
      const parts = [];
      if (result.addedCount > 0) parts.push('新增 ' + result.addedCount + ' 則');
      if (result.updatedCount > 0) parts.push('更新 ' + result.updatedCount + ' 則');
      if (result.importedImages > 0) parts.push('還原 ' + result.importedImages + ' 張圖片');
      if (result.repairedImages > 0) parts.push('補回 ' + result.repairedImages + ' 張缺圖');
      if (result.missingInZipImages > 0) parts.push('備份缺少 ' + result.missingInZipImages + ' 張原圖');
      const summaryText = parts.length > 0 ? parts.join('、') : '完成同步';
      showToast('匯入完成：' + summaryText, result.missingInZipImages > 0 ? '' : 'success');
    } catch (err) {
      showToast(err && err.message ? err.message : '匯入失敗', 'error');
      btn.disabled = false;
      btn.textContent = '重試合併匯入';
    }
  }

  /* ------------------------------------------------------------------------
     本機資料夾自動同步（支援預設「文件」與自選路徑雙模式）
     ------------------------------------------------------------------------ */
  function setFolderSyncStatusMsg(text, tone) {
    const el = $('folderSyncStatusMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'tg-status-msg' + (tone === 'ok' ? ' is-ok' : tone === 'error' ? ' is-error' : '');
  }

  function renderFolderSyncUI() {
    const fs = state.folderSync;
    const banner = $('folderSyncBanner');
    const bannerText = $('folderSyncBannerText');

    if (banner) {
      const shouldShowBanner =
        fs.supported &&
        fs.status === 'needs_permission' &&
        Boolean(fs.handle) &&
        !fs.bannerDismissed;
      banner.classList.toggle('hidden', !shouldShowBanner);
      if (shouldShowBanner && bannerText) {
        bannerText.textContent =
          '📂 上次同步資料夾「' + (fs.folderName || '本機便箋資料') + '」已記住，點一下即可恢復自動寫入硬碟。';
      }
    }

    // 設定彈窗內「資料與備份」與「Telegram 轉傳」同步區塊狀態更新
    const statePill = $('folderSyncStatePill');
    const folderNameEl = $('folderSyncFolderName');
    const modeEl = $('folderSyncModeLabel');
    const lastTimeEl = $('folderSyncLastTime');
    const persistEl = $('folderPersistState');
    const unsupportedBox = $('folderSyncUnsupportedBox');
    const pathChoices = $('folderSyncPathChoices');
    const tgRow = $('folderSyncTgRow');
    const tgCheckbox = $('folderSyncTgCheckbox');
    const tgHint = $('folderSyncTgHint');
    const activeActions = $('folderSyncActiveActions');
    const reconnectBtn = $('folderReconnectBtn');
    const syncNowBtn = $('folderSyncNowBtn');

    if (statePill) {
      statePill.className = 'folder-status-value';
      if (!fs.supported) {
        statePill.textContent = '目前瀏覽器不支援';
        statePill.classList.add('is-warn');
      } else if (fs.status === 'synced') {
        statePill.textContent = '✅ 已連結（即時自動寫入）';
        statePill.classList.add('is-ok');
      } else if (fs.status === 'syncing') {
        statePill.textContent = '⏳ 同步中…';
        statePill.classList.add('is-warn');
      } else if (fs.status === 'needs_permission') {
        statePill.textContent = '⚠ 待點擊恢復授權';
        statePill.classList.add('is-warn');
      } else if (fs.status === 'error') {
        statePill.textContent = '❌ 同步失敗（請重試或重選）';
        statePill.classList.add('is-error');
      } else {
        statePill.textContent = '尚未連結';
      }
    }

    if (folderNameEl) {
      folderNameEl.textContent = fs.folderName || '—';
    }
    if (modeEl) {
      modeEl.textContent = fs.folderName
        ? (fs.preset === 'custom' ? '自選路徑（D 槽／桌面／隨身碟）' : '預設位置（文件資料夾）')
        : '—';
    }
    if (lastTimeEl) {
      lastTimeEl.textContent = fs.lastSyncedAt ? DOMAIN.formatTimestamp(fs.lastSyncedAt) : '尚未同步';
    }
    if (persistEl) {
      persistEl.className = 'folder-status-value';
      if (!fs.persistSupported) {
        persistEl.textContent = '瀏覽器不支援查詢';
      } else if (fs.persisted) {
        persistEl.textContent = '✅ 已啟用持久儲存保護';
        persistEl.classList.add('is-ok');
      } else {
        persistEl.textContent = '⚠ 一般模式（強烈建議連結資料夾）';
        persistEl.classList.add('is-warn');
      }
    }

    if (unsupportedBox) {
      unsupportedBox.textContent = fs.unsupportedReason || '';
      unsupportedBox.classList.toggle('hidden', fs.supported);
    }
    if (pathChoices) {
      pathChoices.classList.toggle('hidden', !fs.supported);
    }
    const hasHandle = Boolean(fs.supported && fs.handle);
    if (tgRow) {
      tgRow.classList.toggle('hidden', !fs.supported);
      tgRow.classList.toggle('is-disabled', fs.supported && !hasHandle);
    }
    if (tgCheckbox) {
      tgCheckbox.disabled = !hasHandle;
      tgCheckbox.checked = hasHandle && Boolean(fs.syncTelegram);
    }
    if (tgHint) {
      tgHint.classList.toggle('hidden', !fs.supported || hasHandle);
    }
    if (activeActions) {
      activeActions.classList.toggle('hidden', !hasHandle);
    }
    if (reconnectBtn) {
      reconnectBtn.classList.toggle('hidden', !(hasHandle && (fs.status === 'needs_permission' || fs.status === 'error')));
    }
    if (syncNowBtn) {
      syncNowBtn.classList.toggle('hidden', !(hasHandle && fs.status === 'synced'));
    }

    renderStorageStatus();
  }

  function openFolderSyncModal() {
    openSettingsModal('data');
  }

  function closeFolderSyncModal() {
    closeSettingsModal();
  }

  async function flushPendingDraftsBeforeFolderSync() {
    if (state.composer.autoSaveTimer || state.composer.activeSavePromise) {
      await flushComposerAutoSave(false).catch(() => {});
    }
    if (state.editor.autoSaveTimer || state.editor.activeSavePromise) {
      await flushEditorAutoSave(false).catch(() => {});
    }
  }

  async function performFolderBidirectionalSync(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const fs = state.folderSync;
    if (!FOLDER_SYNC || !fs.supported || !fs.handle) return false;

    if (fs.timer) {
      clearTimeout(fs.timer);
      fs.timer = null;
    }

    fs.status = 'syncing';
    fs.lastError = '';
    renderFolderSyncUI();
    setFolderSyncStatusMsg('正在安全比對並同步本機資料夾…', '');

    try {
      await flushPendingDraftsBeforeFolderSync();
      const metaBefore = await state.db.getBackupMeta();
      const result = await FOLDER_SYNC.syncFolderBidirectional(fs.handle, state.db, IMAGES);
      const tgResult = await FOLDER_SYNC.syncTelegramSettingsWithFolder(fs.handle, TELEGRAM, {
        allowWrite: fs.syncTelegram
      });
      if (tgResult.action === 'restored') {
        fs.syncTelegram = true;
        hydrateTelegramForm();
      }

      fs.status = 'synced';
      fs.initialSynced = true;
      fs.lastSyncedAt = result.syncedAt;
      fs.bannerDismissed = false;
      fs.lastError = '';

      await FOLDER_SYNC.saveStoredFolderMeta(state.db, fs.handle, {
        name: fs.folderName,
        preset: fs.preset,
        syncTelegram: fs.syncTelegram,
        lastSyncedAt: fs.lastSyncedAt
      });

      if (!result.missingImages || result.missingImages.length === 0) {
        await state.db.markBackedUpIfUnchanged(
          result.syncedAt,
          metaBefore.dirtyChanges,
          metaBefore.lastChangedAt
        );
      }

      await reloadNotesAndRender(false, { skipFolderAutoSync: true });
      renderFolderSyncUI();

      const parts = [];
      if (result.addedCount > 0) parts.push('載回 ' + result.addedCount + ' 則便箋');
      if (result.updatedCount > 0) parts.push('更新 ' + result.updatedCount + ' 則');
      if (result.importedImages > 0) parts.push('還原 ' + result.importedImages + ' 張圖片');
      if (result.repairedImages > 0) parts.push('補回 ' + result.repairedImages + ' 張缺圖');
      if (result.writtenImages > 0) parts.push('寫入 ' + result.writtenImages + ' 張圖片');
      if (tgResult.action === 'restored') parts.push('已載回 TG 設定');
      if (tgResult.action === 'written') parts.push('已同步 TG 設定');
      const detail = parts.length > 0 ? parts.join('、') : '共 ' + result.noteCount + ' 則便箋已對齊';
      const summaryMsg = '已同步「' + fs.folderName + '」：' + detail;
      setFolderSyncStatusMsg(summaryMsg, 'ok');
      if (!opts.silent) {
        showToast(summaryMsg, 'success');
      }
      return true;
    } catch (err) {
      const msg = err && err.message ? err.message : '本機資料夾同步失敗';
      fs.status = 'error';
      fs.lastError = msg;
      renderFolderSyncUI();
      setFolderSyncStatusMsg(msg, 'error');
      if (!opts.silent) {
        showToast(msg, 'error');
      }
      return false;
    }
  }

  async function handlePickFolder(preset) {
    if (!FOLDER_SYNC) return;
    setFolderSyncStatusMsg('', '');
    try {
      const picked = await FOLDER_SYNC.pickSyncDirectory(preset, window);
      state.folderSync.handle = picked.handle;
      state.folderSync.folderName = picked.name;
      state.folderSync.preset = picked.preset;
      state.folderSync.initialSynced = false;
      state.folderSync.bannerDismissed = false;
      await performFolderBidirectionalSync({ silent: false });
    } catch (err) {
      if (err && err.name === 'AbortError') return; // 使用者自行取消選擇資料夾
      let msg = err && err.message ? err.message : '選取資料夾失敗';
      if (err && (err.name === 'SecurityError' || err.name === 'NotAllowedError')) {
        msg = '瀏覽器基於安全限制不允許直接選取系統或根目錄，請在「文件」或磁碟內新建／選取一個專屬子資料夾（例如「本機便箋資料」）。';
      }
      setFolderSyncStatusMsg(msg, 'error');
      showToast(msg, 'error');
    }
  }

  async function handleReconnectFolder() {
    const fs = state.folderSync;
    if (!FOLDER_SYNC || !fs.handle) {
      openFolderSyncModal();
      return;
    }
    const granted = await FOLDER_SYNC.requestDirectoryPermission(fs.handle);
    if (!granted) {
      const msg = '尚未取得資料夾讀寫權限，請點擊允許或重新選取資料夾。';
      setFolderSyncStatusMsg(msg, 'error');
      showToast(msg, 'error');
      return;
    }
    await performFolderBidirectionalSync({ silent: false });
  }

  async function handleDisconnectFolder() {
    const fs = state.folderSync;
    if (fs.timer) {
      clearTimeout(fs.timer);
      fs.timer = null;
    }
    fs.handle = null;
    fs.folderName = '';
    fs.preset = 'default';
    fs.syncTelegram = false;
    fs.status = 'unlinked';
    fs.initialSynced = false;
    fs.lastSyncedAt = 0;
    fs.lastError = '';
    fs.bannerDismissed = false;
    if (FOLDER_SYNC) {
      await FOLDER_SYNC.clearStoredFolderMeta(state.db);
    }
    renderFolderSyncUI();
    renderNotesBoard();
    setFolderSyncStatusMsg('已解除資料夾連結（硬碟上的既有檔案皆完整保留）。', 'ok');
    showToast('已解除資料夾連結，硬碟檔案不受影響', '');
  }

  function flushFolderAutoSync() {
    const fs = state.folderSync;
    if (fs.timer) {
      clearTimeout(fs.timer);
      fs.timer = null;
    }
    if (!FOLDER_SYNC || !fs.supported || !fs.handle || !fs.initialSynced) {
      return Promise.resolve(false);
    }
    if (fs.status !== 'synced' && fs.status !== 'syncing') {
      return Promise.resolve(false);
    }

    if (fs.activePromise) {
      fs.pendingWrite = true;
      return fs.activePromise;
    }

    const runLoop = async () => {
      try {
        do {
          fs.pendingWrite = false;
          fs.status = 'syncing';
          renderStorageStatus();
          const metaBefore = await state.db.getBackupMeta();
          const res = await FOLDER_SYNC.writeSnapshotToFolder(fs.handle, state.db, {
            pruneOrphanImages: true
          });
          fs.lastSyncedAt = res.syncedAt;
          fs.status = 'synced';
          fs.lastError = '';
          await FOLDER_SYNC.saveStoredFolderMeta(state.db, fs.handle, {
            name: fs.folderName,
            preset: fs.preset,
            syncTelegram: fs.syncTelegram,
            lastSyncedAt: fs.lastSyncedAt
          });
          if (!res.missingImages || res.missingImages.length === 0) {
            await state.db.markBackedUpIfUnchanged(
              res.syncedAt,
              metaBefore.dirtyChanges,
              metaBefore.lastChangedAt
            );
            state.backupMeta = await state.db.getBackupMeta();
          }
        } while (fs.pendingWrite && fs.handle && fs.initialSynced);
        renderFolderSyncUI();
        return true;
      } catch (err) {
        fs.status = 'error';
        fs.lastError = err && err.message ? err.message : '本機資料夾自動寫入失敗，請確認磁碟或權限狀態';
        renderFolderSyncUI();
        showToast('本機資料夾自動寫入失敗：' + fs.lastError, 'error');
        return false;
      } finally {
        fs.activePromise = null;
      }
    };

    fs.activePromise = runLoop();
    return fs.activePromise;
  }

  function scheduleFolderAutoSync(immediate) {
    const fs = state.folderSync;
    if (!FOLDER_SYNC || !fs.supported || !fs.handle || !fs.initialSynced) return;
    if (fs.status !== 'synced' && fs.status !== 'syncing') return;

    if (fs.timer) {
      clearTimeout(fs.timer);
      fs.timer = null;
    }
    if (immediate) {
      flushFolderAutoSync();
      return;
    }
    fs.timer = setTimeout(() => {
      fs.timer = null;
      flushFolderAutoSync();
    }, 600);
  }

  async function initFolderSyncState() {
    const fs = state.folderSync;
    if (!FOLDER_SYNC) return;

    const support = FOLDER_SYNC.getSupportInfo(window, location);
    fs.supported = support.supported;
    fs.unsupportedReason = support.reason;

    const persistRes = await FOLDER_SYNC.requestPersistentStorage(navigator);
    fs.persistSupported = persistRes.supported;
    fs.persisted = persistRes.persisted;

    if (fs.supported && state.dbStatus && state.dbStatus.mode === 'indexeddb') {
      const stored = await FOLDER_SYNC.loadStoredFolderMeta(state.db);
      if (stored && stored.handle) {
        fs.handle = stored.handle;
        fs.folderName = (stored.info && stored.info.name) || stored.handle.name || '本機便箋資料';
        fs.preset = stored.info && stored.info.preset === 'custom' ? 'custom' : 'default';
        fs.syncTelegram = Boolean(stored.info && stored.info.syncTelegram);
        fs.lastSyncedAt = Number(stored.info && stored.info.lastSyncedAt) || 0;

        const perm = await FOLDER_SYNC.queryDirectoryPermission(fs.handle);
        if (perm === 'granted') {
          await performFolderBidirectionalSync({ silent: true });
          return;
        }
        fs.status = 'needs_permission';
      }
    }

    renderFolderSyncUI();
  }

  /* ------------------------------------------------------------------------
     資料重新載入與事件綁定
     ------------------------------------------------------------------------ */
  async function reloadNotesAndRender(skipDraftReRender, options) {
    const opts = options && typeof options === 'object' ? options : {};
    state.notes = await state.db.getAllNotes();
    state.backupMeta = await state.db.getBackupMeta();
    renderStorageStatus();
    renderNotesBoard();
    if (!skipDraftReRender && state.composer.expanded) {
      renderComposerDraftUI();
    }
    if (!opts.skipFolderAutoSync) {
      scheduleFolderAutoSync(false);
    }
  }

  function bindEvents() {
    $('orderSelect').addEventListener('change', event => {
      state.filters.order = event.target.value;
      renderNotesBoard();
    });
    $('filterSummary').addEventListener('click', () => {
      const panel = $('extraFilters');
      panel.hidden = !panel.hidden;
      $('filterSummary').setAttribute('aria-expanded', String(!panel.hidden));
    });
    // 搜尋框
    const searchInput = $('searchInput');
    const searchClearBtn = $('searchClearBtn');
    searchInput.addEventListener('input', () => {
      state.filters.query = searchInput.value;
      searchClearBtn.classList.toggle('hidden', !searchInput.value);
      renderNotesBoard();
    });
    searchClearBtn.addEventListener('click', () => {
      searchInput.value = '';
      state.filters.query = '';
      searchClearBtn.classList.add('hidden');
      renderNotesBoard();
      searchInput.focus();
    });

    // 統一設定彈窗與雙頁籤切換
    $('settingsBtn').addEventListener('click', () => openSettingsModal('data'));
    $('settingsCloseBtn').addEventListener('click', closeSettingsModal);
    $('settingsCloseFooterBtn').addEventListener('click', closeSettingsModal);
    $('tgCancelBtn').addEventListener('click', closeSettingsModal);
    $('settingsTabData').addEventListener('click', () => setSettingsModalTab('data'));
    $('settingsTabTelegram').addEventListener('click', () => setSettingsModalTab('telegram'));
    $('settingsTabList').addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const nextIsTg = document.activeElement === $('settingsTabData');
      setSettingsModalTab(nextIsTg ? 'telegram' : 'data');
      (nextIsTg ? $('settingsTabTelegram') : $('settingsTabData')).focus();
    });
    let settingsBackdropDown = false;
    $('settingsModal').addEventListener('pointerdown', (event) => {
      settingsBackdropDown = event.target === $('settingsModal');
    });
    $('settingsModal').addEventListener('click', (event) => {
      const shouldClose = settingsBackdropDown && event.target === $('settingsModal');
      settingsBackdropDown = false;
      if (shouldClose) closeSettingsModal();
    });

    // Telegram 轉傳設定、教學展開與垃圾桶清空
    $('tgOpenGuideInlineBtn').addEventListener('click', () => {
      const details = $('tgGuideDetails');
      if (!details) return;
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('tgGoToFolderTabBtn').addEventListener('click', () => {
      setSettingsModalTab('data');
      const targetBtn = state.folderSync.supported ? $('folderPickDefaultBtn') : $('exportBackupBtn');
      if (targetBtn) targetBtn.focus();
    });
    $('tgDetectChatIdBtn').addEventListener('click', handleTelegramDetectChatId);
    $('tgTestBtn').addEventListener('click', handleTelegramTest);
    $('tgSaveBtn').addEventListener('click', handleTelegramSave);
    $('tgClearBtn').addEventListener('click', handleTelegramClear);
    $('emptyTrashBtn').addEventListener('click', handleEmptyTrashClick);

    // 本機資料夾自動同步（預設文件與自選路徑）
    $('folderPickDefaultBtn').addEventListener('click', () => handlePickFolder('default'));
    $('folderPickCustomBtn').addEventListener('click', () => handlePickFolder('custom'));
    $('folderSyncTgCheckbox').addEventListener('change', async (event) => {
      const fs = state.folderSync;
      if (!fs.handle) {
        event.target.checked = false;
        setTgStatusMsg('請先至「📂 資料與備份」連結本機資料夾後再啟用。', 'error');
        return;
      }
      fs.syncTelegram = Boolean(event.target.checked);
      if (FOLDER_SYNC && fs.handle) {
        await FOLDER_SYNC.saveStoredFolderMeta(state.db, fs.handle, {
          name: fs.folderName,
          preset: fs.preset,
          syncTelegram: fs.syncTelegram,
          lastSyncedAt: fs.lastSyncedAt
        });
      }
      if (fs.syncTelegram && fs.handle && fs.status === 'synced') {
        try {
          const tgRes = await FOLDER_SYNC.syncTelegramSettingsWithFolder(fs.handle, TELEGRAM, { allowWrite: true });
          if (tgRes.action === 'written') {
            setTgStatusMsg('已將 Telegram 設定寫入獨立檔 tg-settings.local.json。', 'ok');
          } else if (tgRes.action === 'restored') {
            hydrateTelegramForm();
            setTgStatusMsg('已從 tg-settings.local.json 載回 Telegram 設定。', 'ok');
          } else {
            setTgStatusMsg('已啟用同步：填寫憑證並勾選「記住在這台瀏覽器」儲存後，即會寫入 tg-settings.local.json。', 'ok');
          }
        } catch (err) {
          setTgStatusMsg(err && err.message ? err.message : '寫入 tg-settings.local.json 失敗', 'error');
        }
      } else if (fs.syncTelegram) {
        setTgStatusMsg('已啟用同步：待恢復資料夾連結並儲存設定後即會寫入 tg-settings.local.json。', 'ok');
      } else {
        setTgStatusMsg('已停止同步 Telegram 設定（不會刪除硬碟既有檔案）。', '');
      }
    });
    $('folderReconnectBtn').addEventListener('click', handleReconnectFolder);
    $('folderSyncNowBtn').addEventListener('click', () => performFolderBidirectionalSync({ silent: false }));
    $('folderDisconnectBtn').addEventListener('click', handleDisconnectFolder);
    $('folderBannerReconnectBtn').addEventListener('click', handleReconnectFolder);
    $('folderBannerSettingsBtn').addEventListener('click', openFolderSyncModal);
    $('folderBannerDismissBtn').addEventListener('click', () => {
      state.folderSync.bannerDismissed = true;
      renderFolderSyncUI();
    });
    $('emptyFolderRestoreBtn').addEventListener('click', () => {
      if (state.folderSync.status === 'needs_permission' && state.folderSync.handle) {
        handleReconnectFolder();
      } else {
        openFolderSyncModal();
      }
    });
    $('emptyPickDefaultBtn').addEventListener('click', () => handlePickFolder('default'));
    $('emptyPickCustomBtn').addEventListener('click', () => handlePickFolder('custom'));

    // 手動 ZIP 備份與還原按鈕
    $('exportBackupBtn').addEventListener('click', handleExportBackup);
    $('importBackupBtn').addEventListener('click', () => {
      $('importBackupInput').value = '';
      $('importBackupInput').click();
    });
    $('importBackupInput').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      handleImportFileSelected(file);
    });
    $('importCloseBtn').addEventListener('click', closeImportModal);
    $('importCancelBtn').addEventListener('click', closeImportModal);
    $('importPreBackupBtn').addEventListener('click', handleExportBackup);
    $('importConfirmBtn').addEventListener('click', confirmImportBackup);

    // 快速新增便箋（底部常駐 Composer，支援自動儲存與 IME 組字保護）
    const composerTitleEl = $('composerTitleInput');
    const composerBodyEl = $('composerBodyInput');
    const onComposerTextInput = () => {
      if (!state.composer.expanded) setComposerExpanded(true);
      scheduleComposerAutoSave(false);
    };
    composerBodyEl.addEventListener('focus', () => {
      if (!state.composer.expanded) setComposerExpanded(true);
    });
    composerTitleEl.addEventListener('focus', () => {
      if (!state.composer.expanded) setComposerExpanded(true);
    });
    composerTitleEl.addEventListener('compositionstart', () => { state.composer.isComposing = true; });
    composerTitleEl.addEventListener('compositionend', () => { state.composer.isComposing = false; scheduleComposerAutoSave(false); });
    composerBodyEl.addEventListener('compositionstart', () => { state.composer.isComposing = true; });
    composerBodyEl.addEventListener('compositionend', () => { state.composer.isComposing = false; scheduleComposerAutoSave(false); });
    composerTitleEl.addEventListener('input', onComposerTextInput);
    composerBodyEl.addEventListener('input', onComposerTextInput);

    $('composerExpandBtn').addEventListener('click', () => {
      setComposerExpanded(true);
      composerBodyEl.focus();
    });
    $('composerQuickImageBtn').addEventListener('click', () => {
      setComposerExpanded(true);
      $('composerImageInput').value = '';
      $('composerImageInput').click();
    });
    $('composerPinBtn').addEventListener('click', () => {
      state.composer.pinned = !state.composer.pinned;
      renderComposerDraftUI();
      scheduleComposerAutoSave(true);
    });
    $('composerChecklistToggleBtn').addEventListener('click', () => {
      toggleDraftChecklistMode('composer');
    });
    $('composerAddCheckItemBtn').addEventListener('click', () => {
      state.composer.checklist.push({ id: DOMAIN.generateId('chk'), text: '', done: false });
      renderComposerDraftUI(state.composer.checklist.length - 1);
      scheduleComposerAutoSave(true);
    });
    $('composerAddImageBtn').addEventListener('click', () => {
      $('composerImageInput').value = '';
      $('composerImageInput').click();
    });
    $('composerImageInput').addEventListener('change', (event) => {
      addFilesToDraft(event.target.files, 'composer');
    });
    $('composerTagInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
        event.preventDefault();
        const val = $('composerTagInput').value.trim();
        if (val) {
          appendTagsToArray(state.composer.tags, val);
          $('composerTagInput').value = '';
          renderComposerDraftUI();
          scheduleComposerAutoSave(true);
        }
      }
    });
    $('composerRetrySaveBtn').addEventListener('click', () => {
      flushComposerAutoSave(true);
    });
    $('composerSaveBtn').addEventListener('click', () => finishComposerNote(true));
    $('quickComposer').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        finishComposerNote(true);
      }
    });

    // 篩選列事件委派
    $('filterBar').addEventListener('click', (event) => {
      const modeBtn = event.target.closest('[data-filter-mode]');
      if (modeBtn) {
        state.filters.mode = modeBtn.getAttribute('data-filter-mode');
        renderNotesBoard();
        return;
      }
      const tagBtn = event.target.closest('[data-filter-tag]');
      if (tagBtn) {
        const tag = tagBtn.getAttribute('data-filter-tag');
        state.filters.tag = state.filters.tag.toLowerCase() === tag.toLowerCase() ? '' : tag;
        renderNotesBoard();
        return;
      }
      const colorBtn = event.target.closest('[data-filter-color]');
      if (colorBtn) {
        const color = colorBtn.getAttribute('data-filter-color');
        state.filters.color = state.filters.color === color ? '' : color;
        renderNotesBoard();
      }
    });

    $('clearFiltersBtn').addEventListener('click', () => {
      state.filters.query = '';
      if (state.filters.mode !== 'trash') {
        state.filters.mode = 'all';
      }
      state.filters.tag = '';
      state.filters.color = '';
      $('searchInput').value = '';
      $('searchClearBtn').classList.add('hidden');
      renderNotesBoard();
    });

    // 卡片牆事件委派（已釘選與其他區塊共用）
    const onGridClick = (event) => {
      // 桌面分割檢視下，點擊左側任一未進垃圾桶摘要卡片即切換編輯該便箋（整合儲存與衝突防護）
      if (isSplitViewActive()) {
        const card = event.target.closest('.note-card');
        if (card && !card.classList.contains('is-trashed')) {
          const cardNoteId = card.getAttribute('data-note-id');
          if (cardNoteId) {
            openEditor(cardNoteId);
          }
          return;
        }
      }

      // 點擊便箋內網址或核取方塊列時，交由原生超連結／change 事件處理，不誤開編輯彈窗
      if (event.target.closest('a.note-link')) return;
      if (event.target.closest('.card-check-row')) return;

      const actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.getAttribute('data-action');
      const noteId = actionEl.getAttribute('data-note-id');

      if (action !== 'perm-delete-note' && state.permDeleteConfirmId) {
        clearPermDeleteConfirm();
        renderNotesBoard();
      }

      if (action === 'copy-note') {
        copyCardText(noteId);
      } else if (action === 'preview-image') {
        const idx = Number(actionEl.getAttribute('data-image-index')) || 0;
        openLightboxForNote(noteId, idx);
      } else if (action === 'edit-note') {
        openEditor(noteId);
      } else if (action === 'toggle-pin') {
        togglePinOnCard(noteId);
      } else if (action === 'delete-note') {
        moveNoteToTrash(noteId);
      } else if (action === 'restore-note') {
        restoreNoteFromTrash(noteId);
      } else if (action === 'perm-delete-note') {
        handlePermDeleteClick(noteId);
      } else if (action === 'send-telegram') {
        handleSendNoteToTelegram(noteId, actionEl);
      } else if (action === 'filter-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        state.filters.tag = state.filters.tag.toLowerCase() === tag.toLowerCase() ? '' : tag;
        renderNotesBoard();
      }
    };

    const onGridChange = (event) => {
      const cb = event.target.closest('input[data-action="toggle-check"]');
      if (!cb) return;
      const noteId = cb.getAttribute('data-note-id');
      const checkId = cb.getAttribute('data-check-id');
      toggleCheckItemOnCard(noteId, checkId, cb.checked);
    };

    const onGridKeydown = (event) => {
      if (!isSplitViewActive()) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const contentArea = event.target.closest('.card-content-area[data-action="edit-note"]');
      if (!contentArea) return;
      event.preventDefault();
      const noteId = contentArea.getAttribute('data-note-id');
      if (noteId) openEditor(noteId);
    };

    $('pinnedGrid').addEventListener('click', onGridClick);
    $('otherGrid').addEventListener('click', onGridClick);
    $('pinnedGrid').addEventListener('keydown', onGridKeydown);
    $('otherGrid').addEventListener('keydown', onGridKeydown);
    $('pinnedGrid').addEventListener('change', onGridChange);
    $('otherGrid').addEventListener('change', onGridChange);

    // 便箋卡片同區拖曳排序（僅限便箋互相移動，絕不觸發外部加圖或進入新增便箋區）
    const clearCardDropIndicators = () => {
      document.querySelectorAll('.note-card.drop-before, .note-card.drop-after').forEach((el) => {
        el.classList.remove('drop-before', 'drop-after');
      });
    };

    const bindGridReorder = (gridEl) => {
      gridEl.addEventListener('dragstart', (event) => {
        if (isSplitViewActive() || state.filters.order !== 'manual') {
          event.preventDefault();
          return;
        }
        const card = event.target.closest('.note-card');
        if (!card) return;
        const noteId = card.getAttribute('data-note-id');
        if (!noteId) return;
        state.draggingNoteId = noteId;
        state.draggingNotePinned = card.getAttribute('data-note-pinned') === 'true';
        document.body.classList.add('is-dragging-note');
        card.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-keep-note-id', noteId);
        }
      });

      gridEl.addEventListener('dragover', (event) => {
        if (!state.draggingNoteId) return;
        const targetCard = event.target.closest('.note-card');
        if (!targetCard) return;
        const targetId = targetCard.getAttribute('data-note-id');
        const targetPinned = targetCard.getAttribute('data-note-pinned') === 'true';
        // 只允許同區（已釘選內互移、其他內互移）且非自己
        if (!targetId || targetId === state.draggingNoteId || targetPinned !== state.draggingNotePinned) {
          return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        const rect = targetCard.getBoundingClientRect();
        const insertAfter = event.clientX > rect.left + rect.width / 2;
        clearCardDropIndicators();
        targetCard.classList.add(insertAfter ? 'drop-after' : 'drop-before');
      });

      gridEl.addEventListener('dragleave', (event) => {
        if (!state.draggingNoteId) return;
        const targetCard = event.target.closest('.note-card');
        if (targetCard && !targetCard.contains(event.relatedTarget)) {
          targetCard.classList.remove('drop-before', 'drop-after');
        }
      });

      gridEl.addEventListener('drop', async (event) => {
        if (!state.draggingNoteId) return;
        const targetCard = event.target.closest('.note-card');
        if (!targetCard) return;
        const targetId = targetCard.getAttribute('data-note-id');
        const targetPinned = targetCard.getAttribute('data-note-pinned') === 'true';
        if (!targetId || targetId === state.draggingNoteId || targetPinned !== state.draggingNotePinned) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const insertAfter = targetCard.classList.contains('drop-after');
        const draggedId = state.draggingNoteId;
        clearCardDropIndicators();

        const changes = await applyCardChange(notes => {
          const put = DOMAIN.reorderNotesInGroup(notes, draggedId, targetId, insertAfter);
          return put?.length ? { put } : null;
        });
        if (changes) showToast('已更新便箋順序', 'success');
      });

      gridEl.addEventListener('dragend', () => {
        state.draggingNoteId = null;
        state.draggingNotePinned = null;
        document.body.classList.remove('is-dragging-note');
        clearCardDropIndicators();
        document.querySelectorAll('.note-card.is-dragging').forEach((el) => {
          el.classList.remove('is-dragging');
        });
      });
    };

    bindGridReorder($('pinnedGrid'));
    bindGridReorder($('otherGrid'));

    // 編輯彈窗控制（支援自動儲存與關閉前強制落盤）
    const editorTitleEl = $('editorTitleInput');
    const editorBodyEl = $('editorBodyInput');
    const onEditorTextInput = (event) => {
      const inputType = event && typeof event.inputType === 'string' ? event.inputType : '';
      const isAdditiveInput =
        inputType === 'insertText' ||
        inputType === 'insertLineBreak' ||
        inputType === 'insertParagraph' ||
        inputType === 'insertCompositionText';
      const allowShrink = !state.editor.isComposing && !(isAdditiveInput && editorBodyEl.value.length >= editorBodyLastLength);
      autoResizeEditorBody({ allowShrink, followCaret: true });
      scheduleEditorAutoSave(false);
    };
    editorTitleEl.addEventListener('compositionstart', () => { state.editor.isComposing = true; });
    editorTitleEl.addEventListener('compositionend', () => { state.editor.isComposing = false; scheduleEditorAutoSave(false); });
    editorBodyEl.addEventListener('compositionstart', () => { state.editor.isComposing = true; });
    editorBodyEl.addEventListener('compositionend', () => {
      state.editor.isComposing = false;
      autoResizeEditorBody({ allowShrink: true, followCaret: true });
      scheduleEditorAutoSave(false);
    });
    editorTitleEl.addEventListener('input', () => scheduleEditorAutoSave(false));
    editorBodyEl.addEventListener('input', onEditorTextInput);

    $('editorCloseBtn').addEventListener('click', closeEditorWithFlush);
    // 僅在「按下與放開皆於背景遮罩上」才關閉（僅窄螢幕彈窗模式有效），避免反白拖曳文字滑出誤關
    let editorBackdropDown = false;
    $('editorModal').addEventListener('pointerdown', (event) => {
      editorBackdropDown = !isSplitViewActive() && event.target === $('editorModal');
    });
    $('editorModal').addEventListener('click', (event) => {
      const shouldClose = editorBackdropDown && !isSplitViewActive() && event.target === $('editorModal');
      editorBackdropDown = false;
      if (shouldClose) closeEditorWithFlush();
    });
    $('editorPinBtn').addEventListener('click', () => {
      state.editor.pinned = !state.editor.pinned;
      renderEditorDraftUI();
      scheduleEditorAutoSave(true);
    });
    $('editorChecklistToggleBtn').addEventListener('click', () => {
      toggleDraftChecklistMode('editor');
    });
    $('editorAddCheckItemBtn').addEventListener('click', () => {
      state.editor.checklist.push({ id: DOMAIN.generateId('chk'), text: '', done: false });
      renderEditorDraftUI(state.editor.checklist.length - 1);
      scheduleEditorAutoSave(true);
    });
    $('editorAddImageBtn').addEventListener('click', () => {
      $('editorImageInput').value = '';
      $('editorImageInput').click();
    });
    $('editorImageInput').addEventListener('change', (event) => {
      addFilesToDraft(event.target.files, 'editor');
    });
    $('editorTagInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
        event.preventDefault();
        const val = $('editorTagInput').value.trim();
        if (val) {
          appendTagsToArray(state.editor.tags, val);
          $('editorTagInput').value = '';
          renderEditorDraftUI();
          scheduleEditorAutoSave(true);
        }
      }
    });
    $('editorRetrySaveBtn').addEventListener('click', () => {
      flushEditorAutoSave(true);
    });
    $('editorConflictSaveCopyBtn').addEventListener('click', handleEditorConflictSaveCopy);
    $('editorConflictReloadBtn').addEventListener('click', handleEditorConflictReload);
    $('editorConflictOverwriteBtn').addEventListener('click', handleEditorConflictOverwrite);
    $('editorTelegramBtn').addEventListener('click', async () => {
      const noteId = state.editor.noteId;
      if (!noteId) return;
      await waitForPendingImages('editor');
      const res = await flushEditorAutoSave(true);
      if (!res || !res.ok) {
        showToast('便箋尚未儲存成功，已取消轉傳，請先處理儲存錯誤', 'error');
        return;
      }
      await handleSendNoteToTelegram(noteId, $('editorTelegramBtn'));
    });
    $('editorDeleteBtn').addEventListener('click', handleEditorDeleteClick);
    $('editorSaveBtn').addEventListener('click', closeEditorWithFlush);
    $('editorDialog').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        closeEditorWithFlush();
      }
    });

    // 全域剪貼簿 Ctrl+V 直接貼圖（純文字貼上完全不干擾）
    document.addEventListener('paste', (event) => {
      if (lightbox && lightbox.isOpen()) return;
      if (!$('importModal').classList.contains('hidden')) return;
      const imageFiles = IMAGES.extractImageFilesFromClipboard(event);
      if (imageFiles.length === 0) return;

      event.preventDefault();
      if (isEditorOpen()) {
        addFilesToDraft(imageFiles, 'editor');
      } else {
        addFilesToDraft(imageFiles, 'composer');
      }
    });

    // 全域拖曳外部圖片入便箋（嚴格排除內部便箋拖曳排序）
    const overlay = $('globalDropOverlay');
    const isExternalFileDrag = (event) => {
      if (state.draggingNoteId) return false;
      const types = event.dataTransfer && event.dataTransfer.types;
      if (!types) return false;
      const list = Array.from(types);
      if (list.includes('application/x-keep-note-id')) return false;
      return list.includes('Files');
    };

    window.addEventListener('dragenter', (event) => {
      if (!isExternalFileDrag(event)) return;
      if (lightbox && lightbox.isOpen()) return;
      event.preventDefault();
      state.dragDepth += 1;
      overlay.classList.remove('hidden');
    });

    window.addEventListener('dragover', (event) => {
      if (!isExternalFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', (event) => {
      if (!isExternalFileDrag(event)) return;
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      if (state.dragDepth === 0) {
        overlay.classList.add('hidden');
      }
    });

    window.addEventListener('drop', (event) => {
      if (!isExternalFileDrag(event)) return;
      event.preventDefault();
      state.dragDepth = 0;
      overlay.classList.add('hidden');
      if (lightbox && lightbox.isOpen()) return;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (!files || files.length === 0) return;

      if (isEditorOpen()) {
        addFilesToDraft(files, 'editor');
      } else {
        addFilesToDraft(files, 'composer');
      }
    });

    // 全域快捷鍵（/ 或 Ctrl+K 搜尋、Esc 關閉彈窗）
    document.addEventListener('keydown', (event) => {
      if (lightbox && lightbox.isOpen()) return;

      const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : '';
      const isTyping = tag === 'input' || tag === 'textarea' || event.target.isContentEditable;

      const searchShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
      if ((searchShortcut || (!isTyping && event.key === '/')) &&
          document.querySelector('.modal-backdrop[aria-modal="true"]:not(.hidden)')) {
        event.preventDefault();
        return;
      }
      if (searchShortcut) {
        event.preventDefault();
        $('searchInput').focus();
        $('searchInput').select();
        return;
      }

      if (!isTyping && event.key === '/') {
        event.preventDefault();
        $('searchInput').focus();
        return;
      }

      if (event.key === 'Escape' && !event.isComposing) {
        if (!$('settingsModal').classList.contains('hidden')) {
          closeSettingsModal();
        } else if (!$('importModal').classList.contains('hidden')) {
          closeImportModal();
        } else if (isEditorOpen()) {
          closeEditorWithFlush();
        } else if (state.composer.expanded) {
          finishComposerNote(true);
        }
      }
    });

    if (splitMediaQuery) {
      const handleViewportSplitChange = () => {
        if (!isEditorOpen()) return;
        syncEditorAccessibilityAttributes();
        renderNotesBoard();
        autoResizeEditorBody();
      };
      if (typeof splitMediaQuery.addEventListener === 'function') {
        splitMediaQuery.addEventListener('change', handleViewportSplitChange);
      } else if (typeof splitMediaQuery.addListener === 'function') {
        splitMediaQuery.addListener(handleViewportSplitChange);
      }
    }

    window.addEventListener('resize', () => {
      if (isEditorOpen()) {
        autoResizeEditorBody();
      }
    });

    // 離開或重整前若還有防抖中的文字，立刻觸發落盤並釋放 Object URL
    window.addEventListener('pagehide', () => {
      if (state.composer.autoSaveTimer) flushComposerAutoSave(false);
      if (state.editor.autoSaveTimer) flushEditorAutoSave(false);
      if (state.folderSync.timer) flushFolderAutoSync();
      cardThumbPool.revokeAll();
      draftThumbPool.revokeAll();
    });
  }

  function registerPwaSafely() {
    const isSecureOrigin =
      location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1';
    if (!isSecureOrigin) return; // file:// 安全略過 Manifest 與 SW，避免 CORS 錯誤

    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement('link');
      link.rel = 'manifest';
      link.href = 'manifest.webmanifest';
      document.head.appendChild(link);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  async function bootstrap() {
    lightbox = new LightboxClass({
      modal: $('lightboxModal'),
      viewport: $('lightboxViewport'),
      panZoomLayer: $('lightboxPanZoomLayer'),
      rotateLayer: $('lightboxRotateLayer'),
      img: $('lightboxImg'),
      title: $('lightboxTitle'),
      meta: $('lightboxMeta'),
      counter: $('lightboxCounter'),
      zoomLabel: $('lightboxZoomLabel'),
      thumbStrip: $('lightboxThumbStrip'),
      prevBtn: $('lightboxPrevBtn'),
      nextBtn: $('lightboxNextBtn'),
      zoomInBtn: $('lightboxZoomInBtn'),
      zoomOutBtn: $('lightboxZoomOutBtn'),
      fitBtn: $('lightboxFitBtn'),
      rotateLeftBtn: $('lightboxRotateLeftBtn'),
      rotateRightBtn: $('lightboxRotateRightBtn'),
      downloadBtn: $('lightboxDownloadBtn'),
      closeBtn: $('lightboxCloseBtn')
    });

    bindEvents();
    state.dbStatus = await state.db.init();
    await reloadNotesAndRender(false, { skipFolderAutoSync: true });
    await initFolderSyncState();
    renderNotesBoard();
    registerPwaSafely();

    if (state.dbStatus.mode === 'memory') {
      showToast('本機資料庫受限，目前已切為暫存模式，關閉前請匯出 ZIP 備份', 'error');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
