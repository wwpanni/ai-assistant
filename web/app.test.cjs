const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, 'app.js'), 'utf8');
function setup(overrides = {}) {
  const elements = new Map();
  function element() {
    return { close() { this.open=false; }, showModal() { this.open=true; }, value: '', children: [], classList: { toggle() {}, add() {} }, append(...items) { this.children.push(...items); }, replaceChildren() { this.children = []; }, setAttribute() {}, addEventListener() {}, querySelectorAll() { return []; }, clientWidth: 300 };
  }
  const readers = [];
  const context = vm.createContext({ location: { protocol: 'https:', origin: 'https://test' }, URL, localStorage: { getItem() { return null; }, setItem() {} }, document: { getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); }, createElement: element, querySelectorAll() { return []; } }, FileReader: class { constructor() { readers.push(this); } readAsDataURL() {} }, setTimeout, clearTimeout, AbortController, ...overrides });
  const prefix = source.slice(0, source.indexOf('  $("fetch-models").addEventListener'));
  vm.runInContext(prefix + '\nglobalThis.ui = { state, validImageUrl, addImages, selectDraft, renderMessages, updateControls, fetchModels, invalidateModelList, connected, applyModel, renderCurrentModel, switchModel, refreshCurrentModel, login, logout, changePassword, api, initializeLogin, connect }; })();', context);
  return { ...context.ui, elements, readers, get: context.document.getElementById };
}
test('password login stores only session, rotation replaces it, logout removes it', async () => {
  const writes = []; const requests = [];
  const ui = setup({ localStorage: { getItem() { return null; }, setItem(key,value) { writes.push(JSON.parse(value)); } }, fetch: async (url, options) => {
    requests.push({url,options});
    const data = url.endsWith('/auth/login') ? {token:'session-one'} : url.endsWith('/auth/password') ? {token:'session-two'} : url.endsWith('/sessions') ? [] : url.endsWith('/settings') ? {model:'test',models:['test']} : {ok:true};
    return {ok:true,text:async()=>JSON.stringify(data)};
  }});
  ui.get('server-url').value='https://test'; ui.get('server-password').value='password-secret'; await ui.login();
  assert.equal(ui.state.connected,true); assert.equal(ui.state.token,'session-one'); assert.equal(ui.get('server-password').value,'');
  assert.deepEqual(JSON.parse(requests[0].options.body),{password:'password-secret'}); assert.equal(requests[0].options.headers.Authorization,undefined);
  assert.ok(!JSON.stringify(writes).includes('password-secret'));
  ui.get('current-password').value='password-secret'; ui.get('new-password').value='new-password'; ui.get('confirm-password').value='new-password'; await ui.changePassword();
  assert.equal(ui.state.token,'session-two'); assert.equal(ui.get('current-password').value,''); assert.ok(!JSON.stringify(writes).includes('new-password'));
  await ui.logout(); assert.equal(ui.state.token,''); assert.equal(ui.state.connected,false); assert.equal(writes.at(-1).token,''); assert.equal(ui.get('app-shell').hidden,true); assert.equal(ui.get('login-page').hidden,false);
});
test('wrong current password leaves session usable and mismatched confirmation does not send', async () => {
  let calls=0; const ui=setup({fetch:async()=>{calls++;return {ok:false,status:401,text:async()=>JSON.stringify({error:'当前密码错误'})};}});
  ui.state.connected=true;ui.state.token='still-valid';ui.get('new-password').value='new-password';ui.get('confirm-password').value='different';await ui.changePassword();assert.equal(calls,0);
  ui.get('confirm-password').value='new-password';await ui.changePassword();assert.equal(calls,1);assert.equal(ui.state.token,'still-valid');assert.equal(ui.state.connected,true);assert.match(ui.get('password-feedback').textContent,/密码错误/);
});
test('validates only bounded PNG/JPEG/WebP base64 data URLs', () => {
  const { validImageUrl } = setup();
  for (const type of ['png', 'jpeg', 'webp']) assert.equal(validImageUrl(`data:image/${type};base64,YQ==`), true);
  for (const url of ['https://test/image.png', 'data:image/svg+xml;base64,YQ==', 'data:image/png;base64,', 'data:image/png;base64,abc', 'data:image/png;base64,Y Q==', `data:image/png;base64,${'A'.repeat(5592408)}`]) assert.equal(validImageUrl(url), false);
});
test('rejects unsupported, oversized, and fifth images; disables send during read', () => {
  const ui = setup(); ui.state.connected = true;
  ui.addImages([{ name: 'bad', type: 'image/gif', size: 1 }, { name: 'large', type: 'image/png', size: 4194305 }]);
  assert.equal(ui.state.draft.images.length, 0);
  ui.addImages(Array.from({ length: 5 }, () => ({ name: 'ok', type: 'image/png', size: 1 })));
  assert.equal(ui.state.draft.images.length, 4);
  assert.equal(ui.elements.get('send-message').disabled, true);
  for (const reader of ui.readers) { reader.result = 'data:image/png;base64,YQ=='; reader.onload(); }
  assert.equal(ui.elements.get('send-message').disabled, false);
});
test('pending reads stay in their original draft after session switch', () => {
  const ui = setup();
  ui.addImages([{ name: 'original', type: 'image/png', size: 1 }]);
  const original = ui.state.draft;
  ui.selectDraft('other');
  ui.readers[0].result = 'data:image/png;base64,YQ=='; ui.readers[0].onload();
  assert.equal(ui.state.draft.images.length, 0);
  assert.equal(original.images[0].reading, false);
  ui.selectDraft(null); assert.equal(ui.state.draft, original);
});
test('renders legacy text and safe multimodal history without HTML injection', () => {
  const ui = setup();
  ui.renderMessages([{ role: 'user', content: '<script>bad</script>' }, { role: 'user', content: [{ type: 'text', text: '<img onerror=bad>' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }, { type: 'image_url', image_url: { url: 'javascript:bad' } }] }]);
  const messages = ui.elements.get('messages').children;
  assert.equal(messages[0].children[1].textContent, '<script>bad</script>');
  const parts = messages[1].children[1].children;
  assert.equal(parts[0].textContent, '<img onerror=bad>');
  assert.equal(parts[1].src, 'data:image/png;base64,YQ==');
  assert.equal(parts[2].src, undefined);
});
test('settings select retains manual input and chat switch preserves dirty settings and rolls back errors', async () => {
  const ui = modelSetup();
  ui.applyModel({baseUrl:'https://saved/v1',model:'one',models:['one','two'],hasApiKey:true});
  assert.deepEqual(ui.get('model-select').children.map(x=>x.value),['','one','two']);
  ui.get('model-name').value='unsaved-manual'; ui.get('model-base-url').value='https://draft/v1'; ui.get('model-api-key').value='draft-secret'; ui.state.settingsDirty=true;
  ui.get('chat-model').value='two';const pending=ui.switchModel();
  assert.equal(ui.get('chat-model').disabled,true);assert.equal(ui.get('send-message').disabled,true);
  assert.deepEqual(JSON.parse(ui.requests[0].options.body),{model:'two'});
  ui.reply(0,{baseUrl:'https://saved/v1',model:'two',models:['one','two'],hasApiKey:true});await pending;
  assert.equal(ui.get('chat-model').value,'two');assert.equal(ui.get('model-name').value,'unsaved-manual');assert.equal(ui.get('model-api-key').value,'draft-secret');
  ui.get('chat-model').value='one';const rejected=ui.switchModel();ui.reply(1,{error:'任务正在执行'},false);await rejected;
  assert.equal(ui.get('chat-model').value,'two');assert.match(ui.get('notice').textContent,/任务/);
  ui.state.run={status:'running'};ui.updateControls();assert.equal(ui.get('chat-model').disabled,true);ui.get('chat-model').value='one';await ui.switchModel();assert.equal(ui.requests.length,2);
  ui.invalidateModelList();assert.equal(ui.state.draftModels.length,0);assert.equal(ui.get('model-select').children.length,1);
});
function modelSetup() {
  const requests = [];
  const ui = setup({ fetch(url, options) { if (url.endsWith('/api/settings')) return Promise.resolve({ ok:true, text:async()=>JSON.stringify({model:'saved',models:['saved']}) }); return new Promise((resolve) => requests.push({ url, options, resolve })); } });
  ui.state.token = 'access-token';
  ui.connected(true);
  ui.get('model-base-url').value = 'https://provider/v1';
  ui.get('model-api-key').value = 'unsaved-key';
  ui.get('model-name').value = 'manual-model';
  const reply = (index, data, ok = true) => requests[index].resolve({ ok, status: ok ? 200 : 400, text: async () => JSON.stringify(data) });
  return { ...ui, requests, reply };
}
test('fetches unsaved model credentials with auth and preserves manual model entry', async () => {
  const ui = modelSetup();
  const pending = ui.fetchModels();
  assert.equal(ui.get('fetch-models').disabled, true);
  await ui.fetchModels(); assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].url, 'https://test/api/models');
  assert.equal(ui.requests[0].options.headers.Authorization, 'Bearer access-token');
  assert.deepEqual(JSON.parse(ui.requests[0].options.body), { baseUrl: 'https://provider/v1', apiKey: 'unsaved-key' });
  ui.get('model-name').value = 'chosen-while-loading';
  ui.reply(0, { models: ['one', 'two', 'one'] }); await pending;
  assert.deepEqual(ui.get('model-suggestions').children.map((option) => option.value), ['one', 'two']);
  assert.equal(ui.get('model-name').value, 'chosen-while-loading');
  assert.equal(ui.get('fetch-models').disabled, false);
  ui.get('model-api-key').value = '';
  const saved = ui.fetchModels();
  assert.equal(JSON.parse(ui.requests[1].options.body).apiKey, '');
  ui.reply(1, { models: [] }); await saved;
  assert.match(ui.get('model-list-feedback').textContent, /手动/);
});
test('ignores stale results after URL or key edits and reconnect without clearing newer loading', async () => {
  for (const field of ['model-base-url', 'model-api-key', 'reconnect']) {
    const ui = modelSetup();
    const old = ui.fetchModels();
    if (field === 'reconnect') { ui.state.connectionGeneration++; ui.connected(false); ui.connected(true); }
    else { ui.get(field).value += '-changed'; ui.invalidateModelList(); }
    const latest = ui.fetchModels();
    ui.reply(0, { models: ['stale'] }); await old;
    assert.equal(ui.get('model-suggestions').children.length, 0);
    assert.equal(ui.get('fetch-models').disabled, true);
    ui.reply(1, { models: ['fresh'] }); await latest;
    assert.equal(ui.get('model-suggestions').children[0].value, 'fresh');
    assert.equal(ui.get('model-name').value, 'manual-model');
  }
});
test('handles provider errors and invalid lists while retaining manual entry and connected gating', async () => {
  const ui = modelSetup();
  for (const data of [{ error: '密钥无效' }, { models: [123] }]) {
    const index = ui.requests.length;
    const pending = ui.fetchModels(); ui.reply(index, data, !data.error); await pending;
    assert.match(ui.get('model-list-feedback').textContent, /获取模型列表失败.*手动/);
    assert.equal(ui.get('model-name').value, 'manual-model');
    assert.equal(ui.get('fetch-models').disabled, false);
  }
  ui.connected(false); await ui.fetchModels();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.get('fetch-models').disabled, true);
});

