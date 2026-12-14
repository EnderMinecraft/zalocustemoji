const STORAGE_KEY_CONFIG = 'zcr_config_v1';
const STORAGE_KEY_LOGS = 'zcr_api_logs_v1';

const DEFAULT_CONFIG = {
  overrideMode: false,
  overrideTargetRType: 3,
  reactions: [
    { label: 'Fire', rType: 252, rIcon: '🔥' },
    { label: '100', rType: 253, rIcon: '💯' },
    { label: 'Test', rType: 254, rIcon: 'test' },
    { label: 'Rocket', rType: 255, rIcon: '🚀' }
  ]
};

const overrideModeEl = document.getElementById('overrideMode');
const overrideTargetEl = document.getElementById('overrideTargetRType');
const addFormEl = document.getElementById('addForm');
const inputLabelEl = document.getElementById('inputLabel');
const inputIconEl = document.getElementById('inputIcon');
const inputTypeEl = document.getElementById('inputType');
const reactionListEl = document.getElementById('reactionList');
const apiLogsEl = document.getElementById('apiLogs');
const clearLogsBtn = document.getElementById('clearLogsBtn');

let currentConfig = structuredClone(DEFAULT_CONFIG);

function saveConfig() {
  chrome.storage.local.set({ [STORAGE_KEY_CONFIG]: currentConfig });
}

function renderConfig() {
  overrideModeEl.checked = Boolean(currentConfig.overrideMode);
  overrideTargetEl.value = Number.isFinite(Number(currentConfig.overrideTargetRType))
    ? currentConfig.overrideTargetRType
    : 3;

  reactionListEl.replaceChildren();
  currentConfig.reactions.forEach((item, index) => {
    const li = document.createElement('li');
    li.className = 'reaction-item-row';

    const meta = document.createElement('div');
    meta.className = 'reaction-meta';

    const preview = document.createElement('span');
    preview.className = 'reaction-icon-preview';
    preview.textContent = item.rIcon;

    const text = document.createElement('span');
    text.textContent = `${item.label} (rType: ${item.rType})`;

    meta.appendChild(preview);
    meta.appendChild(text);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-remove';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      currentConfig.reactions.splice(index, 1);
      saveConfig();
      renderConfig();
    });

    li.appendChild(meta);
    li.appendChild(removeBtn);
    reactionListEl.appendChild(li);
  });
}

function renderLogs(logs) {
  apiLogsEl.replaceChildren();
  if (!Array.isArray(logs) || logs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No reaction requests captured yet.';
    apiLogsEl.appendChild(empty);
    return;
  }

  for (const log of logs) {
    const div = document.createElement('div');
    const isErr = typeof log.error_code === 'number' && log.error_code !== 0;
    div.className = `log-entry${isErr ? ' error' : ''}`;

    const time = log.timestamp ? log.timestamp.split('T')[1].slice(0, 8) : '';
    div.textContent = `[${time}] ${log.endpoint} | HTTP ${log.status} | error_code: ${log.error_code} | rType=${log.rType} rIcon="${log.rIcon}"`;
    apiLogsEl.appendChild(div);
  }
}

overrideModeEl.addEventListener('change', () => {
  currentConfig.overrideMode = overrideModeEl.checked;
  saveConfig();
});

overrideTargetEl.addEventListener('change', () => {
  const val = Number(overrideTargetEl.value);
  if (Number.isFinite(val) && val >= 0) {
    currentConfig.overrideTargetRType = val;
    saveConfig();
  }
});

addFormEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const label = inputLabelEl.value.trim();
  const rIcon = inputIconEl.value.trim();
  const rType = Number(inputTypeEl.value);

  if (!label || !rIcon || !Number.isFinite(rType) || rType < 0) {
    return;
  }

  currentConfig.reactions.push({ label, rType, rIcon });
  saveConfig();
  renderConfig();

  inputLabelEl.value = '';
  inputIconEl.value = '';
  inputTypeEl.value = '';
});

clearLogsBtn.addEventListener('click', () => {
  chrome.storage.local.set({ [STORAGE_KEY_LOGS]: [] });
  renderLogs([]);
});

chrome.storage.local.get([STORAGE_KEY_CONFIG, STORAGE_KEY_LOGS], (result) => {
  if (result[STORAGE_KEY_CONFIG]) {
    currentConfig = result[STORAGE_KEY_CONFIG];
  } else {
    chrome.storage.local.set({ [STORAGE_KEY_CONFIG]: currentConfig });
  }
  renderConfig();
  renderLogs(result[STORAGE_KEY_LOGS] || []);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[STORAGE_KEY_LOGS]) {
    renderLogs(changes[STORAGE_KEY_LOGS].newValue || []);
  }
});
