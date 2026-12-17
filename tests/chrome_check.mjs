import assert from 'node:assert/strict';
const port = process.env.CHROME_PORT || '9223';

async function targets() {
  return fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
}

function cdp(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    ws.onopen = () => resolve({
      send(method, params = {}) {
        const requestId = ++id;
        ws.send(JSON.stringify({ id: requestId, method, params }));
        return new Promise((done, fail) => pending.set(requestId, { done, fail }));
      },
      close() { ws.close(); },
    });
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.fail(new Error(message.error.message));
      else item.done(message.result);
    };
    ws.onerror = () => reject(new Error('CDP websocket error'));
  });
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'Runtime exception');
  }
  return result.result?.value;
}

const all = await targets();
let options = all.find((t) => t.url.includes('/options.html'));
if (!options) throw new Error('Página de opções não encontrada');
await new Promise((resolve) => setTimeout(resolve, 2000));

const optionsCdp = await cdp(options.webSocketDebuggerUrl);
await optionsCdp.send('Page.enable');
await optionsCdp.send('Page.reload', { ignoreCache: true });
await new Promise((resolve) => setTimeout(resolve, 2000));
const runtimeInfo = await evaluate(optionsCdp, `({ chrome: typeof chrome, title: document.title, mode: document.getElementById('optAiMode')?.value })`);
const defaultResult = await evaluate(optionsCdp, `(async () => {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return { chromeAvailable: false };
  const s = await chrome.storage.local.get('harperSettings');
  const ai = { ...(s.harperSettings?.ai || {}), aiMode: 'default', enabled: true, autoAfterPause: false, defaultAutoAfterPause: false, workerUrl: 'http://127.0.0.1:8787' };
  await chrome.storage.local.set({ harperSettings: { ...(s.harperSettings || {}), ai } });
  const mode = document.getElementById('optAiMode');
  mode.value = 'default';
  mode.dispatchEvent(new Event('change'));
  const url = document.getElementById('optAiWorkerUrl');
  url.value = 'http://127.0.0.1:8787';
  url.dispatchEvent(new Event('input'));
  document.getElementById('testDefaultAiBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return {
    mode: mode.value,
    status: document.getElementById('defaultAiStatus').textContent,
    defaultDisplay: getComputedStyle(document.getElementById('defaultAiCard')).display,
    customDisplay: getComputedStyle(document.getElementById('customAiCard')).display,
  };
})()`);

const customResult = await evaluate(optionsCdp, `(async () => {
  const mode = document.getElementById('optAiMode');
  if (!mode) return { pageLoaded: false };
  mode.value = 'custom';
  mode.dispatchEvent(new Event('change'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  return {
    mode: mode.value,
    defaultDisplay: getComputedStyle(document.getElementById('defaultAiCard')).display,
    customDisplay: getComputedStyle(document.getElementById('customAiCard')).display,
  };
})()`);

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const posts = () => fetch('http://127.0.0.1:8787/posts').then(r => r.json());
const mode = async value => {
  await evaluate(optionsCdp, "optAiMode.value = '" + value + "'; optAiMode.dispatchEvent(new Event('change'))");
  await delay(100);
};
const configure = async patch => {
  await evaluate(optionsCdp, '(async () => { const {harperSettings} = await chrome.storage.local.get("harperSettings"); Object.assign(harperSettings.ai, ' + JSON.stringify(patch) + '); await chrome.storage.local.set({harperSettings}); })()');
  await delay(100);
};
assert.match(defaultResult.status, /Conectado/);
assert.equal(customResult.mode, 'custom');
assert.equal((await posts()).length, 1);
assert.equal((await posts())[0].payload.targetText, 'nois vai implementar isso hj mas nao deu tempo');
await configure({ provider: 'custom', model: 'mock', baseUrl: 'http://127.0.0.1:8787/custom', apiKey: '' });
await evaluate(optionsCdp, 'if (!optAiAutoPause.checked) optAiAutoPause.click()');
await delay(150);
await mode('default');
assert.equal(await evaluate(optionsCdp, 'optAiAutoPause.checked'), false);
await mode('custom');
assert.equal(await evaluate(optionsCdp, 'optAiAutoPause.checked'), true);

const browserInfo = await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json());
const browserCdp = await cdp(browserInfo.webSocketDebuggerUrl);
const created = await browserCdp.send('Target.createTarget', { url: 'http://127.0.0.1:8787/test.html' });
browserCdp.close();
await delay(1200);
const testTarget = (await targets()).find(t => t.id === created.targetId);
const page = await cdp(testTarget.webSocketDebuggerUrl);
const type = async value => {
  await evaluate(page, 'text.focus(); text.select()');
  await page.send('Input.insertText', { text: value });
};
const key = async (key, code, modifiers, autoRepeat = false) => {
  const params = { key, code, modifiers, windowsVirtualKeyCode: key === 'Tab' ? 9 : 73 };
  await page.send('Input.dispatchKeyEvent', { ...params, type: 'rawKeyDown', autoRepeat });
  await page.send('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
};
await type('eu preciso fazer isso agora');
await delay(300);
await mode('default');
await delay(1600);
assert.equal((await posts()).length, 1);
await evaluate(optionsCdp, `(async () => {
  const { harperSettings } = await chrome.storage.local.get('harperSettings');
  harperSettings.ai.autoAfterPause = false;
  const transfer = new DataTransfer();
  transfer.items.add(new File([JSON.stringify({ harperSettings })], 'mock.json'));
  const input = document.getElementById('optImportFile');
  input.files = transfer.files;
  input.dispatchEvent(new Event('change'));
})()`);
await delay(300);
assert.equal(await evaluate(optionsCdp, "chrome.storage.local.get('harperSettings').then(r => r.harperSettings.ai.autoAfterPause)"), false);
await type('eu preciso de ');
await delay(1700);
await key('Tab', 'Tab', 0);
const prediction = await evaluate(page, 'text.value');
assert.match(prediction, /ajuda/);
await delay(1600);
assert.equal((await posts()).length, 1);
await type('nois vai resolver isso hj');
await key('i', 'KeyI', 1);
await delay(400);
assert.equal((await posts()).length, 2);
await evaluate(page, "document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',altKey:true,bubbles:true}))");
await key('i', 'KeyI', 1, true);
await delay(1700);
const manual = (await posts())[1];
assert.equal((await posts()).length, 2);
assert.equal(manual.path, '/v1/review');
assert.deepEqual(Object.keys(manual.payload).sort(), ['contextAfter','contextBefore','targetText']);
await mode('custom');
await type('eu preciso de uma resposta');
await delay(1700);
assert.equal((await posts())[2]?.path, '/custom');
const before = await evaluate(page, 'text.value');
await mode('default');
await delay(1000);
assert.equal(await evaluate(page, 'text.value'), before);
await mode('custom');
await type('eu preciso de outra resposta');
await delay(2700);
assert.equal(await evaluate(page, 'text.value'), 'eu preciso de outra resposta');
const apply = await evaluate(page, `(() => {
  const root = [...document.querySelectorAll('div')].find(el => el.shadowRoot)?.shadowRoot;
  const btn = [...root.querySelectorAll('.panel.visible button')].find(b => b.textContent === 'Aplicar');
  const rect = btn.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
})()`);
for (const type of ['mousePressed', 'mouseReleased']) {
  await page.send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...apply });
}
assert.equal(await evaluate(page, 'text.value'), 'Texto corrigido.');
assert.equal((await posts()).length, 4);
console.log({ runtimeInfo, prediction, manual, paths: (await posts()).map(p => p.path) });
page.close();
optionsCdp.close();
