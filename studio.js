import {renderMarkdown} from './markdown.js';

const ID = 'tribo-os--1674dbeb56804857a502a896ef9aea18';
const inTribo = /^\/(?:live\/)?apps?\//.test(location.pathname);
const tribo = inTribo ? await import('/paje-ui/js/core/TriboOrigin.js') : null;
const apiRoot = tribo ? tribo.apiUrl('/api/apps/' + ID) : location.origin + '/api';
const $ = id => document.getElementById(id);
const state = {servers: [], folder: '', editorFolder: null, editorFile: null, history: [], position: -1, current: null, server: null};
let reading = false;
const typeLabels = {'0': 'Texto', '1': 'Pasta', '7': 'Busca', '9': 'Arquivo', I: 'Imagem', g: 'Imagem', ';': 'Vídeo', h: 'Web'};
const localHash = '#publicacao=';
let monaco;
let previewTimer;
const videoPattern = /\.(?:mp4|webm|ogv)(?:$|[?#])/i;

function notice(message) {
  $('status').textContent = message;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function endpoint(path, query) {
  return apiRoot + path + (query ? '?' + new URLSearchParams(query) : '');
}

async function request(path, {method = 'GET', body, query} = {}) {
  const options = {method, credentials: 'include', cache: 'no-store'};
  if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers = {'Content-Type': 'application/json'};
  }
  const response = await fetch(endpoint(path, query), options);
  const value = await response.json().catch(() => null);
  if (!response.ok) throw Error(typeof value?.detail === 'string' ? value.detail : 'Não foi possível concluir a operação.');
  return value;
}

async function run(control, busy, job) {
  if (control?.disabled) return false;
  if (control) control.disabled = true;
  notice(busy);
  try {
    await job();
    return true;
  } catch (error) {
    notice(error.message);
    return false;
  } finally {
    if (control) control.disabled = false;
  }
}

function parseAddress(value) {
  const input = value.trim();
  const url = new URL(input.includes('://') ? input : 'gopher://' + input);
  if (url.protocol !== 'gopher:' || !url.hostname || url.username || url.password) {
    throw Error('Informe um endereço gopher:// válido.');
  }
  const path = url.pathname || '/';
  const query = url.search ? '\t' + decodeURIComponent(url.search.slice(1)) : '';
  return {host: url.hostname, port: Number(url.port || 70),
    item_type: path[1] || '1', selector: decodeURIComponent(path.slice(2)) + query};
}

function addressFor(host, port, kind = '1', selector = '') {
  const bracketed = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host;
  const encoded = encodeURIComponent(selector).replaceAll('%2F', '/');
  return `gopher://${bracketed}:${port}/${kind}${encoded}`;
}

function getMedia(value, publicationFolder = null) {
  if (/^gopher:\/\//i.test(value)) {
    try {
      const {host, port, item_type, selector} = parseAddress(value);
      return {url: endpoint('/media', {host, port, selector}), credentials: true,
        video: item_type === ';' || videoPattern.test(selector)};
    } catch {
      return null;
    }
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.username || url.password ? null : {url: url.href};
    } catch {
      return null;
    }
  }
  if (publicationFolder !== null) {
    try {
      const reference = publicationReference('/' + publicationFolder + '_pagina.md', value);
      return reference ? {url: endpoint('/publication/media', {filename: reference.slice(1)}),
        credentials: true, video: videoPattern.test(reference)} : null;
    } catch {
      return null;
    }
  }
  if (publicationFolder === null && state.current && !value.includes(':') && !value.startsWith('//')) {
    try {
      const {host, port, selector} = parseAddress(state.current);
      const base = new URL('https://gopher.invalid');
      base.pathname = encodePublicationPath(selector.startsWith('/') ? selector : '/' + selector);
      const path = decodeURIComponent(new URL(value, base).pathname);
      return {url: endpoint('/media', {host, port, selector: path}), credentials: true, video: videoPattern.test(path)};
    } catch {
      return null;
    }
  }
  return null;
}

function renderItems(items) {
  const list = element('ul');
  list.className = 'gopher-menu';
  for (const item of items) {
    const row = element('li');
    const link = element('a');
    const name = element('span');
    const type = element('span', typeLabels[item.type]);
    const title = element('strong', item.label);
    type.className = 'type';
    name.className = 'menu-name';
    name.append(title);
    if (item.host) name.append(element('small', item.host));
    const arrow = element('span', item.type === 'h' ? '↗' : '›');
    arrow.className = 'arrow';
    arrow.setAttribute('aria-hidden', 'true');
    link.href = item.url || publicationLink(item.selector);
    if (item.type === 'h') {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.append(type, name, arrow);
    row.append(link);
    list.append(row);
  }
  return list;
}

const startPage = {title: 'Explorar servidores', response: {kind: 'menu', items: [
  {type: '1', host: 'Neste computador', label: 'Minha publicação', selector: '/'},
  {type: '1', host: 'gopher.floodgap.com', label: 'Diretório de servidores do Floodgap', url: 'gopher://gopher.floodgap.com/1/world'},
  {type: '1', host: 'gopher.floodgap.com', label: 'Veronica-2', url: 'gopher://gopher.floodgap.com/1/v2'}
]}};

function updateNavigation() {
  $('back').disabled = reading || state.position <= 0;
  $('forward').disabled = reading || state.position >= state.history.length - 1;
  $('open-address').disabled = reading;
  $('home').disabled = reading || state.history[state.position] === startPage;
  $('favorite').disabled = Boolean(state.history[state.position]?.local);
}

function readerMessage(message = '') {
  $('reader-message').textContent = message;
  $('reader-message').hidden = !message;
}

function showPage(page, push = true) {
  if (push) {
    state.history.splice(state.position + 1);
    state.history.push(page);
    if (state.history.length > 18) state.history.shift();
    state.position = state.history.length - 1;
  }
  state.current = page.url || null;
  $('address').value = state.current || '';
  $('article-title').textContent = page.title;
  $('location').textContent = page.host || '';
  const response = page.response;
  const isMenu = response.kind === 'menu';
  const notes = isMenu && response.notes;
  $('menu-list').replaceChildren();
  $('menu-notes').open = false;
  $('menu-notes').hidden = !notes;
  $('menu-note-text').textContent = notes || '';
  $('article-preview').hidden = isMenu;
  $('article-preview').replaceChildren();
  $('source-text').textContent = response.content || '';
  $('markdown-source').open = false;
  $('markdown-source').hidden = isMenu || !response.content;
  if (isMenu) {
    $('menu-list').append(response.items.length
      ? renderItems(response.items)
      : element('p', notes || 'Nenhum item encontrado.'));
    if (!response.items.length) $('menu-notes').hidden = true;
  } else {
    if (page.local) renderPublication(page);
    else $('article-preview').innerHTML = renderMarkdown(response.content || '', getMedia);
  }
  readerMessage();
  refreshServers();
  updateNavigation();
}

function publicationLink(selector) {
  return localHash + encodeURIComponent(selector);
}

function encodePublicationPath(path) {
  return path.split('/').map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29');
}

function publicationReference(selector, value) {
  if (!value || value.startsWith('//') || value.startsWith('#') || value.includes(':')) return null;
  try {
    const base = new URL('https://publication.invalid');
    base.pathname = encodePublicationPath(selector);
    const target = new URL(value, base);
    return target.origin === base.origin ? decodeURIComponent(target.pathname) : null;
  } catch {
    return null;
  }
}

function renderPublication(page) {
  const response = page.response;
  const mediaForPage = value => {
    const filename = publicationReference(page.selector, value);
    return filename ? {url: endpoint('/publication/media', {filename: filename.slice(1)}), credentials: true,
      video: videoPattern.test(filename)} : getMedia(value, '');
  };
  const linkForPage = value => {
    const selector = publicationReference(page.selector, value);
    return selector ? publicationLink(selector) : null;
  };
  const markdown = response.kind === 'media'
    ? `![Mídia](/${encodePublicationPath(response.filename)})`
    : response.content;
  $('article-preview').innerHTML = renderMarkdown(markdown || '', mediaForPage, linkForPage);
}

function cacheLabel(source) {
  return {'rede':'Rede', 'cache':'Cache local', 'cache-offline':'Cache local · servidor indisponível',
    'prévia':'Prévia'}[source] || source;
}

async function refreshCache() {
  const {entries, bytes} = await request('/cache');
  const used = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 1}).format(bytes / 1048576);
  $('cache-size').textContent = `Cache · ${entries} ${entries === 1 ? 'item' : 'itens'} · ${used} MiB`;
}

