import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../ext/' + name, import.meta.url), 'utf8');

async function openPopup(url, aiMode = 'default') {
  const elements = {};
  for (const [, id] of read('popup.html').matchAll(/id="([^"]+)"/g)) {
    elements[id] = {
      classList: { toggle() {} },
      addEventListener(type, handler) { this[type] = handler; },
      setAttribute(name, value) { this[name] = value; },
      appendChild(node) { this.textContent += node.textContent; },
    };
  }
  const document = { body: {}, getElementById: id => elements[id], createElement: () => ({}) };
  const sandbox = { document, URL };
  runInNewContext(read('defaults.js'), sandbox);
  const storage = {
    harperSettings: structuredClone(sandbox.HARPER_DEFAULTS.mergeSettings({
      mode: 'only', nextWordPrediction: false,
      ai: {
        aiMode, enabled: false, customAutoAfterPause: true, provider: 'custom',
        baseUrl: 'https://example.invalid', apiKey: 'fixture', model: 'fixture',
      },
    })),
  };
  sandbox.chrome = {
    tabs: { query: async () => [{ url }] },
    storage: {
      local: {
        get: (_, done) => done(storage),
        set: values => Object.assign(storage, structuredClone(values)),
      },
      onChanged: { addListener() {} },
    },
  };
  await runInNewContext(read('popup.js'), sandbox);
  return { elements, storage };
}

for (const mode of ['default', 'custom']) {
  test('Popup preserva provedor, pausa e previsão ao alternar IA em ' + mode, async () => {
    const { elements, storage } = await openPopup('https://example.org', mode);
    const before = storage.harperSettings;
    for (const enabled of [true, false]) {
      elements.aiReviewMode.value = enabled ? 'auto' : 'off';
      elements.aiReviewMode.change();
      assert.deepEqual(storage.harperSettings, { ...before, ai: { ...before.ai, enabled } });
    }
    elements.aiReviewMode.value = 'manual';
    elements.aiReviewMode.change();
    assert.equal(storage.harperSettings.ai.enabled, true);
    assert.equal(storage.harperSettings.ai.autoAfterPause, false);
    assert.equal(storage.harperSettings.ai.apiKey, 'fixture');
    elements.aiReviewMode.value = 'auto';
    elements.aiReviewMode.change();
    elements.aiReviewMode.value = 'off';
    elements.aiReviewMode.change();
    elements.toggleSiteBtn.click();
    assert.equal(elements.statusBadge.textContent, 'Ativo aqui');
    elements.toggleSiteBtn.click();
    assert.equal(elements.statusBadge.textContent, 'Pausado aqui');
    elements.modeAll.click();
    assert.equal(elements.predictionToggle.checked, false);
    assert.equal(elements.correctionCount.textContent, '2/2');
    assert.equal(elements.typingCount.textContent, '2/3');
    elements.predictionToggle.checked = true;
    elements.predictionToggle.change();
    assert.equal(storage.harperSettings.nextWordPrediction, true);
    assert.equal(elements.typingCount.textContent, '3/3');
    assert.deepEqual(storage.harperSettings.ai, before.ai);
  });
}

test('Popup oculta a ação por site em páginas restritas', async () => {
  for (const url of ['chrome://settings', 'https://chromewebstore.google.com/', undefined]) {
    const { elements } = await openPopup(url);
    assert.equal(elements.statusBadge.textContent, 'Página restrita');
    assert.ok(elements.toggleSiteBtn.hidden && elements.toggleSiteBtn.disabled);
  }
});
