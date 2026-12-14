(() => {
  const STORAGE_KEY_CONFIG = 'zcr_config_v1';
  const STORAGE_KEY_LOGS = 'zcr_api_logs_v1';

  const DEFAULT_CONFIG = {
    overrideMode: false,
    overrideTargetRType: 3, // Default: override standard thumbs-up (/-strong) when enabled
    reactions: [
      { label: 'Fire', rType: 252, rIcon: '🔥' },
      { label: '100', rType: 253, rIcon: '💯' },
      { label: 'Test', rType: 254, rIcon: 'test' },
      { label: 'Rocket', rType: 255, rIcon: '🚀' }
    ]
  };

  function postConfigToMain(config) {
    try {
      localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(config));
    } catch (_) {
      // Ignore localStorage quota errors
    }

    window.postMessage(
      {
        source: 'zcr-bridge',
        type: 'CONFIG_UPDATE',
        payload: config
      },
      '*'
    );
  }

  // Load config immediately at document_start and relay to MAIN world
  chrome.storage.local.get([STORAGE_KEY_CONFIG], (result) => {
    const config = result[STORAGE_KEY_CONFIG] || DEFAULT_CONFIG;
    if (!result[STORAGE_KEY_CONFIG]) {
      chrome.storage.local.set({ [STORAGE_KEY_CONFIG]: DEFAULT_CONFIG });
    }
    postConfigToMain(config);
  });

  // Live-sync config changes from popup UI
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes[STORAGE_KEY_CONFIG]) {
      postConfigToMain(changes[STORAGE_KEY_CONFIG].newValue || DEFAULT_CONFIG);
    }
  });

  // Relay API verification logs from MAIN world to chrome.storage.local for popup display
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'zcr-main') {
      return;
    }

    if (event.data.type === 'REQUEST_CONFIG') {
      chrome.storage.local.get([STORAGE_KEY_CONFIG], (result) => {
        postConfigToMain(result[STORAGE_KEY_CONFIG] || DEFAULT_CONFIG);
      });
      return;
    }

    if (event.data.type === 'API_LOG') {
      const entry = event.data.payload;
      chrome.storage.local.get([STORAGE_KEY_LOGS], (result) => {
        const logs = Array.isArray(result[STORAGE_KEY_LOGS]) ? result[STORAGE_KEY_LOGS] : [];
        logs.unshift(entry);
        if (logs.length > 15) {
          logs.length = 15;
        }
        chrome.storage.local.set({ [STORAGE_KEY_LOGS]: logs });
      });
    }
  });
})();
