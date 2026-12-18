const {
  FORBIDDEN_KEYS,
  SLANG_MAP: BUILTIN_SLANG,
  AI_PROVIDERS,
  DEFAULT_SETTINGS,
  mergeSettings,
  getOriginPermissionInfo,
  DEFAULT_AI_WORKER_URL,
} = globalThis.HARPER_DEFAULTS;

const TAB_META = {
  general: {
    title: 'Geral & Motor',
    desc: 'Comportamento da correção em tempo real, pontuação e diagnóstico do WASM.',
  },
  sites: {
    title: 'Sites & Domínios',
    desc: 'Controle em quais endereços a extensão deve atuar ou ficar pausada.',
  },
  shortcuts: {
    title: 'Atalhos & Gírias',
    desc: 'Expansões rápidas de texto e abreviações automáticas.',
  },
  cache: {
    title: 'Cache & Ignoradas',
    desc: 'Vocabulário aprendido com o seu uso e lista de exceções.',
  },
  backup: {
    title: 'Backup & Restauração',
    desc: 'Exporte, importe ou redefina os dados locais da extensão.',
  },
  ai: {
    title: 'IA (2ª Camada)',
    desc: 'Revisão contextual opcional via API externa ou modelo local.',
  },
};

function sanitizeIgnoredWords(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeImportedCache(raw) {
  const wordFreq = Object.create(null);
  const typoFreq = Object.create(null);
  const completionDismissals = Object.create(null);

  if (raw?.wordFreq && typeof raw.wordFreq === 'object' && !Array.isArray(raw.wordFreq)) {
    for (const k of Object.keys(raw.wordFreq)) {
      const clean = k.trim().toLowerCase();
      const v = raw.wordFreq[k];
      if (clean.length >= 2 && !FORBIDDEN_KEYS.has(clean) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        wordFreq[clean] = v;
      }
    }
  }

  if (raw?.typoFreq && typeof raw.typoFreq === 'object' && !Array.isArray(raw.typoFreq)) {
    for (const origKey of Object.keys(raw.typoFreq)) {
      const orig = origKey.trim().toLowerCase();
      const inner = raw.typoFreq[origKey];
      if (orig.length < 2 || FORBIDDEN_KEYS.has(orig) || !inner || typeof inner !== 'object' || Array.isArray(inner)) {
        continue;
      }
      const cleanInner = Object.create(null);
      for (const corrKey of Object.keys(inner)) {
        const corr = corrKey.trim().toLowerCase();
        const v = inner[corrKey];
        if (corr.length >= 2 && !FORBIDDEN_KEYS.has(corr) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
          cleanInner[corr] = v;
        }
      }
      if (Object.keys(cleanInner).length > 0) {
        typoFreq[orig] = cleanInner;
      }
    }
  }

  if (raw?.completionDismissals && typeof raw.completionDismissals === 'object' &&
      !Array.isArray(raw.completionDismissals)) {
    for (const key of Object.keys(raw.completionDismissals)) {
      const clean = key.trim().toLowerCase();
      const value = raw.completionDismissals[key];
      if (clean.length >= 2 && !FORBIDDEN_KEYS.has(clean) &&
          typeof value === 'number' && Number.isFinite(value) && value > 0) {
        completionDismissals[clean] = value;
      }
    }
  }

  return {
    wordFreq,
    typoFreq,
    pairFreq: globalThis.HARPER_DEFAULTS.sanitizePairs(raw?.pairFreq),
    completionDismissals,
  };
}

let settings = mergeSettings();
let ignoredWords = [];
let userCache = { wordFreq: {}, typoFreq: {}, pairFreq: {}, completionDismissals: {} };
let toastTimer = null;
let testTimer = null;
let aiFormDirty = false;

const saveToast = document.getElementById('saveToast');
const pageTitle = document.getElementById('pageTitle');
const pageDesc = document.getElementById('pageDesc');

function showToast(msg = 'Salvo') {
  if (!saveToast) return;
  saveToast.textContent = msg;
  saveToast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => saveToast.classList.remove('visible'), 1500);
}

function saveSettings(msg = 'Salvo') {
  chrome.storage.local.set({ harperSettings: settings }, () => showToast(msg));
}

function saveCache(msg = 'Cache atualizado') {
  chrome.storage.local.set({ harperUserCache: userCache }, () => showToast(msg));
}

