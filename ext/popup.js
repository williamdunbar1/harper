const DEFAULT_SETTINGS = {
  mode: 'all',
  autoCorrect: true,
  autoPunctuation: true,
  expandSlang: true,
  skipEnglish: true,
  disabledSites: [],
  enabledSites: [],
  shortcuts: {
    '/pix': 'Chave Pix: ',
  },
  ai: {
    enabled: false,
    autoAfterPause: false,
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    apiKey: '',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
  },
};

function mergePopupSettings(raw) {
  return {
    ...DEFAULT_SETTINGS,
    ...(raw || {}),
    disabledSites: Array.isArray(raw?.disabledSites) ? raw.disabledSites : [],
    enabledSites: Array.isArray(raw?.enabledSites) ? raw.enabledSites : [],
    ai: { ...DEFAULT_SETTINGS.ai, ...(raw?.ai || {}) },
  };
}

let settings = mergePopupSettings();
let currentHost = '';

const statusDot = document.getElementById('statusDot');
const statusBadge = document.getElementById('statusBadge');
const openOptionsBtn = document.getElementById('openOptionsBtn');
const modeAllBtn = document.getElementById('modeAll');
const modeOnlyBtn = document.getElementById('modeOnly');
const siteLabel = document.getElementById('siteLabel');
const toggleSiteBtn = document.getElementById('toggleSiteBtn');
const autoCorrectToggle = document.getElementById('autoCorrectToggle');
const autoPunctuationToggle = document.getElementById('autoPunctuationToggle');
const expandSlangToggle = document.getElementById('expandSlangToggle');
const skipEnglishToggle = document.getElementById('skipEnglishToggle');
const aiEnabledToggle = document.getElementById('aiEnabledToggle');

function isSiteActive(host) {
  if (!host) return false;
  if (settings.mode === 'only') {
    return (settings.enabledSites || []).includes(host);
  }
  return !(settings.disabledSites || []).includes(host);
}

function saveSettings() {
  chrome.storage.local.set({ harperSettings: settings });
}

function render() {
  modeAllBtn.classList.toggle('active', settings.mode === 'all');
  modeOnlyBtn.classList.toggle('active', settings.mode === 'only');

  autoCorrectToggle.checked = Boolean(settings.autoCorrect);
  autoPunctuationToggle.checked = Boolean(settings.autoPunctuation);
  expandSlangToggle.checked = Boolean(settings.expandSlang);
  skipEnglishToggle.checked = Boolean(settings.skipEnglish);
  aiEnabledToggle.checked = Boolean(settings.ai?.enabled);

  if (!currentHost) {
    siteLabel.textContent = 'Página interna do navegador';
    statusDot.className = 'dot off';
    statusBadge.textContent = 'Inativo';
    statusBadge.className = 'badge off';
    toggleSiteBtn.textContent = 'Indisponível nesta aba';
    toggleSiteBtn.className = 'btn-main';
    toggleSiteBtn.disabled = true;
    return;
  }

  const active = isSiteActive(currentHost);
  siteLabel.textContent = 'Site atual: ';
  const siteStrong = document.createElement('strong');
  siteStrong.textContent = currentHost;
  siteLabel.appendChild(siteStrong);
  statusDot.className = `dot ${active ? '' : 'off'}`;
  statusBadge.textContent = active ? 'Ativo aqui' : 'Desativado';
  statusBadge.className = `badge ${active ? 'on' : 'off'}`;
  toggleSiteBtn.disabled = false;
  toggleSiteBtn.textContent = active ? 'Desativar neste site' : 'Ativar neste site';
  toggleSiteBtn.className = `btn-main ${active ? 'disable' : 'enable'}`;
}

openOptionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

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

aiEnabledToggle.addEventListener('change', () => {
  settings.ai = { ...DEFAULT_SETTINGS.ai, ...(settings.ai || {}), enabled: aiEnabledToggle.checked };
  saveSettings();
});

toggleSiteBtn.addEventListener('click', () => {
  if (!currentHost) return;
  if (settings.mode === 'only') {
    const list = settings.enabledSites || [];
    settings.enabledSites = list.includes(currentHost)
      ? list.filter((h) => h !== currentHost)
      : [...list, currentHost];
  } else {
    const list = settings.disabledSites || [];
    settings.disabledSites = list.includes(currentHost)
      ? list.filter((h) => h !== currentHost)
      : [...list, currentHost];
  }
  saveSettings();
  render();
});

[
  [autoCorrectToggle, 'autoCorrect'],
  [autoPunctuationToggle, 'autoPunctuation'],
  [expandSlangToggle, 'expandSlang'],
  [skipEnglishToggle, 'skipEnglish'],
].forEach(([el, key]) => {
  el.addEventListener('change', () => {
    settings[key] = el.checked;
    saveSettings();
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.harperSettings?.newValue) return;
  settings = mergePopupSettings(changes.harperSettings.newValue);
  render();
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

  chrome.storage.local.get(['harperSettings'], (res) => {
    if (res?.harperSettings) {
      settings = mergePopupSettings(res.harperSettings);
    }
    render();
  });
}

init();