(() => {
  const LOG_PREFIX = '[ZaloCustomReaction]';
  const STORAGE_KEY_CONFIG = 'zcr_config_v1';
  const STORAGE_KEY_FAVORITES = 'zcr_favorite_emojis_v1';
  const STORAGE_KEY_RECENTS = 'zcr_recent_emojis_v1';
  const STORAGE_KEY_RUNTIME_MAP = 'zcr_runtime_map_v1';
  const STORAGE_KEY_STICKER_REACTIONS = 'zcr_sticker_reactions_v1';
  const REACTION_ENDPOINTS = ['/api/message/reaction', '/api/group/reaction'];
  const RECENT_LIMIT = 16;
  const FAVORITE_LIMIT = 24;

  let config = {
    overrideMode: false,
    overrideTargetRType: 3,
    reactions: [
      { label: 'Fire', rType: 252, rIcon: '🔥' },
      { label: '100', rType: 253, rIcon: '💯' },
      { label: 'Test', rType: 254, rIcon: 'test' },
      { label: 'Rocket', rType: 255, rIcon: '🚀' }
    ]
  };

  let customByType = new Map();
  let customByIcon = new Map();
  let runtimeMap = new Map();
  let pendingOverride = null;
  let pendingStickerTarget = null;
  let lastOutgoingReaction = null;
  let cachedSendReaction = null;
  const patchedIconMaps = new WeakSet();

  // ---------------------------------------------------------------------------
  // 0. Full Unicode Emoji Generator + Deterministic rType (200-999)
  // ---------------------------------------------------------------------------
  const UNICODE_BLOCKS = [
    { category: 'smileys', label: 'Smileys', start: 0x1F600, end: 0x1F64F },
    { category: 'symbols', label: 'Symbols', start: 0x1F300, end: 0x1F5FF },
    { category: 'travel', label: 'Travel', start: 0x1F680, end: 0x1F6FF },
    { category: 'symbols', label: 'Symbols', start: 0x1F7E0, end: 0x1F7EB },
    { category: 'extra', label: 'Extra', start: 0x1F900, end: 0x1F9FF },
    { category: 'extra', label: 'Extra', start: 0x1FA70, end: 0x1FAFF },
    { category: 'symbols', label: 'Symbols', start: 0x2600, end: 0x27BF }
  ];

  const CURATED_ZWJ_EMOJIS = [
    { emoji: '❤️‍🔥', category: 'smileys', keywords: 'heart fire love' },
    { emoji: '🫡', category: 'smileys', keywords: 'salute respect' },
    { emoji: '🫠', category: 'smileys', keywords: 'melting' },
    { emoji: '🥹', category: 'smileys', keywords: 'holding back tears' },
    { emoji: '🤝', category: 'extra', keywords: 'handshake deal' },
    { emoji: '👨‍💻', category: 'extra', keywords: 'technologist developer coding' },
    { emoji: '🏳️‍🌈', category: 'symbols', keywords: 'rainbow flag pride' },
    { emoji: '🫶', category: 'extra', keywords: 'heart hands love' },
    { emoji: '❤️', category: 'symbols', keywords: 'red heart love' },
    { emoji: '✨', category: 'symbols', keywords: 'sparkles' },
    { emoji: '👀', category: 'extra', keywords: 'eyes look' },
    { emoji: '💀', category: 'smileys', keywords: 'skull dead' },
    { emoji: '🤡', category: 'smileys', keywords: 'clown' },
    { emoji: '🙏', category: 'extra', keywords: 'pray thanks' }
  ];

  const CATEGORY_TABS = [
    { id: 'all', label: 'All' },
    { id: 'smileys', label: 'Smileys' },
    { id: 'symbols', label: 'Symbols' },
    { id: 'travel', label: 'Travel' },
    { id: 'extra', label: 'Extra' }
  ];

  function buildUnicodeEmojiCatalog() {
    const seen = new Set();
    const catalog = [];
    const emojiPresentationRe = /\p{Emoji_Presentation}/u;

    for (const item of CURATED_ZWJ_EMOJIS) {
      if (!seen.has(item.emoji)) {
        seen.add(item.emoji);
        catalog.push(item);
      }
    }

    for (const block of UNICODE_BLOCKS) {
      for (let cp = block.start; cp <= block.end; cp += 1) {
        const ch = String.fromCodePoint(cp);
        if (!seen.has(ch) && emojiPresentationRe.test(ch)) {
          seen.add(ch);
          catalog.push({
            emoji: ch,
            category: block.category,
            keywords: `u+${cp.toString(16)} ${block.category}`
          });
        }
      }
    }

    return catalog;
  }

  const UNICODE_CATALOG = buildUnicodeEmojiCatalog();

  function computeDeterministicRType(rIcon) {
    // FNV-1a 32-bit hash mapped deterministically to 200..999
    let hash = 0x811c9dc5;
    for (let i = 0; i < rIcon.length; i += 1) {
      hash ^= rIcon.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return 200 + ((hash >>> 0) % 800);
  }

  function resolveReactionPayload(rIcon, explicitRType = null) {
    if (typeof explicitRType === 'number' && Number.isFinite(explicitRType)) {
      return { rType: explicitRType, rIcon };
    }
    const configured = customByIcon.get(rIcon);
    if (configured) {
      return { rType: configured.rType, rIcon: configured.rIcon };
    }
    return { rType: computeDeterministicRType(rIcon), rIcon };
  }

  function loadJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      // Ignore localStorage quota errors
    }
  }

  let favoriteEmojis = Array.isArray(loadJsonStorage(STORAGE_KEY_FAVORITES, []))
    ? loadJsonStorage(STORAGE_KEY_FAVORITES, [])
    : [];
  let recentEmojis = Array.isArray(loadJsonStorage(STORAGE_KEY_RECENTS, []))
    ? loadJsonStorage(STORAGE_KEY_RECENTS, [])
    : [];

  function loadRuntimeMap() {
    const saved = loadJsonStorage(STORAGE_KEY_RUNTIME_MAP, {});
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        const num = Number(k);
        if (Number.isFinite(num) && typeof v === 'string') {
          runtimeMap.set(num, v);
        }
      }
    }
  }

  function registerRuntimeReaction(rType, rIcon) {
    runtimeMap.set(Number(rType), rIcon);
    const obj = {};
    for (const [k, v] of runtimeMap.entries()) {
      obj[k] = v;
    }
    saveJsonStorage(STORAGE_KEY_RUNTIME_MAP, obj);
    patchKnownIconMaps(rType, rIcon);
  }

  function addRecentEmoji(rIcon) {
    recentEmojis = [rIcon, ...recentEmojis.filter((item) => item !== rIcon)].slice(0, RECENT_LIMIT);
    saveJsonStorage(STORAGE_KEY_RECENTS, recentEmojis);
  }

  function toggleFavoriteEmoji(rIcon) {
    if (favoriteEmojis.includes(rIcon)) {
      favoriteEmojis = favoriteEmojis.filter((item) => item !== rIcon);
    } else {
      favoriteEmojis = [rIcon, ...favoriteEmojis].slice(0, FAVORITE_LIMIT);
    }
    saveJsonStorage(STORAGE_KEY_FAVORITES, favoriteEmojis);
  }

  function rebuildReactionMap() {
    customByType = new Map();
    customByIcon = new Map();
    if (!Array.isArray(config.reactions)) return;
    for (const item of config.reactions) {
      const rType = Number(item.rType);
      if (Number.isFinite(rType) && typeof item.rIcon === 'string' && item.rIcon.length > 0) {
        const normalized = {
          label: item.label || item.rIcon,
          rType,
          rIcon: item.rIcon
        };
        customByType.set(rType, normalized);
        customByIcon.set(item.rIcon, normalized);
        runtimeMap.set(rType, item.rIcon);
      }
    }
  }

  function loadInitialConfig() {
    loadRuntimeMap();
    const saved = loadJsonStorage(STORAGE_KEY_CONFIG, null);
    if (saved && typeof saved === 'object') {
      config = saved;
    }
    rebuildReactionMap();
  }

  let stickerReactionsMap = new Map();

  function loadStickerReactions() {
    const saved = loadJsonStorage(STORAGE_KEY_STICKER_REACTIONS, {});
    if (saved && typeof saved === 'object') {
      for (const [gMsgID, list] of Object.entries(saved)) {
        if (Array.isArray(list)) {
          stickerReactionsMap.set(String(gMsgID), list);
        }
      }
    }
  }

  function saveStickerReactions() {
    const obj = {};
    for (const [k, v] of stickerReactionsMap.entries()) {
      obj[k] = v;
    }
    saveJsonStorage(STORAGE_KEY_STICKER_REACTIONS, obj);
  }

  function recordStickerReaction(gMsgID, rType, rIcon) {
    const key = String(gMsgID);
    const list = stickerReactionsMap.get(key) ? [...stickerReactionsMap.get(key)] : [];
    const existing = list.find((item) => Number(item.rType) === Number(rType) && item.rIcon === rIcon);
    if (existing) {
      existing.count = (existing.count || 1) + 1;
    } else {
      list.push({ rType: Number(rType), rIcon, count: 1 });
    }
    stickerReactionsMap.set(key, list);
    saveStickerReactions();
    renderAllStickerBadges();
  }

  loadStickerReactions();
  loadInitialConfig();

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'zcr-bridge') {
      return;
    }
    if (event.data.type === 'CONFIG_UPDATE' && event.data.payload) {
      config = event.data.payload;
      rebuildReactionMap();
      refreshInjectedPickers();
    }
  });

  window.postMessage({ source: 'zcr-main', type: 'REQUEST_CONFIG' }, '*');

  // ---------------------------------------------------------------------------
  // 1. JSON.stringify Hook (sendReactionMessage serialization interception)
  // ---------------------------------------------------------------------------
  const originalStringify = JSON.stringify;

  JSON.stringify = function hookedStringify(value, replacer, space) {
    let targetValue = value;

    try {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (Array.isArray(value.rMsg) && ('rIcon' in value || 'rType' in value)) {
          const now = Date.now();
          let chosen = null;

          if (pendingOverride && pendingOverride.expiresAt > now) {
            chosen = pendingOverride;
            pendingOverride = null;
          } else if (
            config.overrideMode &&
            Number(value.rType) === Number(config.overrideTargetRType) &&
            Array.isArray(config.reactions) &&
            config.reactions.length > 0
          ) {
            chosen = {
              rType: Number(config.reactions[0].rType),
              rIcon: config.reactions[0].rIcon
            };
          }

          let nextRMsg = value.rMsg;
          let stickerTargetUsed = null;

          if (pendingStickerTarget && pendingStickerTarget.expiresAt > now) {
            nextRMsg = [
              {
                gMsgID: String(pendingStickerTarget.gMsgID),
                cMsgID: Number(pendingStickerTarget.cMsgID),
                msgType: 4
              }
            ];
            stickerTargetUsed = pendingStickerTarget;
            pendingStickerTarget = null;
          }

          if ((chosen && Number.isFinite(chosen.rType) && (chosen.rIcon || chosen.rType === -1)) || stickerTargetUsed) {
            targetValue = {
              ...value,
              rMsg: nextRMsg,
              rType: chosen && Number.isFinite(chosen.rType) ? chosen.rType : value.rType,
              rIcon: chosen && typeof chosen.rIcon === 'string' ? chosen.rIcon : value.rIcon
            };
            registerRuntimeReaction(targetValue.rType, targetValue.rIcon);

            if (stickerTargetUsed) {
              if (Number(targetValue.rType) === -1) {
                stickerReactionsMap.delete(String(stickerTargetUsed.gMsgID));
                saveStickerReactions();
                renderAllStickerBadges();
              } else {
                recordStickerReaction(stickerTargetUsed.gMsgID, targetValue.rType, targetValue.rIcon);
              }
              console.info(LOG_PREFIX, 'Dispatched sticker reaction:', {
                gMsgID: stickerTargetUsed.gMsgID,
                cMsgID: stickerTargetUsed.cMsgID,
                rType: targetValue.rType,
                rIcon: targetValue.rIcon
              });
            } else {
              console.info(LOG_PREFIX, 'Injected custom reaction into serialized payload:', {
                original: { rType: value.rType, rIcon: value.rIcon },
                custom: { rType: targetValue.rType, rIcon: targetValue.rIcon }
              });
            }
          }

          for (const msgRef of targetValue.rMsg) {
            if (msgRef && (msgRef.cMsgID || msgRef.gMsgID)) {
              const entry = { rType: targetValue.rType, rIcon: targetValue.rIcon };
              if (msgRef.cMsgID) lastSentByMsgId.set(String(msgRef.cMsgID), entry);
              if (msgRef.gMsgID) lastSentByMsgId.set(String(msgRef.gMsgID), entry);
            }
          }

          lastOutgoingReaction = {
            rType: targetValue.rType,
            rIcon: targetValue.rIcon,
            timestamp: now
          };
        }

        if (Array.isArray(value.react_list) && (value.toid || value.grid)) {
          console.debug(LOG_PREFIX, 'Outgoing reaction envelope:', {
            target: value.toid ? `toid:${value.toid}` : `grid:${value.grid}`,
            count: value.react_list.length
          });
        }
      }
    } catch (err) {
      console.warn(LOG_PREFIX, 'JSON.stringify hook error:', err);
    }

    return originalStringify.call(this, targetValue, replacer, space);
  };

  // ---------------------------------------------------------------------------
  // 2. Network Response Inspector (fetch & XHR for /api/message/reaction & /api/group/reaction)
  // ---------------------------------------------------------------------------
  function isReactionEndpoint(url) {
    if (typeof url !== 'string') return false;
    return REACTION_ENDPOINTS.some((ep) => url.includes(ep));
  }

  function reportApiResponse(url, status, rawText) {
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      // Non-JSON response
    }

    const endpoint = REACTION_ENDPOINTS.find((ep) => url.includes(ep)) || url;
    const errorCode = parsed && typeof parsed.error_code !== 'undefined' ? parsed.error_code : 'encrypted/unknown';
    const errorMessage = parsed && parsed.error_message ? parsed.error_message : '';

    const logEntry = {
      timestamp: new Date().toISOString(),
      endpoint,
      status,
      error_code: errorCode,
      error_message: errorMessage,
      rType: lastOutgoingReaction ? lastOutgoingReaction.rType : null,
      rIcon: lastOutgoingReaction ? lastOutgoingReaction.rIcon : null,
      hasEncryptedData: Boolean(parsed && typeof parsed.data === 'string')
    };

    console.info(LOG_PREFIX, 'Reaction API response:', logEntry);
    window.postMessage({ source: 'zcr-main', type: 'API_LOG', payload: logEntry }, '*');
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = async function hookedFetch(input) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const response = await originalFetch.apply(this, arguments);

      if (isReactionEndpoint(url)) {
        try {
          const clone = response.clone();
          clone.text().then((text) => reportApiResponse(url, response.status, text)).catch(() => {});
        } catch (_) {
          // Ignore clone errors
        }
      }

      return response;
    };
  }

  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function hookedOpen(method, url) {
    this._zcrUrl = typeof url === 'string' ? url : '';
    return originalXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function hookedSend() {
    if (this._zcrUrl && isReactionEndpoint(this._zcrUrl)) {
      this.addEventListener('loadend', () => {
        try {
          reportApiResponse(this._zcrUrl, this.status, this.responseText || '');
        } catch (_) {
          // Ignore XHR inspection errors
        }
      });
    }
    return originalXhrSend.apply(this, arguments);
  };

  // ---------------------------------------------------------------------------
  // 3. React Fiber Helpers & iconMap Registration
  // ---------------------------------------------------------------------------
  const trackedIconMaps = [];

  function patchKnownIconMaps(rType, rIcon) {
    for (const iconMap of trackedIconMaps) {
      if (iconMap && typeof iconMap === 'object' && !iconMap[rType]) {
        iconMap[rType] = rIcon;
      }
    }
  }

  function getReactFiber(el) {
    if (!el) return null;
    for (const key in el) {
      if (key.startsWith('__reactInternalInstance') || key.startsWith('__reactFiber$')) {
        return el[key];
      }
    }
    return null;
  }

  function findFiberPropUpToDepth(el, propName, maxDepth = 15) {
    let fiber = getReactFiber(el);
    let depth = 0;
    while (fiber && depth < maxDepth) {
      if (fiber.memoizedProps && typeof fiber.memoizedProps[propName] !== 'undefined') {
        return fiber.memoizedProps[propName];
      }
      if (fiber.stateNode && fiber.stateNode[propName]) {
        return fiber.stateNode[propName];
      }
      fiber = fiber.return;
      depth += 1;
    }
    return null;
  }

  function tryPatchIconMapFromElement(el) {
    let fiber = getReactFiber(el);
    let depth = 0;
    while (fiber && depth < 18) {
      const candidates = [
        fiber.memoizedProps && fiber.memoizedProps.iconMap,
        fiber.memoizedState && fiber.memoizedState.iconMap,
        fiber.stateNode && fiber.stateNode.iconMap
      ];

      for (const iconMap of candidates) {
        if (iconMap && typeof iconMap === 'object' && !patchedIconMaps.has(iconMap)) {
          for (const [rType, item] of customByType.entries()) {
            if (!iconMap[rType]) {
              iconMap[rType] = item.rIcon;
            }
          }
          for (const [rType, rIcon] of runtimeMap.entries()) {
            if (!iconMap[rType]) {
              iconMap[rType] = rIcon;
            }
          }
          patchedIconMaps.add(iconMap);
          trackedIconMaps.push(iconMap);
          console.info(LOG_PREFIX, 'Patched runtime iconMap with custom & deterministic reactions.');
        }
      }

      fiber = fiber.return;
      depth += 1;
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Enhanced .zcr-popover UI (Quick-send, Search/Categories, Saved, Favorites, Recents, Unicode Grid)
  // ---------------------------------------------------------------------------
  function findAnyVisibleSendReaction() {
    if (typeof cachedSendReaction === 'function') {
      return cachedSendReaction;
    }
    const candidates = document.querySelectorAll(
      '.emoji-list-wrapper, .reaction-emoji-list, .msg-item, [class*="message"]'
    );
    for (const el of candidates) {
      const fn = findFiberPropUpToDepth(el, 'sendReaction', 15);
      if (typeof fn === 'function') {
        cachedSendReaction = fn;
        return fn;
      }
    }
    return null;
  }

  function buildPickerElement(sendReaction, stickerTarget = null) {
    const container = document.createElement('div');
    container.className = stickerTarget ? 'zcr-picker zcr-sticker-picker' : 'zcr-picker';
    container.setAttribute('data-open', 'false');

    const triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = stickerTarget ? 'zcr-trigger-btn zcr-sticker-trigger' : 'zcr-trigger-btn';
    triggerBtn.textContent = '+';
    triggerBtn.title = stickerTarget ? 'React to Sticker' : 'Custom & Unicode Reactions';

    const popover = document.createElement('div');
    popover.className = 'zcr-popover';
    popover.setAttribute('data-open', 'false');
    popover.addEventListener('click', (e) => e.stopPropagation());
    popover.addEventListener('mousedown', (e) => e.stopPropagation());

    const closePopover = () => {
      container.setAttribute('data-open', 'false');
      popover.setAttribute('data-open', 'false');
    };

    // Quick-send input + Search input
    const inputRow = document.createElement('div');
    inputRow.className = 'zcr-input-row';

    const quickSendInput = document.createElement('input');
    quickSendInput.type = 'text';
    quickSendInput.className = 'zcr-input';
    quickSendInput.placeholder = 'Quick-send emoji/text (Enter)';

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'zcr-input';
    searchInput.placeholder = 'Filter emojis...';

    inputRow.appendChild(quickSendInput);
    inputRow.appendChild(searchInput);

    // Category tabs
    let activeCategory = 'all';
    const tabsEl = document.createElement('div');
    tabsEl.className = 'zcr-tabs';

    const scrollBody = document.createElement('div');
    scrollBody.className = 'zcr-scroll-body';

    const dispatchCustomReaction = (rIcon, explicitRType = null) => {
      const trimmed = typeof rIcon === 'string' ? rIcon.trim() : '';
      if (!trimmed) return;

      const payload = resolveReactionPayload(trimmed, explicitRType);
      registerRuntimeReaction(payload.rType, payload.rIcon);
      addRecentEmoji(payload.rIcon);

      pendingOverride = {
        rType: payload.rType,
        rIcon: payload.rIcon,
        expiresAt: Date.now() + 2500
      };

      if (stickerTarget) {
        pendingStickerTarget = {
          gMsgID: String(stickerTarget.gMsgID),
          cMsgID: Number(stickerTarget.cMsgID),
          msgType: 4,
          expiresAt: Date.now() + 2500
        };
      }

      const activeSendReaction = typeof sendReaction === 'function' ? sendReaction : findAnyVisibleSendReaction();
      if (typeof activeSendReaction === 'function') {
        cachedSendReaction = activeSendReaction;
        activeSendReaction({
          rType: payload.rType,
          rIcon: payload.rIcon
        });
      } else {
        pendingStickerTarget = null;
        console.warn(LOG_PREFIX, 'sendReaction prop not found on any React Fiber in active chat.');
      }

      closePopover();
    };

    const makeEmojiButton = (rIcon, title, explicitRType = null, isTextChip = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `zcr-emoji-btn${isTextChip ? ' zcr-emoji-btn--text' : ''}`;
      btn.textContent = rIcon;
      btn.title = `${title}\n(Right-click to pin/unpin favorite)`;

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dispatchCustomReaction(rIcon, explicitRType);
      });

      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFavoriteEmoji(rIcon);
        renderPopoverContent();
      });

      return btn;
    };

    const renderTabs = () => {
      tabsEl.replaceChildren();
      for (const tab of CATEGORY_TABS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'zcr-tab';
        btn.textContent = tab.label;
        btn.setAttribute('data-active', String(activeCategory === tab.id));
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          activeCategory = tab.id;
          renderTabs();
          renderPopoverContent();
        });
        tabsEl.appendChild(btn);
      }

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'zcr-clear-btn';
      clearBtn.textContent = 'Clear';
      clearBtn.title = 'Clear reaction';
      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        pendingOverride = {
          rType: -1,
          rIcon: '',
          expiresAt: Date.now() + 2500
        };

        if (stickerTarget) {
          pendingStickerTarget = {
            gMsgID: String(stickerTarget.gMsgID),
            cMsgID: Number(stickerTarget.cMsgID),
            msgType: 4,
            expiresAt: Date.now() + 2500
          };
          stickerReactionsMap.delete(String(stickerTarget.gMsgID));
          saveStickerReactions();
          renderAllStickerBadges();
        }

        const activeSendReaction = typeof sendReaction === 'function' ? sendReaction : findAnyVisibleSendReaction();
        if (typeof activeSendReaction === 'function') {
          cachedSendReaction = activeSendReaction;
          activeSendReaction({ rType: -1, rIcon: '' });
        } else {
          pendingStickerTarget = null;
        }
        closePopover();
      });
      tabsEl.appendChild(clearBtn);
    };

    const renderPopoverContent = () => {
      scrollBody.replaceChildren();
      const query = searchInput.value.trim().toLowerCase();

      // 1. Saved / Custom Reactions from popup.html
      if (customByType.size > 0) {
        const customSection = document.createElement('div');
        customSection.className = 'zcr-section';
        const title = document.createElement('div');
        title.className = 'zcr-section-title';
        title.textContent = 'Custom / Saved';
        const row = document.createElement('div');
        row.className = 'zcr-custom-row';

        for (const item of customByType.values()) {
          if (query && !item.label.toLowerCase().includes(query) && !item.rIcon.toLowerCase().includes(query)) {
            continue;
          }
          const isShortText = item.rIcon.length > 2 && !/\p{Emoji}/u.test(item.rIcon);
          row.appendChild(
            makeEmojiButton(item.rIcon, `${item.label} (rType: ${item.rType})`, item.rType, isShortText)
          );
        }

        if (row.childElementCount > 0) {
          customSection.appendChild(title);
          customSection.appendChild(row);
          scrollBody.appendChild(customSection);
        }
      }

      // 2. Favorites
      const favSection = document.createElement('div');
      favSection.className = 'zcr-section';
      const favTitle = document.createElement('div');
      favTitle.className = 'zcr-section-title';
      favTitle.textContent = 'Favorites (Right-click to pin)';
      favSection.appendChild(favTitle);

      if (favoriteEmojis.length > 0) {
        const favGrid = document.createElement('div');
        favGrid.className = 'zcr-unicode-grid';
        for (const em of favoriteEmojis) {
          if (query && !em.toLowerCase().includes(query)) continue;
          const payload = resolveReactionPayload(em);
          favGrid.appendChild(makeEmojiButton(em, `${em} (rType: ${payload.rType})`, payload.rType));
        }
        if (favGrid.childElementCount > 0) {
          favSection.appendChild(favGrid);
          scrollBody.appendChild(favSection);
        }
      } else if (!query) {
        const hint = document.createElement('div');
        hint.className = 'zcr-empty-hint';
        hint.textContent = 'Right-click any emoji below to pin here.';
        favSection.appendChild(hint);
        scrollBody.appendChild(favSection);
      }

      // 3. Recently Used
      if (recentEmojis.length > 0) {
        const recSection = document.createElement('div');
        recSection.className = 'zcr-section';
        const recTitle = document.createElement('div');
        recTitle.className = 'zcr-section-title';
        recTitle.textContent = 'Recently Used';
        const recGrid = document.createElement('div');
        recGrid.className = 'zcr-unicode-grid';

        for (const em of recentEmojis) {
          if (query && !em.toLowerCase().includes(query)) continue;
          const payload = resolveReactionPayload(em);
          recGrid.appendChild(makeEmojiButton(em, `${em} (rType: ${payload.rType})`, payload.rType));
        }
        if (recGrid.childElementCount > 0) {
          recSection.appendChild(recTitle);
          recSection.appendChild(recGrid);
          scrollBody.appendChild(recSection);
        }
      }

      // 4. All Unicode Emojis
      const uniSection = document.createElement('div');
      uniSection.className = 'zcr-section';
      const uniTitle = document.createElement('div');
      uniTitle.className = 'zcr-section-title';
      uniTitle.textContent = `Unicode Emojis (${activeCategory})`;
      const uniGrid = document.createElement('div');
      uniGrid.className = 'zcr-unicode-grid';

      for (const entry of UNICODE_CATALOG) {
        if (activeCategory !== 'all' && entry.category !== activeCategory) continue;
        if (query && !entry.emoji.includes(query) && !entry.keywords.includes(query)) continue;

        const payload = resolveReactionPayload(entry.emoji);
        uniGrid.appendChild(
          makeEmojiButton(entry.emoji, `${entry.emoji} (rType: ${payload.rType})`, payload.rType)
        );
      }

      uniSection.appendChild(uniTitle);
      uniSection.appendChild(uniGrid);
      scrollBody.appendChild(uniSection);
    };

    quickSendInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        const text = quickSendInput.value.trim();
        if (text) {
          dispatchCustomReaction(text);
          quickSendInput.value = '';
        }
      }
    });

    searchInput.addEventListener('input', () => renderPopoverContent());
    searchInput.addEventListener('keydown', (e) => e.stopPropagation());

    renderTabs();
    renderPopoverContent();
    container._zcrRenderButtons = renderPopoverContent;

    const positionPopover = () => {
      const rect = triggerBtn.getBoundingClientRect();
      const popW = popover.offsetWidth || 304;
      const popH = popover.offsetHeight || 360;
      const margin = 8;

      let left = rect.right - popW;
      if (left < margin) {
        left = rect.left;
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - popW - margin));

      let top = rect.top - popH - 6;
      if (top < margin) {
        top = Math.min(rect.bottom + 6, window.innerHeight - popH - margin);
      }
      top = Math.max(margin, top);

      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
      popover.style.right = 'auto';
      popover.style.bottom = 'auto';
    };

    triggerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = popover.getAttribute('data-open') === 'true';

      // Close any other open popovers
      document.querySelectorAll('.zcr-popover[data-open="true"]').forEach((p) => {
        if (p !== popover) p.setAttribute('data-open', 'false');
      });
      document.querySelectorAll('.zcr-picker[data-open="true"]').forEach((c) => {
        if (c !== container) c.setAttribute('data-open', 'false');
      });

      if (isOpen) {
        closePopover();
        return;
      }

      if (popover.parentElement !== document.body && document.body) {
        document.body.appendChild(popover);
      }
      renderPopoverContent();
      container.setAttribute('data-open', 'true');
      popover.setAttribute('data-open', 'true');
      positionPopover();
      requestAnimationFrame(positionPopover);
    });

    const onDocClick = (e) => {
      if (popover.getAttribute('data-open') !== 'true') return;
      if (!popover.contains(e.target) && !triggerBtn.contains(e.target)) {
        closePopover();
      }
    };

    const onDocKeyDown = (e) => {
      if (e.key === 'Escape' && popover.getAttribute('data-open') === 'true') {
        closePopover();
      }
    };

    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onDocKeyDown, true);

    popover.appendChild(inputRow);
    popover.appendChild(tabsEl);
    popover.appendChild(scrollBody);

    container.appendChild(triggerBtn);
    return container;
  }

  function refreshInjectedPickers() {
    document.querySelectorAll('.zcr-picker').forEach((picker) => {
      if (typeof picker._zcrRenderButtons === 'function') {
        picker._zcrRenderButtons();
      }
    });
  }

  function enhanceReactionLists() {
    document.querySelectorAll('.reaction-emoji-list').forEach((listEl) => {
      if (listEl.getAttribute('data-zcr-initialized') === 'true') return;
      listEl.setAttribute('data-zcr-initialized', 'true');

      const wrapperEl = listEl.closest('.emoji-list-wrapper') || listEl;
      tryPatchIconMapFromElement(wrapperEl);

      const sendReaction = findFiberPropUpToDepth(wrapperEl, 'sendReaction', 12);
      if (typeof sendReaction === 'function') {
        cachedSendReaction = sendReaction;
      }
      const pickerEl = buildPickerElement(sendReaction);
      listEl.appendChild(pickerEl);
    });
  }

  const lastSentByMsgId = new Map();

  function extractReactionFromFiber(el) {
    let cur = getReactFiber(el);
    let depth = 0;
    while (cur && depth < 10) {
      const props = cur.memoizedProps;
      if (props && typeof props === 'object') {
        const candidates = [
          props,
          props.reaction,
          props.item,
          props.data,
          props.emoji,
          props.react
        ];
        for (const c of candidates) {
          if (c && typeof c === 'object' && typeof c.rType !== 'undefined') {
            const rType = Number(c.rType);
            if (Number.isFinite(rType)) {
              return { rType, rIcon: c.rIcon || '' };
            }
          }
        }
        if (typeof props.type !== 'undefined' && Number.isFinite(Number(props.type)) && Number(props.type) >= 200) {
          return { rType: Number(props.type), rIcon: props.rIcon || props.icon || '' };
        }
        // Check message reaction arrays if present
        const msgObj = props.message || props.msg || props.data;
        if (msgObj && typeof msgObj === 'object') {
          const msgId = msgObj.cMsgID || msgObj.msgId || msgObj.gMsgID;
          if (msgId && lastSentByMsgId.has(String(msgId))) {
            return lastSentByMsgId.get(String(msgId));
          }
        }
      }
      cur = cur.return;
      depth += 1;
    }
    return null;
  }

  function renderCustomBadgesInDom() {
    // Match Zalo reaction pill icons & emoji-sizer spans inside message reaction containers
    const candidates = document.querySelectorAll(
      '.msg-reaction-icon, .reaction-item, [class*="reaction"] .emoji-sizer, [class*="reaction"] [class*="emoji"]'
    );

    candidates.forEach((el) => {
      if (el.closest('.zcr-picker') || el.closest('.reaction-emoji-list')) return;
      if (el.querySelector('.zcr-custom-badge') || el.classList.contains('zcr-custom-badge')) return;

      const found = extractReactionFromFiber(el);
      if (!found) return;

      const rType = Number(found.rType);
      const custom = customByType.get(rType);
      const runtimeIcon = runtimeMap.get(rType);
      const resolvedIcon = (custom && custom.rIcon) || runtimeIcon || found.rIcon;

      // Only override if it's a registered custom/runtime rType (or unassigned >= 200)
      if (!custom && !runtimeIcon && rType < 200) return;
      if (!resolvedIcon) return;

      // Find the inner sprite span if el is a wrapper, otherwise style el itself
      const spriteSlot = el.classList.contains('emoji-sizer')
        ? el
        : el.querySelector('.emoji-sizer, .emoji-outer, span[style*="background"]');

      const target = spriteSlot || el;
      target.classList.add('zcr-emoji-slot-override');
      const span = document.createElement('span');
      span.className = 'zcr-custom-badge';
      span.textContent = resolvedIcon;
      target.replaceChildren(span);
    });
  }

  function extractStickerTarget(el) {
    const rootFiber = getReactFiber(el);
    if (!rootFiber) return null;

    let childStickerId = null;
    if (rootFiber.memoizedProps) {
      childStickerId =
        (rootFiber.memoizedProps.sticker && rootFiber.memoizedProps.sticker.id) ||
        (rootFiber.memoizedProps.UIContent && rootFiber.memoizedProps.UIContent.id) ||
        null;
    }

    let cur = rootFiber;
    let depth = 0;
    while (cur && depth < 5) {
      const props = cur.memoizedProps;
      if (props && typeof props === 'object') {
        if (!childStickerId) {
          childStickerId =
            (props.sticker && props.sticker.id) ||
            (props.UIContent && props.UIContent.id) ||
            null;
        }

        const msgData = props.data || props.messageInfo;
        if (msgData && typeof msgData === 'object') {
          const msgType = Number(msgData.msgType);
          const isSticker = msgType === 4 || msgData.originMsgType === 'chat.sticker';

          // Direct individual sticker element (msgType: 4)
          if (isSticker && msgData.msgId && !String(msgData.msgId).startsWith('grp')) {
            return {
              gMsgID: String(msgData.msgId),
              cMsgID: Number(msgData.cliMsgId || msgData.cMsgID || 0),
              msgType: 4,
              syncedReactions: msgData.reactions || msgData.reactList || null
            };
          }

          // Virtual stickerGroupMessage wrapper (msgType: 2502): match exact child by sticker.id
          if (msgType === 2502 && childStickerId && Array.isArray(msgData.message)) {
            const matched = msgData.message.find((m) => {
              if (!m || typeof m !== 'object') return false;
              const mId = m.id || m.stickerId || (m.UIContent && m.UIContent.id);
              return mId === childStickerId && (Number(m.msgType) === 4 || m.originMsgType === 'chat.sticker');
            });
            if (matched && matched.msgId) {
              return {
                gMsgID: String(matched.msgId),
                cMsgID: Number(matched.cliMsgId || matched.cMsgID || 0),
                msgType: 4,
                syncedReactions: matched.reactions || matched.reactList || null
              };
            }
          }

          // Do not walk past a 2502 group wrapper without a matched child sticker
          if (msgType === 2502) {
            return null;
          }
        }
      }
      cur = cur.return;
      depth += 1;
    }
    return null;
  }

  function renderStickerBadges(hostEl, gMsgID) {
    const reactions = stickerReactionsMap.get(String(gMsgID));
    let container = hostEl.querySelector(':scope > .zcr-sticker-badges');

    if (!reactions || reactions.length === 0) {
      if (container) container.remove();
      return;
    }

    if (!container) {
      container = document.createElement('div');
      container.className = 'zcr-sticker-badges';
      hostEl.appendChild(container);
    }

    container.replaceChildren();
    for (const item of reactions) {
      const pill = document.createElement('span');
      pill.className = 'zcr-sticker-badge';
      pill.title = `${item.rIcon} (rType: ${item.rType}) — Click to resend`;

      pill.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        const cMsgID = Number(hostEl.getAttribute('data-zcr-sticker-cid') || 0);
        const rType = Number(item.rType);
        const rIcon = item.rIcon;

        pendingOverride = {
          rType,
          rIcon,
          expiresAt: Date.now() + 2500
        };
        pendingStickerTarget = {
          gMsgID: String(gMsgID),
          cMsgID,
          msgType: 4,
          expiresAt: Date.now() + 2500
        };

        const activeSendReaction = findAnyVisibleSendReaction();
        if (typeof activeSendReaction === 'function') {
          cachedSendReaction = activeSendReaction;
          activeSendReaction({ rType, rIcon });
        } else {
          pendingStickerTarget = null;
          console.warn(LOG_PREFIX, 'sendReaction prop not found on any React Fiber in active chat.');
        }
      });

      const iconSpan = document.createElement('span');
      iconSpan.textContent = item.rIcon;
      pill.appendChild(iconSpan);

      if (item.count > 1) {
        const countSpan = document.createElement('span');
        countSpan.className = 'zcr-sticker-badge-count';
        countSpan.textContent = String(item.count);
        pill.appendChild(countSpan);
      }
      container.appendChild(pill);
    }

    const clearStickerBtn = document.createElement('button');
    clearStickerBtn.type = 'button';
    clearStickerBtn.className = 'zcr-sticker-clear';
    clearStickerBtn.textContent = '× Clear';
    clearStickerBtn.title = 'Clear sticker reactions';
    clearStickerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const cMsgID = Number(hostEl.getAttribute('data-zcr-sticker-cid') || 0);
      pendingOverride = { rType: -1, rIcon: '', expiresAt: Date.now() + 2500 };
      pendingStickerTarget = {
        gMsgID: String(gMsgID),
        cMsgID,
        msgType: 4,
        expiresAt: Date.now() + 2500
      };

      stickerReactionsMap.delete(String(gMsgID));
      saveStickerReactions();
      renderStickerBadges(hostEl, gMsgID);

      const activeSendReaction = findAnyVisibleSendReaction();
      if (typeof activeSendReaction === 'function') {
        cachedSendReaction = activeSendReaction;
        activeSendReaction({ rType: -1, rIcon: '' });
      } else {
        pendingStickerTarget = null;
      }
    });
    container.appendChild(clearStickerBtn);
  }

  function renderAllStickerBadges() {
    document.querySelectorAll('.zcr-sticker-host[data-zcr-sticker-id]').forEach((hostEl) => {
      renderStickerBadges(hostEl, hostEl.getAttribute('data-zcr-sticker-id'));
    });
  }

  function enhanceStickerMessages() {
    const candidates = document.querySelectorAll(
      '[class*="sticker"], .card--sticker, img[src*="sticker"]'
    );

    candidates.forEach((el) => {
      if (el.closest('.zcr-picker') || el.closest('.zcr-popover')) return;
      if (el.getAttribute('data-zcr-sticker-initialized') === 'true') return;
      if (el.closest('[data-zcr-sticker-initialized="true"]')) return;

      const target = extractStickerTarget(el);
      if (!target || !target.gMsgID) return;

      // Avoid duplicate triggers for the same gMsgID
      if (document.querySelector(`.zcr-sticker-host[data-zcr-sticker-id="${CSS.escape(target.gMsgID)}"]`)) {
        return;
      }

      el.setAttribute('data-zcr-sticker-initialized', 'true');
      el.setAttribute('data-zcr-sticker-id', target.gMsgID);
      el.setAttribute('data-zcr-sticker-cid', String(target.cMsgID || 0));
      el.classList.add('zcr-sticker-host');

      if (Array.isArray(target.syncedReactions) && target.syncedReactions.length > 0) {
        const merged = target.syncedReactions
          .filter((r) => r && (r.rIcon || typeof r.rType !== 'undefined'))
          .map((r) => ({
            rType: Number(r.rType),
            rIcon: r.rIcon || runtimeMap.get(Number(r.rType)) || '👍',
            count: Number(r.total || r.count || 1)
          }));
        if (merged.length > 0) {
          stickerReactionsMap.set(target.gMsgID, merged);
          saveStickerReactions();
        }
      }

      const pickerEl = buildPickerElement(null, target);
      el.appendChild(pickerEl);
      renderStickerBadges(el, target.gMsgID);
    });
  }

  function startObserver() {
    const root = document.querySelector('#app') || document.body || document.documentElement;
    if (!root) {
      setTimeout(startObserver, 100);
      return;
    }

    const observer = new MutationObserver(() => {
      requestAnimationFrame(() => {
        enhanceReactionLists();
        enhanceStickerMessages();
        renderCustomBadgesInDom();
      });
    });

    observer.observe(root, { childList: true, subtree: true });
    enhanceReactionLists();
    enhanceStickerMessages();
    renderCustomBadgesInDom();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }
})();