function sanitizeDomain(raw) {
  let val = String(raw || '').trim().toLowerCase();
  if (!val) return '';
  val = val.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  if (val.includes('@')) val = val.split('@').pop();
  val = val.split(':')[0].trim();
  if (!val) return '';
  if (val === 'localhost') return 'localhost';
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(val)) {
    const octets = val.split('.').map(Number);
    return octets.every((n) => n >= 0 && n <= 255) ? val : '';
  }
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(val) ? val : '';
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach((b) => {
      const current = b === btn;
      b.classList.toggle('active', current);
      b.setAttribute('aria-current', current ? 'page' : 'false');
    });
    document.querySelectorAll('.section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `tab-${tab}`);
    });
    if (TAB_META[tab]) {
      pageTitle.textContent = TAB_META[tab].title;
      pageDesc.textContent = TAB_META[tab].desc;
    }
  });
});

function renderAll() {
  // Toggles gerais
  document.getElementById('optAutoCorrect').checked = Boolean(settings.autoCorrect);
  document.getElementById('optAutoPunctuation').checked = Boolean(settings.autoPunctuation);
  document.getElementById('optNextWordPrediction').checked = Boolean(settings.nextWordPrediction);
  document.getElementById('optExpandSlang').checked = Boolean(settings.expandSlang);
  document.getElementById('optSkipEnglish').checked = Boolean(settings.skipEnglish);

  // Sites
  const isOnly = settings.mode === 'only';
  document.getElementById('optModeAll').classList.toggle('active', !isOnly);
  document.getElementById('optModeOnly').classList.toggle('active', isOnly);
  document.getElementById('optModeAll').setAttribute('aria-pressed', String(!isOnly));
  document.getElementById('optModeOnly').setAttribute('aria-pressed', String(isOnly));
  document.getElementById('sitesCardTitle').textContent = isOnly ? 'Sites permitidos' : 'Sites bloqueados';
  document.getElementById('sitesCardSub').textContent = isOnly
    ? 'A extensão fica ativa somente nestes domínios.'
    : 'A extensão fica desativada nestes domínios.';

  const activeList = isOnly ? settings.enabledSites : settings.disabledSites;
  document.getElementById('navSitesCount').textContent = activeList.length;

  const sitesGrid = document.getElementById('sitesChipGrid');
  sitesGrid.textContent = '';
  if (activeList.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = isOnly ? 'Nenhum site autorizado ainda.' : 'Nenhum site bloqueado.';
    sitesGrid.appendChild(empty);
  } else {
    for (const host of activeList) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const label = document.createElement('span');
      label.textContent = host;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remover ${host} da lista`);
      rm.addEventListener('click', () => {
        if (isOnly) {
          settings.enabledSites = settings.enabledSites.filter((h) => h !== host);
        } else {
          settings.disabledSites = settings.disabledSites.filter((h) => h !== host);
        }
        saveSettings('Site removido');
        renderAll();
      });
      chip.append(label, rm);
      sitesGrid.appendChild(chip);

    }
  }

  // Atalhos
  const shortcutEntries = Object.entries(settings.shortcuts || {});
  document.getElementById('navShortcutsCount').textContent = shortcutEntries.length;

  const shortcutsTable = document.getElementById('shortcutsTable');
  shortcutsTable.textContent = '';
  if (shortcutEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhum atalho personalizado cadastrado.';
    shortcutsTable.appendChild(empty);
  } else {
    for (const [key, val] of shortcutEntries) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const main = document.createElement('div');
      main.className = 'list-row-main';

      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = key;

      const text = document.createElement('span');
      text.className = 'muted-val';
      text.textContent = val;

      main.append(tag, text);

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-danger';
      delBtn.type = 'button';
      delBtn.style.padding = '3px 8px';
      delBtn.style.fontSize = '11.5px';
      delBtn.textContent = 'Remover';
      delBtn.addEventListener('click', () => {
        const next = { ...settings.shortcuts };
        delete next[key];
        settings.shortcuts = next;
        saveSettings('Atalho removido');
        renderAll();
      });

      row.append(main, delBtn);
      shortcutsTable.appendChild(row);
    }
  }

  // Gírias (nativas + personalizadas)
  const slangMap = settings.slang || { ...BUILTIN_SLANG };
  const slangGrid = document.getElementById('slangGrid');
  slangGrid.textContent = '';
  const slangEntries = Object.entries(slangMap);

  if (slangEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma gíria cadastrada.';
    slangGrid.appendChild(empty);
  } else {
    for (const [k, v] of slangEntries) {
      const chip = document.createElement('span');
      chip.className = 'chip';

      const keyEl = document.createElement('strong');
      keyEl.style.color = '#4ade80';
      keyEl.textContent = k;

      const arrow = document.createTextNode(` → ${v}`);

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.title = 'Remover gíria';
      rm.setAttribute('aria-label', `Remover gíria ${k}`);
      rm.addEventListener('click', () => {
        const next = { ...(settings.slang || BUILTIN_SLANG) };
        delete next[k];
        settings.slang = next;
        saveSettings('Gíria removida');
        renderAll();
      });

      chip.append(keyEl, arrow, rm);
      slangGrid.appendChild(chip);
    }
  }

  // Cache & Ignoradas
  const wordEntries = Object.entries(userCache.wordFreq || {}).sort((a, b) => b[1] - a[1]);
  const typoPairs = [];
  for (const [orig, map] of Object.entries(userCache.typoFreq || {})) {
    for (const [corr, count] of Object.entries(map || {})) {
      if (count > 0) typoPairs.push({ orig, corr, count });
    }
  }
  typoPairs.sort((a, b) => b.count - a.count);
  const dismissedEntries = Object.entries(userCache.completionDismissals || {})
    .sort((a, b) => b[1] - a[1]);

  document.getElementById('statWords').textContent = wordEntries.length;
  document.getElementById('statTypos').textContent = typoPairs.length;
  document.getElementById('statIgnored').textContent = ignoredWords.length;
  document.getElementById('navCacheCount').textContent =
    typoPairs.length + dismissedEntries.length + ignoredWords.length;

  const typosList = document.getElementById('learnedTyposList');
  typosList.textContent = '';
  if (typoPairs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma correção aprendida ainda.';
    typosList.appendChild(empty);
  } else {
    for (const item of typoPairs.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const main = document.createElement('div');
      main.className = 'list-row-main';
      const origEl = document.createElement('span');
      origEl.textContent = item.orig;
      const arrowEl = document.createElement('span');
      arrowEl.style.color = '#71717a';
      arrowEl.textContent = '→';
      const corrEl = document.createElement('strong');
      corrEl.style.color = '#4ade80';
      corrEl.textContent = item.corr;
      const countEl = document.createElement('span');
      countEl.className = 'tag';
      countEl.textContent = `${item.count}×`;
      main.append(origEl, arrowEl, corrEl, countEl);

      const rm = document.createElement('button');
      rm.className = 'btn';
      rm.type = 'button';
      rm.style.padding = '2px 8px';
      rm.style.fontSize = '11px';
      rm.textContent = '×';
      rm.title = 'Esquecer este par';
      rm.setAttribute('aria-label', `Esquecer o par ${item.orig} para ${item.corr}`);
      rm.addEventListener('click', () => {
        if (userCache.typoFreq[item.orig]) {
          delete userCache.typoFreq[item.orig][item.corr];
          if (Object.keys(userCache.typoFreq[item.orig]).length === 0) {
            delete userCache.typoFreq[item.orig];
          }
          saveCache('Par removido');
          renderAll();
        }
      });

      row.append(main, rm);
      typosList.appendChild(row);
    }
  }

  const topWordsList = document.getElementById('topWordsList');
  topWordsList.textContent = '';
  if (wordEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma palavra registrada ainda.';
    topWordsList.appendChild(empty);
  } else {
    for (const [word, count] of wordEntries.slice(0, 50)) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const main = document.createElement('div');
      main.className = 'list-row-main';
      const wordEl = document.createElement('span');
      wordEl.textContent = word;
      const countEl = document.createElement('span');
      countEl.className = 'tag';
      countEl.textContent = `${count}×`;
      main.append(wordEl, countEl);

      const rm = document.createElement('button');
      rm.className = 'btn';
      rm.type = 'button';
      rm.style.padding = '2px 8px';
      rm.style.fontSize = '11px';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remover ${word} do vocabulário`);
      rm.addEventListener('click', () => {
        delete userCache.wordFreq[word];
        for (const key of Object.keys(userCache.pairFreq || {})) {
          if (key.split(' ').includes(word)) delete userCache.pairFreq[key];
        }
        saveCache('Palavra removida');
        renderAll();
      });

      row.append(main, rm);
      topWordsList.appendChild(row);
    }
  }

  const dismissedList = document.getElementById('dismissedCompletionsList');
  dismissedList.textContent = '';
  if (dismissedEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma sugestão dispensada.';
    dismissedList.appendChild(empty);
  } else {
    for (const [word, count] of dismissedEntries.slice(0, 50)) {
      const row = document.createElement('div');
      row.className = 'list-row';
      const main = document.createElement('div');
      main.className = 'list-row-main';
      const wordEl = document.createElement('span');
      wordEl.textContent = word;
      const countEl = document.createElement('span');
      countEl.className = 'tag';
      countEl.textContent = `${count}×`;
      main.append(wordEl, countEl);

      const remove = document.createElement('button');
      remove.className = 'btn';
      remove.type = 'button';
      remove.style.padding = '2px 8px';
      remove.style.fontSize = '11px';
      remove.textContent = '×';
      remove.title = 'Limpar feedback desta sugestão';
      remove.setAttribute('aria-label', `Limpar feedback de ${word}`);
      remove.addEventListener('click', () => {
        delete userCache.completionDismissals[word];
        saveCache('Feedback removido');
        renderAll();
      });

      row.append(main, remove);
      dismissedList.appendChild(row);
    }
  }

  const ignoredGrid = document.getElementById('ignoredChipsGrid');
  ignoredGrid.textContent = '';
  if (ignoredWords.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nenhuma palavra ignorada.';
    ignoredGrid.appendChild(empty);
  } else {
    for (const word of ignoredWords) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const label = document.createElement('span');
      label.textContent = word;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remover ${word} das palavras ignoradas`);
      rm.addEventListener('click', () => {
        ignoredWords = ignoredWords.filter((w) => w !== word);
        chrome.storage.local.set({ ignoredWords }, () => showToast('Removida'));
        renderAll();
      });
      chip.append(label, rm);
      ignoredGrid.appendChild(chip);
    }
  }

  // IA (2ª Camada)
  const ai = settings.ai || DEFAULT_SETTINGS.ai;
  document.getElementById('optAiEnabled').checked = Boolean(ai.enabled);
  document.getElementById('optAiAutoPause').checked = Boolean(ai.autoAfterPause);
  const reviewMode = document.getElementById('optAiReviewMode');
  if (reviewMode) {
    reviewMode.value = !ai.enabled ? 'off' : ai.autoAfterPause ? 'auto' : 'manual';
  }
  const aiMode = ai.aiMode === 'custom' ? 'custom' : 'default';
  if (document.getElementById('optAiMode')) document.getElementById('optAiMode').value = aiMode;
  const defaultCard = document.getElementById('defaultAiCard');
  if (defaultCard) defaultCard.style.display = aiMode === 'default' ? 'block' : 'none';
  const customCard = document.getElementById('customAiCard');
  if (customCard) customCard.style.display = aiMode === 'custom' ? 'block' : 'none';
  const workerUrl = document.getElementById('optAiWorkerUrl');
  if (workerUrl) workerUrl.value = ai.workerUrl || DEFAULT_AI_WORKER_URL;
  if (!aiFormDirty) {
    document.getElementById('optAiProvider').value = ai.provider || 'groq';
    document.getElementById('optAiModel').value = ai.model || '';
    document.getElementById('optAiKey').value = ai.apiKey || '';
    document.getElementById('optAiBaseUrl').value = ai.baseUrl || '';
    document.getElementById('aiKeyHint').textContent = ai.provider === 'ollama' ? '(opcional no Ollama local)' : '';
  }
  const navAi = document.getElementById('navAiStatus');
  if (navAi) {
    navAi.textContent = ai.enabled ? 'ON' : 'OFF';
    navAi.style.color = ai.enabled ? '#4ade80' : '';
  }
}

// Eventos dos toggles gerais
[
  ['optAutoCorrect', 'autoCorrect'],
  ['optAutoPunctuation', 'autoPunctuation'],
  ['optNextWordPrediction', 'nextWordPrediction'],
  ['optExpandSlang', 'expandSlang'],
  ['optSkipEnglish', 'skipEnglish'],
].forEach(([id, key]) => {
  document.getElementById(id)?.addEventListener('change', (e) => {
    settings[key] = e.target.checked;
    saveSettings();
  });
});

// Eventos dos sites
document.getElementById('optModeAll')?.addEventListener('click', () => {
  settings.mode = 'all';
  saveSettings();
  renderAll();
});

document.getElementById('optModeOnly')?.addEventListener('click', () => {
  settings.mode = 'only';
  saveSettings();
  renderAll();
});

document.getElementById('addSiteBtn')?.addEventListener('click', () => {
  const input = document.getElementById('siteDomainInput');
  const host = sanitizeDomain(input.value);
  if (!host) {
    showToast('Domínio inválido');
    return;
  }
  if (settings.mode === 'only') {
    if (!settings.enabledSites.includes(host)) settings.enabledSites.push(host);
  } else {
    if (!settings.disabledSites.includes(host)) settings.disabledSites.push(host);
  }
  input.value = '';
  saveSettings('Site adicionado');
  renderAll();
});

// Eventos dos atalhos
document.getElementById('saveShortcutBtn')?.addEventListener('click', () => {
  const keyEl = document.getElementById('newShortcutKey');
  const valEl = document.getElementById('newShortcutVal');
  const key = keyEl.value.trim().toLowerCase().replace(/\s+/g, '');
  const val = valEl.value;
  if (!key || !val) {
    showToast('Preencha o gatilho (sem espaços) e o texto');
    return;
  }
  settings.shortcuts = { ...(settings.shortcuts || {}), [key]: val };
  keyEl.value = '';
  valEl.value = '';
  saveSettings('Atalho salvo');
  renderAll();
});

// Eventos das gírias
function addNewSlang() {
  const keyEl = document.getElementById('newSlangKey');
  const valEl = document.getElementById('newSlangVal');
  if (!keyEl || !valEl) return;

  const key = keyEl.value.trim().toLowerCase().replace(/\s+/g, '');
  const val = valEl.value.trim();
  if (!key || !val) {
    showToast('Preencha a gíria e a expansão');
    return;
  }

  settings.slang = { ...(settings.slang || BUILTIN_SLANG), [key]: val };
  keyEl.value = '';
  valEl.value = '';
  keyEl.focus();
  saveSettings('Gíria adicionada');
  renderAll();
}

document.getElementById('addSlangBtn')?.addEventListener('click', addNewSlang);
document.getElementById('newSlangKey')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('newSlangVal')?.focus();
});
document.getElementById('newSlangVal')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addNewSlang();
});

document.getElementById('resetSlangBtn')?.addEventListener('click', () => {
  settings.slang = { ...BUILTIN_SLANG };
  saveSettings('Gírias padrão restauradas');
  renderAll();
});

// Eventos do cache e ignoradas
document.getElementById('wipeCacheBtn')?.addEventListener('click', () => {
  if (!confirm('Zerar todo o vocabulário e as correções aprendidas?')) return;
  chrome.runtime.sendMessage({ type: 'CLEAR_USER_CACHE' }, () => {
    userCache = { wordFreq: {}, typoFreq: {}, pairFreq: {}, completionDismissals: {} };
    showToast('Cache zerado');
    renderAll();
  });
});

// Eventos da IA
document.getElementById('optAiEnabled')?.addEventListener('change', (e) => {
  settings.ai = { ...(settings.ai || DEFAULT_SETTINGS.ai), enabled: e.target.checked };
  saveSettings(e.target.checked ? 'IA ativada' : 'IA desativada');
  renderAll();
});

document.getElementById('optAiReviewMode')?.addEventListener('change', (e) => {
  const mode = ['auto', 'manual', 'off'].includes(e.target.value) ? e.target.value : 'manual';
  const ai = settings.ai || DEFAULT_SETTINGS.ai;
  const key = ai.aiMode === 'custom' ? 'customAutoAfterPause' : 'defaultAutoAfterPause';
  const autoAfterPause = mode === 'auto';
  settings.ai = {
    ...ai,
    enabled: mode !== 'off',
    autoAfterPause: mode !== 'off' && autoAfterPause,
    [key]: autoAfterPause,
  };
  saveSettings(mode === 'off' ? 'IA desligada' : mode === 'auto' ? 'IA automática em 1,5 s' : 'IA manual com Alt + I');
  renderAll();
});

document.getElementById('optAiMode')?.addEventListener('change', (e) => {
  const aiMode = e.target.value === 'custom' ? 'custom' : 'default';
  settings.ai = {
    ...(settings.ai || DEFAULT_SETTINGS.ai),
    aiMode,
    autoAfterPause: aiMode === 'custom' ? settings.ai.customAutoAfterPause : settings.ai.defaultAutoAfterPause,
  };
  aiFormDirty = true;
  saveSettings(aiMode === 'default' ? 'IA padrão selecionada' : 'API key própria selecionada');
  renderAll();
});

document.getElementById('switchCustomAiBtn')?.addEventListener('click', () => {
  settings.ai = { ...(settings.ai || DEFAULT_SETTINGS.ai), aiMode: 'custom', autoAfterPause: Boolean(settings.ai?.customAutoAfterPause) };
  aiFormDirty = true;
  saveSettings('API key própria selecionada');
  renderAll();
});

document.getElementById('optAiWorkerUrl')?.addEventListener('input', (e) => {
  aiFormDirty = true;
  settings.ai = { ...(settings.ai || DEFAULT_SETTINGS.ai), workerUrl: e.target.value.trim() };
});

document.getElementById('optAiAutoPause')?.addEventListener('change', (e) => {
  const key = settings.ai.aiMode === 'custom' ? 'customAutoAfterPause' : 'defaultAutoAfterPause';
  settings.ai = { ...settings.ai, [key]: e.target.checked, autoAfterPause: e.target.checked };
  saveSettings();
});

document.getElementById('optAiProvider')?.addEventListener('change', (e) => {
  aiFormDirty = true;
  const provider = e.target.value;
  const preset = AI_PROVIDERS[provider] || AI_PROVIDERS.custom;
  document.getElementById('optAiModel').value = preset.model;
  document.getElementById('optAiBaseUrl').value = preset.url;
  document.getElementById('aiKeyHint').textContent = provider === 'ollama' ? '(opcional no Ollama local)' : '';
});

['optAiModel', 'optAiKey', 'optAiBaseUrl'].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', () => {
    aiFormDirty = true;
  });
});

document.getElementById('toggleAiKeyBtn')?.addEventListener('click', (e) => {
  const input = document.getElementById('optAiKey');
  const hidden = input.type === 'password';
  input.type = hidden ? 'text' : 'password';
  e.target.textContent = hidden ? 'Ocultar' : 'Mostrar';
});

function readAiForm() {
  return {
    ...(settings.ai || DEFAULT_SETTINGS.ai),
    aiMode: document.getElementById('optAiMode')?.value || settings.ai?.aiMode || 'default',
    workerUrl: document.getElementById('optAiWorkerUrl')?.value.trim()
      || settings.ai?.workerUrl
      || DEFAULT_AI_WORKER_URL,
    enabled: document.getElementById('optAiEnabled').checked,
    autoAfterPause: document.getElementById('optAiAutoPause').checked,
    provider: document.getElementById('optAiProvider').value,
    model: document.getElementById('optAiModel').value.trim(),
    apiKey: document.getElementById('optAiKey').value.trim(),
    baseUrl: document.getElementById('optAiBaseUrl').value.trim(),
  };
}

async function ensureHostPermissionForUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: true };
  const info = getOriginPermissionInfo(trimmed);
  if (!info.valid) {
    return { ok: false, error: info.error };
  }
  if (info.isPreset || !chrome.permissions?.request) {
    return { ok: true };
  }
  try {
    const granted = await chrome.permissions.request({ origins: [info.originPattern] });
    if (!granted) {
      return {
        ok: false,
        error: `Permissão negada para acessar ${info.hostname}. Autorize o domínio para usar este endpoint personalizado.`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Não foi possível solicitar permissão para ${info.hostname}: ${err?.message || err}`,
    };
  }
}

