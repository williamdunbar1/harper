const DEFAULT_SETTINGS = {
  mode: 'all',
  autoCorrect: true,
  expandSlang: true,
  skipEnglish: true,
  disabledSites: [],
  enabledSites: [],
  shortcuts: {
    '/pix': 'Chave Pix: ',
  },
};

let settings = { ...DEFAULT_SETTINGS };
let ignoredWords = [];
let currentHost = '';

const statusBadge = document.getElementById('statusBadge');
const modeAllBtn = document.getElementById('modeAll');
const modeOnlyBtn = document.getElementById('modeOnly');
const siteLabel = document.getElementById('siteLabel');
const toggleSiteBtn = document.getElementById('toggleSiteBtn');
const autoCorrectToggle = document.getElementById('autoCorrectToggle');
const expandSlangToggle = document.getElementById('expandSlangToggle');
const skipEnglishToggle = document.getElementById('skipEnglishToggle');
const shortcutKeyInput = document.getElementById('shortcutKey');
const shortcutValInput = document.getElementById('shortcutVal');
const addShortcutBtn = document.getElementById('addShortcutBtn');
const shortcutList = document.getElementById('shortcutList');
const listTitle = document.getElementById('listTitle');
const siteList = document.getElementById('siteList');
const ignoredList = document.getElementById('ignoredList');
const clearCacheBtn = document.getElementById('clearCacheBtn');
const exportBtn = document.getElementById('exportBtn');
const importBtn = document.getElementById('importBtn');
const importFile = document.getElementById('importFile');

function isSiteActive(host) {
  if (!host) return false;
  if (settings.mode === 'only') {
    return settings.enabledSites.includes(host);
  }
  return !settings.disabledSites.includes(host);
}

function saveSettings() {
  chrome.storage.local.set({ harperSettings: settings });
}

function renderChips(container, entries, emptyText, onRemove) {
  container.textContent = '';
  if (!entries.length) {
    const span = document.createElement('span');
    span.className = 'empty';
    span.textContent = emptyText;
    container.appendChild(span);
    return;
  }

  for (const { label, key } of entries) {
    const chip = document.createElement('span');
    chip.className = 'chip';

    const txt = document.createElement('span');
    txt.textContent = label;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '×';
    btn.addEventListener('click', () => onRemove(key));

    chip.append(txt, btn);
    container.appendChild(chip);
  }
}

function render() {
  modeAllBtn.classList.toggle('active', settings.mode === 'all');
  modeOnlyBtn.classList.toggle('active', settings.mode === 'only');
  autoCorrectToggle.checked = Boolean(settings.autoCorrect);
  expandSlangToggle.checked = Boolean(settings.expandSlang);
  skipEnglishToggle.checked = Boolean(settings.skipEnglish);

  if (!currentHost) {
    siteLabel.innerHTML = 'Página interna do navegador';
    statusBadge.textContent = 'Inativo';
    statusBadge.className = 'badge off';
    toggleSiteBtn.textContent = 'Indisponível nesta aba';
    toggleSiteBtn.className = 'btn-main disable';
    toggleSiteBtn.disabled = true;
  } else {
    const active = isSiteActive(currentHost);
    siteLabel.innerHTML = `Site atual: <strong>${currentHost}</strong>`;
    statusBadge.textContent = active ? 'Ativo aqui' : 'Desativado';
    statusBadge.className = `badge ${active ? 'on' : 'off'}`;
    toggleSiteBtn.disabled = false;
    toggleSiteBtn.textContent = active ? 'Desativar neste site' : 'Ativar neste site';
    toggleSiteBtn.className = `btn-main ${active ? 'disable' : 'enable'}`;
  }

  const shortcutEntries = Object.entries(settings.shortcuts || {}).map(([k, v]) => ({
    key: k,
    label: `${k} → ${v.length > 18 ? v.slice(0, 18) + '…' : v}`,
  }));
  renderChips(shortcutList, shortcutEntries, 'Nenhum atalho criado.', (k) => {
    const next = { ...settings.shortcuts };
    delete next[k];
    settings.shortcuts = next;
    saveSettings();
    render();
  });

  const isOnly = settings.mode === 'only';
  listTitle.textContent = isOnly ? 'Sites permitidos' : 'Sites bloqueados';
  const list = isOnly ? settings.enabledSites : settings.disabledSites;
  renderChips(
    siteList,
    list.map((h) => ({ key: h, label: h })),
    isOnly ? 'Nenhum site ativado.' : 'Nenhum site bloqueado.',
    (h) => {
      if (isOnly) {
        settings.enabledSites = settings.enabledSites.filter((x) => x !== h);
      } else {
        settings.disabledSites = settings.disabledSites.filter((x) => x !== h);
      }
      saveSettings();
      render();
    }
  );

  renderChips(
    ignoredList,
    ignoredWords.map((w) => ({ key: w, label: w })),
    'Nenhuma palavra ignorada.',
    (w) => {
      ignoredWords = ignoredWords.filter((x) => x !== w);
      chrome.storage.local.set({ ignoredWords });
      render();
    }
  );
}

