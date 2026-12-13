/* ==========================================================================
   本機便箋手帳 — Telegram 單張便箋圖文轉傳模組（直傳文字與圖片，不打包 ZIP）
   安全原則：Bot Token 與 Chat ID 僅存於本機（可選不記憶），絕不寫入程式碼與備份檔
   ========================================================================== */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'localKeepNotes.telegramSettings.v1';
  const API_BASE = 'https://api.telegram.org/bot';
  const MAX_MESSAGE_LEN = 4000;
  const MAX_CAPTION_LEN = 1000;
  const MAX_MEDIA_GROUP = 10;
  const MAX_PHOTO_BYTES = 9.5 * 1024 * 1024; // Telegram sendPhoto 上限 10 MB，保留安全緩衝

  let sessionSettings = {
    botToken: '',
    chatId: '',
    remember: false
  };

  function loadSettings() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            sessionSettings = {
              botToken: typeof parsed.botToken === 'string' ? parsed.botToken.trim() : '',
              chatId: typeof parsed.chatId === 'string' ? parsed.chatId.trim() : '',
              remember: true
            };
          }
        }
      }
    } catch {
      // 瀏覽器禁用 localStorage 時安全維持僅本次分頁記憶
    }
    return Object.assign({}, sessionSettings);
  }

  function saveSettings(input) {
    const botToken = typeof input.botToken === 'string' ? input.botToken.trim() : '';
    const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : '';
    const remember = Boolean(input.remember);
    sessionSettings = { botToken, chatId, remember };

    try {
      if (typeof localStorage !== 'undefined') {
        if (remember && botToken && chatId) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ botToken, chatId }));
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }
      }
    } catch {
      // 忽略受限儲存寫入錯誤
    }
    return Object.assign({}, sessionSettings);
  }

  function clearSettings() {
    sessionSettings = { botToken: '', chatId: '', remember: false };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore
    }
    return Object.assign({}, sessionSettings);
  }

  function getSettings() {
    if (!sessionSettings.botToken && !sessionSettings.chatId) {
      return loadSettings();
    }
    return Object.assign({}, sessionSettings);
  }

  function isConfigured(settings) {
    const s = settings || getSettings();
    return Boolean(s.botToken && s.chatId);
  }

  function formatNoteForTelegram(note) {
    if (!note || typeof note !== 'object') return '';
    const parts = [];
    if (note.title && note.title.trim()) {
      parts.push('【' + note.title.trim() + '】');
    }
    if (note.mode === 'checklist' && Array.isArray(note.checklist) && note.checklist.length > 0) {
      const lines = note.checklist
        .filter((item) => item && typeof item.text === 'string' && item.text.trim())
        .map((item) => (item.done ? '☑ ' : '☐ ') + item.text.trim());
      if (lines.length > 0) parts.push(lines.join('\n'));
    } else if (note.body && note.body.trim()) {
      parts.push(note.body.trim());
    }
    if (Array.isArray(note.tags) && note.tags.length > 0) {
      parts.push(note.tags.map((t) => '#' + t).join(' '));
    }
    return parts.join('\n\n').trim();
  }

  function splitTextChunks(text, maxLen) {
    const limit = maxLen || MAX_MESSAGE_LEN;
    const src = String(text || '').trim();
    if (!src) return [];
    if (src.length <= limit) return [src];

    const chunks = [];
    let rest = src;
    while (rest.length > limit) {
      let cut = rest.lastIndexOf('\n', limit);
      if (cut < Math.floor(limit * 0.5)) {
        cut = limit;
      }
      chunks.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    if (rest) chunks.push(rest);
    return chunks;
  }

  function translateTelegramError(description, statusCode) {
    const desc = String(description || '');
    if (/Unauthorized/i.test(desc) || statusCode === 401) {
      return 'Bot Token 無效或已失效，請重新檢查設定。';
    }
    if (/chat not found/i.test(desc)) {
      return '找不到指定的 Chat ID，請確認已先對你的 Bot 按過 Start 或確認 ID 正確。';
    }
    if (/bot was blocked/i.test(desc)) {
      return '你的 Telegram 帳號封鎖了這支 Bot，請解除封鎖後再試。';
    }
    if (/file is too big|Request Entity Too Large/i.test(desc) || statusCode === 413) {
      return '圖片檔案過大，超過 Telegram 傳送上限。';
    }
    return desc ? 'Telegram 回報錯誤：' + desc : '傳送失敗（HTTP ' + statusCode + '），請檢查網路或設定。';
  }

  async function callTelegramApi(botToken, method, body, fetchFn) {
    const doFetch = fetchFn || root.fetch;
    if (typeof doFetch !== 'function') {
      throw new Error('目前環境不支援網路請求（fetch）。');
    }
    let response;
    try {
      response = await doFetch(API_BASE + encodeURIComponent(botToken) + '/' + method, {
        method: 'POST',
        body
      });
    } catch {
      throw new Error('無法連線至 Telegram（可能是斷網或公司網路封鎖 api.telegram.org）。');
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      // ignore non-json
    }

    if (!response.ok || !data || !data.ok) {
      throw new Error(translateTelegramError(data && data.description, response.status));
    }
    return data.result;
  }

  async function testConnection(settings, fetchFn) {
    const s = settings || getSettings();
    if (!s.botToken) throw new Error('請先輸入 Bot Token。');
    const me = await callTelegramApi(s.botToken, 'getMe', null, fetchFn);
    return {
      username: me && me.username ? '@' + me.username : 'Bot',
      firstName: me && me.first_name ? me.first_name : ''
    };
  }

  function buildChatDisplayLabel(chat) {
    if (!chat || typeof chat !== 'object') return '未知對話';
    const type = String(chat.type || 'private');
    const typeLabel = type === 'private'
      ? '個人對話'
      : type === 'channel'
        ? '頻道'
        : (type === 'group' || type === 'supergroup')
          ? '群組'
          : type;
    const fullName = [chat.first_name, chat.last_name].filter(Boolean).join(' ').trim();
    const name = chat.title || fullName || (chat.username ? '@' + chat.username : '');
    const handle = chat.username && name !== '@' + chat.username ? ' (@' + chat.username + ')' : '';
    return name ? typeLabel + ' · ' + name + handle : typeLabel;
  }

  async function detectChatIds(settings, fetchFn) {
    const s = settings || getSettings();
    if (!s.botToken) throw new Error('請先輸入 Bot Token。');
    const updates = await callTelegramApi(s.botToken, 'getUpdates', null, fetchFn);
    const list = Array.isArray(updates) ? updates : [];
    const seen = new Set();
    const chats = [];

    for (let i = list.length - 1; i >= 0; i -= 1) {
      const u = list[i];
      if (!u || typeof u !== 'object') continue;
      const chat = (u.message && u.message.chat) ||
        (u.edited_message && u.edited_message.chat) ||
        (u.channel_post && u.channel_post.chat) ||
        (u.edited_channel_post && u.edited_channel_post.chat) ||
        (u.my_chat_member && u.my_chat_member.chat) ||
        (u.callback_query && u.callback_query.message && u.callback_query.message.chat) ||
        null;
      if (!chat || chat.id === undefined || chat.id === null) continue;
      const idStr = String(chat.id);
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      chats.push({
        id: idStr,
        type: String(chat.type || 'private'),
        label: buildChatDisplayLabel(chat)
      });
    }

    if (chats.length === 0) {
      throw new Error('目前沒有偵測到對話紀錄：請先到你的機器人聊天室按 Start 並傳送一則新訊息（例如 hi），再按一次「🔍 自動抓取」。');
    }
    return chats;
  }

  async function sendNoteToTelegram(note, resolveImageBlobFn, settings, fetchFn) {
    const s = settings || getSettings();
    if (!isConfigured(s)) {
      throw new Error('尚未設定 Telegram Bot Token 與 Chat ID。');
    }

    const fullText = formatNoteForTelegram(note);
    const imageMetas = Array.isArray(note.images) ? note.images : [];
    const resolvedImages = [];

    for (const meta of imageMetas) {
      const rec = await resolveImageBlobFn(meta);
      const blob = rec && (rec.blob || rec.thumbBlob);
      if (blob) {
        // 若原圖超過 9.5MB，優先退用縮圖避免 Telegram sendPhoto 10MB 拒收
        const chosen = blob.size > MAX_PHOTO_BYTES && rec.thumbBlob ? rec.thumbBlob : blob;
        resolvedImages.push({
          meta,
          blob: chosen,
          filename: meta.name || (meta.id + '.png')
        });
      }
    }

    if (!fullText && resolvedImages.length === 0) {
      throw new Error('這則便箋沒有可傳送的文字或圖片。');
    }

    const captionFits = fullText.length > 0 && fullText.length <= MAX_CAPTION_LEN;
    let textSentAsCaption = false;

    if (resolvedImages.length === 1) {
      const item = resolvedImages[0];
      const fd = new FormData();
      fd.append('chat_id', s.chatId);
      fd.append('photo', item.blob, item.filename);
      if (captionFits) {
        fd.append('caption', fullText);
        textSentAsCaption = true;
      } else if (note.title && note.title.trim()) {
        fd.append('caption', '【' + note.title.trim().slice(0, 200) + '】');
      }
      await callTelegramApi(s.botToken, 'sendPhoto', fd, fetchFn);
    } else if (resolvedImages.length > 1) {
      // Telegram sendMediaGroup 每組上限 10 張，超過自動分批
      for (let start = 0; start < resolvedImages.length; start += MAX_MEDIA_GROUP) {
        const batch = resolvedImages.slice(start, start + MAX_MEDIA_GROUP);
        if (batch.length === 1) {
          const item = batch[0];
          const fd = new FormData();
          fd.append('chat_id', s.chatId);
          fd.append('photo', item.blob, item.filename);
          await callTelegramApi(s.botToken, 'sendPhoto', fd, fetchFn);
          continue;
        }

        const fd = new FormData();
        fd.append('chat_id', s.chatId);
        const media = batch.map((item, idx) => {
          const fieldName = 'photo' + idx;
          fd.append(fieldName, item.blob, item.filename);
          const entry = { type: 'photo', media: 'attach://' + fieldName };
          if (start === 0 && idx === 0) {
            if (captionFits) {
              entry.caption = fullText;
              textSentAsCaption = true;
            } else if (note.title && note.title.trim()) {
              entry.caption = '【' + note.title.trim().slice(0, 200) + '】';
            }
          }
          return entry;
        });
        fd.append('media', JSON.stringify(media));
        await callTelegramApi(s.botToken, 'sendMediaGroup', fd, fetchFn);
      }
    }

    // 純文字便箋，或文字超過 caption 上限時，以 sendMessage 完整補送文字
    if (fullText && !textSentAsCaption) {
      const chunks = splitTextChunks(fullText, MAX_MESSAGE_LEN);
      for (const chunk of chunks) {
        const fd = new FormData();
        fd.append('chat_id', s.chatId);
        fd.append('text', chunk);
        await callTelegramApi(s.botToken, 'sendMessage', fd, fetchFn);
      }
    }

    return {
      sentImages: resolvedImages.length,
      sentText: Boolean(fullText)
    };
  }

  const API = {
    loadSettings,
    saveSettings,
    clearSettings,
    getSettings,
    isConfigured,
    formatNoteForTelegram,
    splitTextChunks,
    translateTelegramError,
    testConnection,
    detectChatIds,
    sendNoteToTelegram
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  root.KeepNotesTelegram = API;
})(typeof globalThis !== 'undefined' ? globalThis : window);