document.getElementById('testDefaultAiBtn')?.addEventListener('click', async () => {
  const statusEl = document.getElementById('defaultAiStatus');
  const aiConfig = {
    ...settings.ai,
    aiMode: 'default',
    autoAfterPause: settings.ai.defaultAutoAfterPause,
    workerUrl: document.getElementById('optAiWorkerUrl').value.trim(),
  };
  if (aiConfig.workerUrl) {
    const permission = await ensureHostPermissionForUrl(aiConfig.workerUrl);
    if (!permission.ok) {
      statusEl.textContent = permission.error;
      return;
    }
  }
  settings.ai = aiConfig;
  saveSettings('URL da IA padrão salva');
  if (!String(aiConfig.workerUrl || '').trim()) {
    statusEl.style.color = '#fda4af';
    statusEl.textContent = 'Informe a URL publicada do Worker antes do teste.';
    return;
  }
  statusEl.style.color = '#a1a1aa';
  statusEl.textContent = 'Testando Worker padrão...';
  chrome.runtime.sendMessage({ type: 'AI_TEST', aiConfig }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      statusEl.style.color = '#fda4af';
      statusEl.textContent = `Erro: ${res?.error || chrome.runtime.lastError?.message || 'falha na requisição'}`;
      return;
    }
    statusEl.style.color = '#4ade80';
    statusEl.textContent = `Conectado (${res.ms} ms) → "${res.corrected}"`;
  });
});