function refreshServers(servers = state.servers) {
  state.servers = servers;
  const filter = $('filter').value.trim().toLocaleLowerCase();
  const visible = servers.filter(server => `${server.title} ${server.host}`.toLocaleLowerCase().includes(filter));
  $('server-count').textContent = filter ? `${visible.length}/${servers.length}` : servers.length || '';
  $('servers').replaceChildren();
  let current;
  if (state.current) current = parseAddress(state.current);
  for (const server of visible) {
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    if (current?.host === server.host && current.port === server.port) button.setAttribute('aria-current', 'true');
    button.append(element('strong', server.title), element('small',
      server.source === 'Favorito' ? `★ ${server.host}:${server.port}` : `${server.host}:${server.port}`));
    button.onclick = () => navigate(addressFor(server.host, server.port, '1', server.selector), server.title);
    item.append(button);
    $('servers').append(item);
  }
  if (!visible.length) $('servers').append(element('li', filter ? 'Nenhum servidor encontrado.' : 'Carregando servidores…'));
}

function searchTerm(title) {
  const dialog = $('search-dialog');
  if (dialog.open) return Promise.resolve('');
  $('server-search-title').textContent = title;
  $('server-search-query').value = '';
  dialog.returnValue = '';
  dialog.showModal();
  $('server-search-query').focus();
  return new Promise(resolve => dialog.addEventListener('close', () => {
    resolve(dialog.returnValue === 'search' ? $('server-search-query').value.trim() : '');
  }, {once: true}));
}

