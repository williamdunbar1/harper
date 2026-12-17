const { mergeSettings } = globalThis.HARPER_DEFAULTS;

let settings = mergeSettings();
let currentHost = '';

const statusBadge = document.getElementById('statusBadge');
const openOptionsBtn = document.getElementById('openOptionsBtn');
const modeAllBtn = document.getElementById('modeAll');
const modeOnlyBtn = document.getElementById('modeOnly');
const siteLabel = document.getElementById('siteLabel');
const toggleSiteBtn = document.getElementById('toggleSiteBtn');
const correction = [
  ['autoCorrectToggle', 'autoCorrect'],
  ['autoPunctuationToggle', 'autoPunctuation'],
];
const typing = [
  ['predictionToggle', 'nextWordPrediction'],
  ['expandSlangToggle', 'expandSlang'],
  ['skipEnglishToggle', 'skipEnglish'],
];
const preferences = [...correction, ...typing].map(([id, key]) => [document.getElementById(id), key]).filter(([input]) => input);
const aiReviewMode = document.getElementById('aiReviewMode');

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

function updateCounts() {
  for (const [id, group] of [['correctionCount', correction], ['typingCount', typing]]) {
    const count = document.getElementById(id);
    const active = group.filter(([, key]) => settings[key]).length;
    count.textContent = active + '/' + group.length;
    count.setAttribute('aria-label', active + ' de ' + group.length + ' ativos');
  }
}

function render() {
  updateCounts();
  modeAllBtn.classList.toggle('active', settings.mode === 'all');
  modeOnlyBtn.classList.toggle('active', settings.mode === 'only');
  modeAllBtn.setAttribute('aria-pressed', String(settings.mode === 'all'));
  modeOnlyBtn.setAttribute('aria-pressed', String(settings.mode === 'only'));

  for (const [input, key] of preferences) input.checked = Boolean(settings[key]);
  aiReviewMode.value = !settings.ai.enabled ? 'off' : settings.ai.autoAfterPause ? 'auto' : 'manual';

  toggleSiteBtn.hidden = !currentHost;
  if (!currentHost) {
    siteLabel.textContent = 'O Harper não funciona nesta página.';
    statusBadge.textContent = 'Página restrita';
    statusBadge.className = 'badge';
    toggleSiteBtn.disabled = true;
    return;
  }

  const active = isSiteActive(currentHost);
  siteLabel.textContent = 'Site atual: ';
  const siteStrong = document.createElement('strong');
  siteStrong.textContent = currentHost;
  siteLabel.appendChild(siteStrong);
  statusBadge.textContent = active ? 'Ativo aqui' : 'Pausado aqui';
  statusBadge.className = `badge ${active ? 'on' : 'off'}`;
  toggleSiteBtn.disabled = false;
  toggleSiteBtn.textContent = active ? 'Pausar neste site' : 'Ativar neste site';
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

aiReviewMode.addEventListener('change', () => {
  const mode = aiReviewMode.value;
  const ai = settings.ai;
  ai.enabled = mode !== 'off';
  if (ai.enabled) {
    ai.autoAfterPause = mode === 'auto';
    ai[ai.aiMode === 'custom' ? 'customAutoAfterPause' : 'defaultAutoAfterPause'] = ai.autoAfterPause;
  }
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

preferences.forEach(([el, key]) => {
  el.addEventListener('change', () => {
    settings[key] = el.checked;
    updateCounts();
    saveSettings();
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.harperSettings?.newValue) return;
  settings = mergeSettings(changes.harperSettings.newValue);
  render();
});

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) {
    try {
      const parsed = new URL(tab.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const host = parsed.hostname.toLowerCase();
        const store = host === 'chromewebstore.google.com' ||
          (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'));
        if (!store) currentHost = host;
      }
    } catch (_) {}
  }

  chrome.storage.local.get(['harperSettings'], (res) => {
    if (res?.harperSettings) {
      settings = mergeSettings(res.harperSettings);
    }
    render();
    document.body.inert = false;
  });
}

init();