document.getElementById('saveAiBtn')?.addEventListener('click', async () => {
  const statusEl = document.getElementById('aiTestStatus');
  const nextAi = readAiForm();
  const perm = await ensureHostPermissionForUrl(nextAi.baseUrl);
  if (!perm.ok) {
    if (statusEl) {
      statusEl.style.color = '#fda4af';
      statusEl.textContent = perm.error;
    }
    showToast('Permissão necessária');
    return;
  }
  settings.ai = nextAi;
  aiFormDirty = false;
  if (statusEl) statusEl.textContent = '';
  saveSettings('Configuração de IA salva');
  renderAll();
});

document.getElementById('testAiBtn')?.addEventListener('click', async () => {
  const statusEl = document.getElementById('aiTestStatus');
  const aiConfig = readAiForm();
  const perm = await ensureHostPermissionForUrl(aiConfig.baseUrl);
  if (!perm.ok) {
    statusEl.style.color = '#fda4af';
    statusEl.textContent = perm.error;
    return;
  }
  statusEl.style.color = '#a1a1aa';
  statusEl.textContent = 'Testando modelo...';

  chrome.runtime.sendMessage({ type: 'AI_TEST', aiConfig }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      statusEl.style.color = '#fda4af';
      statusEl.textContent = `Erro: ${res?.error || chrome.runtime.lastError?.message || 'falha na requisição'}`;
      return;
    }
    statusEl.style.color = '#4ade80';
    statusEl.textContent = `Conectado (${res.ms} ms) → "${res.corrected}"`;
  });
});