async function openPage(waiting, load) {
  if (reading) return;
  reading = true;
  readerMessage(waiting);
  updateNavigation();
  try {
    const page = await load();
    showPage(page);
    if (matchMedia('(max-width: 730px)').matches) $('article-title').scrollIntoView({block: 'start'});
    notice(cacheLabel(page.response.source) || '');
    void request('/directory').then(refreshServers).catch(() => {});
    void refreshCache().catch(() => {});
  } catch (error) {
    readerMessage(error.message);
  } finally {
    reading = false;
    updateNavigation();
  }
}

async function navigate(value, title) {
  let address;
  try { address = parseAddress(value); }
  catch (error) { readerMessage(error.message); return; }
  if (state.server?.running && address.port === state.server.port && [
    '127.0.0.1', '::1', 'localhost', ...state.server.lan_hosts,
    ...state.server.public_checks.filter(check => check.state === 'open').map(check => check.address)
  ].includes(address.host.toLowerCase().replace(/^\[|\]$/g, ''))) {
    return openPublication(address.selector || '/', value);
  }
  if (address.item_type === '7' && !address.selector.includes('	')) {
    const term = await searchTerm(title || 'Buscar em ' + address.host);
    if (!term) return;
    address.selector += '	' + term;
  }
  const url = addressFor(address.host, address.port, address.item_type, address.selector);
  return openPage('Abrindo ' + address.host + '…', async () => ({
    url, host: address.host, title: title || address.host,
    response: await request('/browse', {method: 'POST', body: address}),
  }));
}

function openPublication(selector = '/', listedAddress = null) {
  showMode(false);
  return openPage('Abrindo minha publicação…', async () => {
    const response = await request('/publication/browse', {query: {selector}});
    const kind = response.kind === 'menu' ? '1' : response.kind === 'text' ? '0' : '9';
    const localHost = state.server?.local_uri ? parseAddress(state.server.local_uri).host : '127.0.0.1';
    return {
      local: true, selector, host: 'Neste computador',
      title: selector === '/' ? 'Minha publicação' : selector.replace(/\/$/, '').split('/').at(-1),
      url: listedAddress || (state.server?.running
        ? addressFor(localHost, state.server.port, kind, selector)
        : null),
      response,
    };
  });
}