test('HTTP web uses current origin and hides address even with a saved external server', async () => {
  const ui=setup({localStorage:{getItem(key){return key.endsWith('v2')?JSON.stringify({baseUrl:'https://other',token:'old'}):null;},setItem(){}}});
  await ui.initializeLogin();
  assert.equal(ui.state.baseUrl,'https://test'); assert.equal(ui.state.token,'');
  assert.equal(ui.get('server-address-field').hidden,true); assert.equal(ui.get('server-url').disabled,true);
  assert.equal(ui.get('app-shell').hidden,true); assert.equal(ui.get('login-page').hidden,false);
});
test('file and native Capacitor clients retain server input but normal localhost does not',async()=>{
  for(const override of [{location:{protocol:'file:',origin:'null'}},{location:{protocol:'https:',origin:'https://localhost'},Capacitor:{isNativePlatform:()=>true}}]){
    const ui=setup(override); await ui.initializeLogin(); assert.equal(ui.get('server-address-field').hidden,false);assert.equal(ui.get('server-url').required,true); assert.equal(ui.state.baseUrl,'');
  }
  const web=setup({location:{protocol:'http:',origin:'http://localhost:5080'}});await web.initializeLogin();assert.equal(web.get('server-address-field').hidden,true);assert.equal(web.state.baseUrl,'http://localhost:5080');
});
test('restored session stays gated until me verifies; expiry returns to login',async()=>{
  let verify;const requests=[];
  const ui=setup({localStorage:{getItem(key){return key.endsWith('v2')?JSON.stringify({baseUrl:'https://test',token:'saved'}):null;},setItem(){}},fetch:async(url)=>{
    requests.push(url);if(url.endsWith('/auth/me'))return new Promise(resolve=>verify=resolve);
    return {ok:true,text:async()=>JSON.stringify(url.endsWith('/sessions')?[]:{model:'test'})};
  }});
  const pending=ui.initializeLogin();assert.equal(ui.get('app-shell').hidden,true);assert.equal(requests.length,1);assert.match(requests[0],/auth\/me$/);
  verify({ok:true,text:async()=>JSON.stringify({authenticated:true})});await pending;assert.equal(ui.get('app-shell').hidden,false);assert.equal(ui.get('login-page').hidden,true);
  const bad=setup({fetch:async()=>({ok:false,status:401,text:async()=>JSON.stringify({error:'expired'})})});bad.state.token='expired';await bad.connect();assert.equal(bad.state.token,'');assert.equal(bad.get('app-shell').hidden,true);assert.equal(bad.get('login-page').hidden,false);
});