document.getElementById('fetchModelsBtn')?.addEventListener('click', async () => {
  const statusEl = document.getElementById('aiTestStatus');
  const picker = document.getElementById('aiModelsPicker');
  const aiConfig = readAiForm();
  const perm = await ensureHostPermissionForUrl(aiConfig.baseUrl);
  if (!perm.ok) {
    statusEl.style.color = '#fda4af';
    statusEl.textContent = perm.error;
    return;
  }

  statusEl.style.color = '#a1a1aa';
  statusEl.textContent = 'Buscando modelos disponíveis...';

  chrome.runtime.sendMessage({ type: 'AI_LIST_MODELS', aiConfig }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      statusEl.style.color = '#fda4af';
      statusEl.textContent = `Erro ao listar: ${res?.error || chrome.runtime.lastError?.message}`;
      return;
    }

    picker.textContent = '';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = `Selecione um modelo (${res.models.length} encontrados)...`;
    picker.appendChild(first);

    for (const id of res.models) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      picker.appendChild(opt);
    }

    picker.style.display = 'block';
    statusEl.style.color = '#4ade80';
    statusEl.textContent = `${res.models.length} modelos carregados. Escolha um na lista acima.`;
  });
});

document.getElementById('aiModelsPicker')?.addEventListener('change', (e) => {
  if (!e.target.value) return;
  aiFormDirty = true;
  document.getElementById('optAiModel').value = e.target.value;
});