$('address-form').addEventListener('submit', event => { event.preventDefault(); navigate($('address').value); });
$('home').onclick = () => showPage(startPage);
$('back').onclick = () => showPage(state.history[--state.position], false);
$('forward').onclick = () => showPage(state.history[++state.position], false);
$('cancel-search').onclick = () => $('search-dialog').close();
$('article-preview').addEventListener('error', event => {
  if (event.target.matches('img, video')) readerMessage('Formato indisponível para prévia ou mídia inacessível.');
}, true);
for (const pane of ['menu-list', 'article-preview']) {
  $(pane).addEventListener('click', event => {
    const link = event.target.closest('a[href^="gopher:"], a[href^="#publicacao="]');
    if (!link) return;
    event.preventDefault();
    const target = link.getAttribute('href');
    if (target.startsWith(localHash)) {
      openPublication(decodeURIComponent(target.slice(localHash.length)));
      return;
    }
    navigate(target, link.querySelector('strong')?.textContent || link.textContent);
  });
}
$('filter').oninput = () => refreshServers();
$('favorite').onclick = () => run($('favorite'), 'Salvando servidor…', async () => {
  const typed = $('address').value.trim();
  if (!typed && !state.current) throw Error('Informe o endereço do servidor.');
  const {host, port, item_type, selector} = parseAddress(typed || state.current);
  const body = {host, port, title: state.servers.find(server => server.host === host && server.port === port)?.title};
  if (item_type === '1') body.selector = selector;
  refreshServers(await request('/directory/favorite', {method: 'POST', body}));
  notice('Servidor salvo.');
});
function syncDirectory() {
  return run($('sync-directory'), 'Atualizando a lista do Floodgap…', async () => {
    const result = await request('/directory/sync', {method: 'POST'});
    refreshServers(result.servers);
    await refreshCache();
    notice(result.count ? `${result.count} servidores na lista do Floodgap · ${cacheLabel(result.source)}`
      : 'A lista do Floodgap veio vazia. Os servidores salvos continuam disponíveis.');
  });
}
$('sync-directory').onclick = syncDirectory;
$('clear-cache').onclick = () => {
  if (!confirm('Limpar o cache local de leitura?')) return;
  run($('clear-cache'), 'Limpando cache…', async () => {
    await request('/cache', {method: 'DELETE'});
    await refreshCache();
    notice('Cache limpo.');
  });
};
$('search-form').onsubmit = event => {
  event.preventDefault();
  const query = $('query').value.trim();
  if (!query) return;
  openPage('Consultando Veronica-2…', async () => ({
    title: 'Resultados para ' + query, host: 'Veronica-2',
    response: await request('/search', {method: 'POST', body: {query}}),
  }));
};

function editorValue() { return monaco ? monaco.getValue() : $('editor-text').value; }
function setEditor(value) {
  if (monaco) monaco.setValue(value);
  else $('editor-text').value = value;
  updatePreview();
}
function updatePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const folder = state.editorFolder ? state.editorFolder + '/' : '';
    $('editor-preview').innerHTML = renderMarkdown(editorValue(), value => getMedia(value, folder));
  }, 180);
}
$('editor-text').oninput = updatePreview;
$('filename').oninput = updatePreview;

function loadMonaco() {
  if (monaco || $('monaco-loader')) return;
  const script = element('script');
  script.id = 'monaco-loader';
  script.src = '/vendor/vs/loader.js';
  script.onload = () => {
    if (!window.require) return;
    window.require.config({paths: {vs: '/vendor/vs'}});
    window.require(['vs/editor/editor.main'], () => {
      monaco = window.monaco.editor.create($('monaco'), {
        value: $('editor-text').value, language: 'markdown', theme: 'vs-dark',
        automaticLayout: true, minimap: {enabled: false}, wordWrap: 'on',
        ariaLabel: 'Editor Markdown'
      });
      monaco.onDidChangeModelContent(updatePreview);
      $('editor-text').hidden = true;
    });
  };
  document.head.append(script);
}