modeAllBtn.addEventListener('click', () => {
  settings.mode = 'all';
  saveSettings();
  render();
});

modeOnlyBtn.addEventListener('click', () => {
  settings.mode = 'only';
  saveSettings();
  render();
});

autoCorrectToggle.addEventListener('change', () => {
  settings.autoCorrect = autoCorrectToggle.checked;
  saveSettings();
});

expandSlangToggle.addEventListener('change', () => {
  settings.expandSlang = expandSlangToggle.checked;
  saveSettings();
});

skipEnglishToggle.addEventListener('change', () => {
  settings.skipEnglish = skipEnglishToggle.checked;
  saveSettings();
});

toggleSiteBtn.addEventListener('click', () => {
  if (!currentHost) return;
  if (settings.mode === 'only') {
    settings.enabledSites = settings.enabledSites.includes(currentHost)
      ? settings.enabledSites.filter((h) => h !== currentHost)
      : [...settings.enabledSites, currentHost];
  } else {
    settings.disabledSites = settings.disabledSites.includes(currentHost)
      ? settings.disabledSites.filter((h) => h !== currentHost)
      : [...settings.disabledSites, currentHost];
  }
  saveSettings();
  render();
});

addShortcutBtn.addEventListener('click', () => {
  const key = shortcutKeyInput.value.trim().toLowerCase();
  const val = shortcutValInput.value;
  if (!key || !val) return;
  settings.shortcuts = { ...(settings.shortcuts || {}), [key]: val };
  shortcutKeyInput.value = '';
  shortcutValInput.value = '';
  saveSettings();
  render();
});

clearCacheBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLEAR_USER_CACHE' }, () => {
    clearCacheBtn.textContent = 'Limpo!';
    setTimeout(() => {
      clearCacheBtn.textContent = 'Limpar cache';
    }, 1200);
  });
});

exportBtn.addEventListener('click', async () => {
  const data = await chrome.storage.local.get(['harperSettings', 'ignoredWords', 'harperUserCache']);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'harper-ptbr-backup.json';
  a.click();
  URL.revokeObjectURL(url);
});

importBtn.addEventListener('click', () => importFile.click());

importFile.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const payload = {};
    if (parsed.harperSettings) payload.harperSettings = { ...DEFAULT_SETTINGS, ...parsed.harperSettings };
    if (Array.isArray(parsed.ignoredWords)) payload.ignoredWords = parsed.ignoredWords;
    if (parsed.harperUserCache) payload.harperUserCache = parsed.harperUserCache;
    await chrome.storage.local.set(payload);
    settings = payload.harperSettings || settings;
    ignoredWords = payload.ignoredWords || ignoredWords;
    render();
  } catch (_) {}
  e.target.value = '';
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.harperSettings?.newValue) {
    settings = { ...DEFAULT_SETTINGS, ...changes.harperSettings.newValue };
    render();
  }
  if (Array.isArray(changes.ignoredWords?.newValue)) {
    ignoredWords = changes.ignoredWords.newValue;
    render();
  }
});

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) {
    try {
      const parsed = new URL(tab.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        currentHost = parsed.hostname.toLowerCase();
      }
    } catch (_) {}
  }

  chrome.storage.local.get(['harperSettings', 'ignoredWords'], (res) => {
    if (res?.harperSettings) {
      settings = { ...DEFAULT_SETTINGS, ...res.harperSettings };
    }
    if (Array.isArray(res?.ignoredWords)) {
      ignoredWords = res.ignoredWords;
    }
    render();
  });
}

init();