document.getElementById('addIgnoredBtn')?.addEventListener('click', () => {
  const input = document.getElementById('newIgnoredInput');
  const word = input.value.trim().toLowerCase();
  if (!word) return;
  if (!ignoredWords.includes(word)) {
    ignoredWords.push(word);
    chrome.storage.local.set({ ignoredWords }, () => showToast('Palavra ignorada'));
  }
  input.value = '';
  renderAll();
});

// Diagnóstico do motor WASM
const testerInput = document.getElementById('testerInput');
const testerMeta = document.getElementById('testerMeta');
const testerResults = document.getElementById('testerResults');

testerInput?.addEventListener('input', () => {
  clearTimeout(testTimer);
  const text = testerInput.value;
  if (!text.trim()) {
    testerMeta.textContent = 'Aguardando texto...';
    testerResults.textContent = '';
    return;
  }

  testTimer = setTimeout(() => {
    chrome.runtime.sendMessage({ type: 'ANALYZE_TEXT', text }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        testerMeta.textContent = 'Erro ao consultar o motor WASM.';
        return;
      }
      testerMeta.textContent = `Tempo de análise: ${res.ms} ms · ${res.lints.length} ${res.lints.length === 1 ? 'aviso' : 'avisos'}`;
      testerResults.textContent = '';
      for (const lint of res.lints) {
        const row = document.createElement('div');
        row.className = 'lint-item';
        const word = text.slice(lint.span.start, lint.span.end);
        const sug = lint.suggestions?.length ? lint.suggestions.join(', ') : 'sem sugestão';
        const left = document.createElement('span');
        const wordStrong = document.createElement('strong');
        wordStrong.textContent = word;
        left.append(wordStrong, document.createTextNode(` · ${lint.message}`));
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = sug;
        row.append(left, tag);
        testerResults.appendChild(row);
      }
    });
  }, 180);
});