async function loadFolder(folder = state.folder) {
  const tree = await request('/publication/tree', {query: {folder}});
  state.folder = tree.folder;
  $('new-folder').textContent = tree.folder ? 'Nova subpasta' : 'Nova categoria';
  $('new-file').disabled = !tree.folder;
  $('make-media').hidden = tree.media_exists;
  $('publication-path').replaceChildren();
  for (const crumb of [{name: 'Categorias', path: ''}, ...tree.breadcrumbs]) {
    const button = element('button', crumb.name);
    button.type = 'button';
    if (crumb.path === tree.folder) button.setAttribute('aria-current', 'location');
    button.onclick = () => run(button, 'Abrindo pasta…', () => loadFolder(crumb.path));
    $('publication-path').append(button);
  }
  $('files').replaceChildren();
  for (const item of tree.items) {
    const row = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(element('strong', item.label), element('small', typeLabels[item.type] || 'Arquivo'));
    button.onclick = () => run(button, 'Abrindo publicação…', async () => {
      if (item.type === '1') {
        await loadFolder(item.selector.slice(1));
      } else if (item.type === '0') {
        const page = await request('/publication/article', {query: {filename: item.selector.slice(1)}});
        selectPage(tree.folder, item.label, page.content);
        notice('Página aberta.');
      } else {
        openPublication(item.selector);
      }
    });
    row.append(button);
    $('files').append(row);
  }
  if (!tree.items.length) {
    $('files').append(element('li', tree.folder ? 'Nenhuma página ou subpasta.' : 'Crie uma categoria para começar.'));
  }
  $('media-assets').replaceChildren();
  for (const item of tree.media) {
    const row = element('li');
    const button = element('button', item.label);
    button.type = 'button';
    button.onclick = () => openPublication(item.selector);
    row.append(button);
    $('media-assets').append(row);
  }
  if (!tree.media.length) $('media-assets').append(element('li', 'Nenhuma mídia nesta pasta.'));
}

function selectPage(folder, name, content) {
  state.editorFolder = folder;
  $('filename').value = name;
  state.editorFile = name ? [folder, name].filter(Boolean).join('/') : null;
  $('view-page').disabled = !state.editorFile;
  $('page-location').textContent = folder ? 'Pasta: ' + folder : 'Pasta: início da publicação';
  $('add-media').disabled = false;
  $('save-page').disabled = false;
  setEditor(content);
}

function showServer(server) {
  state.server = server;
  $('server-state').textContent = server.running ? 'Em execução · inicia com o sistema' :
    server.error || (server.enabled ? 'Inicialização pendente' : 'Parado');
  $('server-addresses').hidden = !server.running;
  $('local-address').textContent = server.local_uri || '';
  $('lan-address-row').hidden = !server.lan_uris?.length;
  $('lan-address').replaceChildren(...(server.lan_uris || []).map(uri => element('code', uri)));
  $('external').hidden = !server.running || !server.lan;
  $('external-addresses').replaceChildren();
  const states = {open: 'Porta TCP acessível', closed: 'Porta fechada', filtered: 'Porta filtrada',
    'no-address': 'Sem endereço público disponível', unavailable: 'Verificação indisponível'};
  const checks = new Map((server.public_checks || []).map(result => [result.version, result]));
  for (const version of [4, 6]) {
    const result = checks.get(version);
    const row = element('div');
    const address = result?.uri || (version === 6 ? server.ipv6_candidate : null);
    const description = element('dd', states[result?.state] ||
      (version === 6 && !address ? 'Sem IPv6 global detectado' : 'Porta externa ainda não verificada'));
    if (address) description.append(element('br'), element('code', address));
    row.append(element('dt', 'Internet · IPv' + version), description);
    $('external-addresses').append(row);
  }
  $('server-toggle').textContent = server.running ? 'Parar servidor' :
    server.enabled && !server.error ? 'Cancelar início' : 'Iniciar servidor';
  $('disable-service').hidden = !server.enabled || server.running || !server.error;
  $('port').value = server.port;
  $('lan').checked = server.lan;
  $('host').value = server.host;
  $('host-field').hidden = !server.lan;
  for (const field of ['port', 'host', 'lan']) $(field).disabled = server.running;
  $('check-external').disabled = !server.running || !server.lan;
}