// Backup e restauração
document.getElementById('optExportBtn')?.addEventListener('click', async () => {
  const data = await chrome.storage.local.get(['harperSettings', 'ignoredWords', 'harperUserCache']);
  if (data.harperSettings?.ai) {
    data.harperSettings = {
      ...data.harperSettings,
      ai: { ...data.harperSettings.ai, apiKey: '' },
    };
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `harper-ptbr-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Backup baixado');
});

const optImportFile = document.getElementById('optImportFile');
document.getElementById('optImportBtn')?.addEventListener('click', () => optImportFile?.click());

optImportFile?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Estrutura inválida');
    }
    const payload = {};
    if (parsed.harperSettings && typeof parsed.harperSettings === 'object' && !Array.isArray(parsed.harperSettings)) {
      payload.harperSettings = mergeSettings(parsed.harperSettings);
    }
    if (Array.isArray(parsed.ignoredWords)) {
      payload.ignoredWords = sanitizeIgnoredWords(parsed.ignoredWords);
    }
    if (parsed.harperUserCache && typeof parsed.harperUserCache === 'object' && !Array.isArray(parsed.harperUserCache)) {
      payload.harperUserCache = sanitizeImportedCache(parsed.harperUserCache);
    }
    await chrome.storage.local.set(payload);
    if (payload.harperSettings) {
      settings = payload.harperSettings;
      aiFormDirty = false;
    }
    if (payload.ignoredWords) ignoredWords = payload.ignoredWords;
    if (payload.harperUserCache) userCache = payload.harperUserCache;
    renderAll();
    showToast('Backup restaurado');
  } catch (_) {
    showToast('Arquivo JSON inválido');
  }
  e.target.value = '';
});

document.getElementById('resetSettingsBtn')?.addEventListener('click', () => {
  if (!confirm('Restaurar todas as configurações e atalhos para o padrão?')) return;
  settings = mergeSettings();
  aiFormDirty = false;
  saveSettings('Padrões restaurados');
  renderAll();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.harperSettings?.newValue) {
    settings = mergeSettings(changes.harperSettings.newValue);
  }
  if (Array.isArray(changes.ignoredWords?.newValue)) {
    ignoredWords = changes.ignoredWords.newValue;
  }
  if (changes.harperUserCache) {
    userCache = changes.harperUserCache.newValue ||
      { wordFreq: {}, typoFreq: {}, pairFreq: {}, completionDismissals: {} };
  }
  renderAll();
});

chrome.storage.local.get(['harperSettings', 'ignoredWords', 'harperUserCache'], (res) => {
  settings = mergeSettings(res?.harperSettings);
  if (Array.isArray(res?.ignoredWords)) ignoredWords = res.ignoredWords;
  if (res?.harperUserCache) userCache = res.harperUserCache;
  renderAll();
});