$('open-publication').onclick = () => openPublication();
$('view-page').onclick = () => openPublication('/' + state.editorFile);
$('disable-service').onclick = () => run($('disable-service'), 'Desativando o serviço…', async () => {
  showServer(await request('/server', {method: 'DELETE'}));
  notice('Inicialização automática desativada.');
});
$('lan').onchange = () => { $('host-field').hidden = !$('lan').checked; };
$('server-form').onsubmit = event => {
  event.preventDefault();
  run($('server-toggle'), 'Aplicando configuração…', async () => {
    const running = state.server?.running;
    const options = {port: Number($('port').value), lan: $('lan').checked, host: $('host').value};
    if (running || state.server?.enabled && !state.server?.error) {
      showServer(await request('/server', {method: 'DELETE'}));
      notice('Servidor parado. A inicialização automática foi desativada.');
      return;
    }
    showServer(await request('/server', {method: 'POST', body: options}));
    if (tribo) {
      const result = await fetch(tribo.apiUrl('/api/paje/app-services/gopher-studio/start'), {
        method: 'POST', credentials: 'include',
      });
      if (!result.ok) {
        const problem = await result.json().catch(() => ({}));
        await request('/server', {method: 'DELETE'}).then(showServer);
        throw Error(problem.detail || 'O Tribo OS não conseguiu iniciar o serviço.');
      }
    }
    for (let attempt = 0; attempt < 12; attempt++) {
      const current = await request('/server');
      showServer(current);
      if (current.running) {
        notice('Servidor iniciado. Ele continua rodando quando o Gopher Studio fecha.');
        return;
      }
      if (current.error) throw Error(current.error);
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    throw Error('O serviço ainda não confirmou a inicialização.');
  });
};
$('check-external').onclick = () => run($('check-external'), 'Verificando a porta deste servidor em IPv4 e IPv6…', async () => {
  showServer(await request('/server/check', {method: 'POST'}));
  notice('Resultado do acesso externo atualizado.');
});
$('new-folder').onclick = () => {
  const dialog = $('folder-dialog');
  $('folder-title').textContent = state.folder ? 'Nova subpasta' : 'Nova categoria';
  $('folder-name').value = '';
  dialog.returnValue = '';
  dialog.showModal();
  $('folder-name').focus();
};
$('cancel-folder').onclick = () => $('folder-dialog').close();
$('folder-dialog').onclose = () => {
  if ($('folder-dialog').returnValue !== 'create') return;
  run($('new-folder'), 'Criando pasta…', async () => {
    const {folder} = await request('/publication/folder', {method: 'POST',
      body: {parent: state.folder, name: $('folder-name').value}});
    await loadFolder(folder);
    notice('Pasta criada.');
  });
};
$('make-media').onclick = () => run($('make-media'), 'Criando pasta de mídia…', async () => {
  await request('/publication/media-folder', {method: 'POST', body: {folder: state.folder}});
  await loadFolder();
  notice('Pasta midia criada.');
});
$('new-file').onclick = () => {
  if (!state.folder) return;
  selectPage(state.folder, '', '# Minha página\n\n');
  $('filename').focus();
  notice('Nova página.');
};
$('page-form').onsubmit = event => {
  event.preventDefault();
  run($('save-page'), 'Salvando página…', async () => {
    if (state.editorFolder === null) throw Error('Escolha uma categoria ou abra uma página.');
    const name = $('filename').value.trim();
    if (!name || /[/\\]/.test(name)) throw Error('Informe somente o nome da página.');
    const file = /\.[^./]+$/.test(name) ? name : name + '.md';
    const filename = [state.editorFolder, file].filter(Boolean).join('/');
    await request('/publication/article', {method: 'POST', body: {filename, content: editorValue()}});
    $('filename').value = file;
    state.editorFile = filename;
    $('view-page').disabled = false;
    await loadFolder();
    notice('Página salva.');
  });
};

function encodeChunk(buffer) {
  const bytes = new Uint8Array(buffer);
  let encoded = '';
  for (let offset = 0; offset < bytes.length; offset += 0x4000) {
    encoded += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
  }
  return btoa(encoded);
}

const supportedMedia = /\.(?:png|jpe?g|gif|webp|avif|mp4|webm|ogv)$/i;
const PICKER = '/api/apps/service-workspace.files/seletor';
const MAX_UPLOAD = 24 * 1048576;
const SLICE = 2 * 1048576;
const workspaceLabels = new Map([['@remote', 'Discos remotos']]);
let selection = null;
let mediaContext;
let sourceEpoch = 0;

function insertMedia(path, folder) {
  const root = folder ? folder.split('/') : [];
  const target = path.split('/');
  while (root.length && root[0] === target[0]) {
    root.shift();
    target.shift();
  }
  const reference = '../'.repeat(root.length) + encodePublicationPath(target.join('/'));
  const label = path.split('/').at(-1).replaceAll('[', '').replaceAll(']', '');
  setEditor(editorValue() + `\n\n![${label}](${reference})\n`);
  notice('Referência inserida. Salve a página para publicar a alteração.');
}

async function uploadMedia(file, folder) {
  if (!file.size || file.size > MAX_UPLOAD || !supportedMedia.test(file.name)) {
    throw Error('Escolha uma imagem ou vídeo compatível de até 24 MiB.');
  }
  const id = crypto.randomUUID();
  const filename = [folder, 'midia', file.name.replaceAll('\\', '_')].filter(Boolean).join('/');
  const tree = await request('/publication/tree', {query: {folder}});
  if (tree.media.some(item => item.selector.slice(1) === filename) &&
      !confirm('Substituir a mídia que já está publicada com este nome?')) {
    return null;
  }
  for (let offset = 0; offset < file.size; offset += SLICE) {
    const data = encodeChunk(await file.slice(offset, offset + SLICE).arrayBuffer());
    await request('/publication/upload', {method: 'POST', body: {
      upload_id: id, filename, offset, total: file.size, data
    }});
  }
  await loadFolder();
  return filename;
}

async function workspaceRequest(path, suffix = '', query = {}) {
  const url = tribo.apiUrl(PICKER + suffix + '?' + new URLSearchParams({path, include_remote: 'true', ...query}));
  const response = await fetch(url, {credentials: 'include', cache: 'no-store'});
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw Error(typeof problem?.detail === 'string' ? problem.detail : 'O Saci não conseguiu acessar o arquivo ou a pasta.');
  }
  return response;
}

async function readWorkspaceFile(row) {
  if (row.size <= 0 || row.size > MAX_UPLOAD) throw Error('Escolha mídia de até 24 MiB.');
  const chunks = [];
  let offset = 0;
  while (offset < row.size) {
    const response = await workspaceRequest(row.path, '/arquivo', {name: row.name, size: row.size, offset});
    const chunk = await response.arrayBuffer();
    if (!chunk.byteLength || offset + chunk.byteLength > row.size) throw Error('A leitura do arquivo foi interrompida.');
    chunks.push(chunk);
    offset += chunk.byteLength;
  }
  return new File(chunks, row.name, {type: row.type});
}

async function mediaSource(source, path = '') {
  const epoch = ++sourceEpoch;
  const rows = $('media-picker-items');
  const crumb = $('media-path');
  const pc = source === 'pc';
  selection = null;
  $('choose-media').disabled = true;
  $('choose-media').textContent = pc ? 'Publicar cópia' : 'Inserir referência';
  $('media-visibility').textContent = pc
    ? 'Escolha um arquivo local ou de um disco remoto do Saci. Publicar cópia preserva o original na origem.'
    : 'Escolha uma mídia que já pertence à publicação Gopher.';
  for (const button of document.querySelectorAll('[data-media-source]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mediaSource === source));
  }
  rows.replaceChildren();
  crumb.replaceChildren();
  $('media-status').textContent = 'Carregando…';
  try {
    const entries = pc ? await (await workspaceRequest(path)).json() : await request('/publication');
    if (sourceEpoch !== epoch) return;
    if (pc) {
      const parts = path.split('/').filter(Boolean);
      for (const [index, label] of ['PC Workspace', ...parts].entries()) {
        const location = parts.slice(0, index).join('/');
        const button = element('button', workspaceLabels.get(location) || label);
        button.type = 'button';
        button.onclick = () => mediaSource('pc', location);
        crumb.append(button);
      }
    }
    for (const entry of entries) {
      if (!entry.folder && !supportedMedia.test(entry.name)) continue;
      const item = element('li');
      const label = entry.folder ? 'Pasta · ' + entry.name : entry.name;
      const button = element('button', entry.connected === false ? label + ' · Reconecte no Saci' : label);
      button.type = 'button';
      button.disabled = entry.connected === false;
      if (!entry.folder) button.setAttribute('aria-pressed', 'false');
      button.onclick = () => {
        if (entry.folder) {
          const next = entry.path || [path, entry.name].filter(Boolean).join('/');
          workspaceLabels.set(next, entry.name);
          return mediaSource('pc', next);
        }
        selection = {...entry, path, source};
        for (const other of rows.querySelectorAll('[aria-pressed]')) {
          other.setAttribute('aria-pressed', String(other === button));
        }
        $('choose-media').disabled = false;
      };
      item.append(button);
      rows.append(item);
    }
    $('media-status').textContent = rows.children.length ? '' : 'Nenhuma mídia nesta pasta.';
  } catch (error) {
    if (sourceEpoch === epoch) $('media-status').textContent = error.message;
  }
}

function openMedia(attach) {
  const folder = attach ? state.editorFolder : state.folder;
  if (folder === null) return;
  mediaContext = {attach, folder, page: state.editorFile};
  if (!tribo) {
    $('media-file').click();
    return;
  }
  $('media-title').textContent = attach ? 'Adicionar mídia' : 'Publicar arquivo';
  const gopherButton = document.querySelector('[data-media-source="gopher"]');
  gopherButton.hidden = !attach;
  $('media-dialog').showModal();
  void mediaSource(attach ? 'gopher' : 'pc');
}

async function applyMedia(media, context) {
  const filename = media instanceof File ? await uploadMedia(media, context.folder) : media;
  if (!filename) return;
  if (context.attach && state.editorFolder === context.folder && state.editorFile === context.page) {
    insertMedia(filename, context.folder);
  } else {
    notice('Cópia publicada na pasta midia.');
  }
}

$('add-media').onclick = () => openMedia(true);
$('upload-media').onclick = () => openMedia(false);
$('cancel-media').onclick = () => $('media-dialog').close();
$('media-dialog').onclose = () => { sourceEpoch++; };
for (const button of document.querySelectorAll('[data-media-source]')) {
  button.onclick = () => mediaSource(button.dataset.mediaSource);
}
$('choose-media').onclick = async () => {
  if (!selection) return;
  const chosen = selection;
  const context = mediaContext;
  $('media-dialog').close();
  await run($(context.attach ? 'add-media' : 'upload-media'),
    chosen.source === 'pc' ? 'Copiando mídia para a publicação…' : 'Inserindo referência…', async () => {
      const file = chosen.source === 'pc' ? await readWorkspaceFile(chosen) : chosen.name;
      await applyMedia(file, context);
    });
};
$('media-file').onchange = () => {
  const file = $('media-file').files[0];
  if (!file) return;
  const context = mediaContext;
  run($(context.attach ? 'add-media' : 'upload-media'), 'Copiando mídia para a publicação…', () =>
    applyMedia(file, context)).finally(() => { $('media-file').value = ''; });
};

function showMode(editing) {
  $('publisher').hidden = !editing;
  $('reader').hidden = editing;
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String((button.dataset.mode === 'publisher') === editing));
  }
}

for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = async () => {
    const editing = button.dataset.mode === 'publisher';
    showMode(editing);
    if (editing) {
      loadMonaco();
      try {
        await Promise.all([request('/server').then(showServer), loadFolder()]);
      } catch (error) { notice(error.message); }
    }
  };
}

showPage(startPage);
void request('/server').then(showServer).catch(error => notice(error.message));
request('/directory').then(servers => {
  refreshServers(servers);
  if (!servers.some(server => server.source === 'Floodgap' && server.host !== 'gopher.floodgap.com')) void syncDirectory();
}).catch(error => notice(error.message));
void refreshCache().catch(error => notice(error.message));
