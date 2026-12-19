import {renderMarkdown} from './markdown.js';

const ID = 'tribo-os--1674dbeb56804857a502a896ef9aea18';
const inTribo = /^\/(?:live\/)?apps?\//.test(location.pathname);
const apiRoot = inTribo
  ? (await import('/paje-ui/js/core/TriboOrigin.js')).apiUrl('/api/apps/' + ID)
  : location.origin + '/api';
const $ = id => document.getElementById(id);
const state = {servers: [], files: [], history: [], current: null, server: null};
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
    $('back').disabled = state.history.length < 2;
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
  if (publicationFolder !== null && !value.includes(':') && !value.startsWith('/')) {
    try {
      const filename = publicationFolder + decodeURIComponent(value);
      return {url: endpoint('/publication/media', {filename}), credentials: true, video: videoPattern.test(filename)};
    } catch {
      return null;
    }
  }
  if (publicationFolder === null && state.current && !value.includes(':') && !value.startsWith('//')) {
    try {
      const {host, port, selector} = parseAddress(state.current);
      const base = new URL('https://gopher.invalid');
      base.pathname = selector.startsWith('/') ? selector : '/' + selector;
      const path = decodeURIComponent(new URL(value, base).pathname);
      return {url: endpoint('/media', {host, port, selector: path}), credentials: true, video: videoPattern.test(path)};
    } catch {
      return null;
    }
  }
  return null;
}

function renderReader(markdown, title) {
  $('article-title').textContent = title;
  $('article-preview').innerHTML = renderMarkdown(markdown, getMedia);
  if (!$('article-preview').childNodes.length) $('article-preview').append(element('p', 'Nenhum resultado.'));
  $('source-text').textContent = markdown;
  $('markdown-source').hidden = !markdown;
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
  $('servers').replaceChildren();
  for (const server of servers) {
    if (filter && !`${server.title} ${server.host}`.toLocaleLowerCase().includes(filter)) continue;
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(element('strong', server.title), element('small', `${server.host}:${server.port} · ${server.source}`));
    button.onclick = () => navigate(addressFor(server.host, server.port));
    item.append(button);
    $('servers').append(item);
  }
  if (!$('servers').children.length) {
    $('servers').append(element('li', filter ? 'Nenhum servidor encontrado.' : 'Importe servidores públicos ou salve um endereço.'));
  }
}

async function navigate(value, record = true) {
  let address;
  try { address = parseAddress(value); }
  catch (error) { notice(error.message); return false; }
  if (address.item_type === '7' && !address.selector.includes('\t')) {
    const term = prompt('O que você quer buscar neste servidor?')?.trim();
    if (!term) return false;
    address.selector += '\t' + term;
  }
  const canonical = addressFor(address.host, address.port, address.item_type, address.selector);
  return run($('address-form').querySelector('button:not([type])'), 'Abrindo ' + address.host + '…', async () => {
    const response = await request('/browse', {method: 'POST', body: address});
    if (record && state.history.at(-1) !== canonical) state.history.push(canonical);
    state.current = canonical;
    $('address').value = canonical;
    renderReader(response.content, address.host);
    notice(cacheLabel(response.source));
    await Promise.allSettled([request('/directory').then(refreshServers), refreshCache()]);
  });
}

$('address-form').addEventListener('submit', event => { event.preventDefault(); navigate($('address').value); });
$('back').onclick = async () => {
  if (state.history.length < 2) return;
  const previous = state.history.at(-2);
  if (await navigate(previous, false)) state.history.pop();
  $('back').disabled = state.history.length < 2;
};
$('article-preview').addEventListener('click', event => {
  const link = event.target.closest('a[href^="gopher:"]');
  if (!link) return;
  event.preventDefault();
  navigate(link.getAttribute('href'));
});
$('filter').oninput = () => refreshServers();
$('favorite').onclick = () => run($('favorite'), 'Salvando servidor…', async () => {
  const typed = $('address').value.trim();
  if (!typed && !state.current) throw Error('Informe o endereço do servidor.');
  const {host, port} = parseAddress(typed || state.current);
  refreshServers(await request('/directory/favorite', {method: 'POST', body: {host, port}}));
  notice('Servidor salvo.');
});
$('sync-directory').onclick = () => run($('sync-directory'), 'Importando o diretório do Floodgap…', async () => {
  const result = await request('/directory/sync', {method: 'POST'});
  refreshServers(result.servers);
  await refreshCache();
  notice(`${result.count} endereços no diretório do Floodgap · ${cacheLabel(result.source)}`);
});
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
  run($('search-form').querySelector('button'), 'Consultando Veronica-2…', async () => {
    const response = await request('/search', {method: 'POST', body: {query: $('query').value}});
    renderReader(response.content, 'Resultados da Veronica-2');
    await refreshCache();
    notice(cacheLabel(response.source));
  });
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
    const file = $('filename').value;
    const folder = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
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

function showFiles(files) {
  state.files = files;
  $('files').replaceChildren();
  for (const file of files) {
    const item = element('li');
    const button = element('button', file.name);
    button.type = 'button';
    button.onclick = () => run(button, 'Abrindo publicação…', async () => {
      if (file.type === '0') {
        const page = await request('/publication/article', {query: {filename: file.name}});
        $('filename').value = file.name;
        setEditor(page.content);
        notice('Página aberta.');
      } else {
        const url = endpoint('/publication/media', {filename: file.name});
        window.open(url, '_blank', 'noopener,noreferrer');
        notice('Mídia aberta.');
      }
    });
    item.append(button);
    $('files').append(item);
  }
  if (!files.length) $('files').append(element('li', 'Nenhuma página publicada.'));
}

function showServer(server) {
  state.server = server;
  $('server-state').textContent = server.running ? server.uri : 'Parado';
  $('server-toggle').textContent = server.running ? 'Parar servidor' : 'Iniciar servidor';
  $('port').value = server.port;
  $('lan').checked = server.lan;
  $('host').value = server.host;
  $('host-field').hidden = !server.lan;
  for (const field of ['port', 'host', 'lan']) $(field).disabled = server.running;
}

$('lan').onchange = () => { $('host-field').hidden = !$('lan').checked; };
$('server-form').onsubmit = event => {
  event.preventDefault();
  run($('server-toggle'), 'Aplicando configuração…', async () => {
    const running = state.server?.running;
    const options = {port: Number($('port').value), lan: $('lan').checked, host: $('host').value};
    showServer(await request('/server', running ? {method: 'DELETE'} : {method: 'POST', body: options}));
    notice(running ? 'Servidor parado.' : 'Servidor iniciado.');
  });
};
$('new-file').onclick = () => {
  $('filename').value = '';
  setEditor('# Minha página\n\n');
  $('filename').focus();
  notice('Nova página.');
};
$('page-form').onsubmit = event => {
  event.preventDefault();
  run($('page-form').querySelector('button:not([type])'), 'Salvando página…', async () => {
    await request('/publication/article', {method: 'POST', body: {filename: $('filename').value.trim(), content: editorValue()}});
    showFiles(await request('/publication'));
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

$('add-media').onclick = () => $('media-file').click();
$('media-file').onchange = () => {
  const file = $('media-file').files[0];
  if (!file) return;
  run($('add-media'), 'Enviando mídia…', async () => {
    if (file.size === 0 || file.size > 24 * 1048576) throw Error('Escolha uma imagem ou vídeo de até 24 MiB.');
    const id = crypto.randomUUID();
    const name = file.name.replace(/[\[\]\\]/g, '_');
    const page = $('filename').value;
    const folder = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : '';
    const filename = folder + name;
    if (state.files.some(item => item.name === filename) && !confirm('Substituir a mídia publicada com este nome?')) {
      notice('Envio cancelado.');
      return;
    }
    for (let offset = 0; offset < file.size; offset += 2 * 1048576) {
      const buffer = await file.slice(offset, offset + 2 * 1048576).arrayBuffer();
      await request('/publication/upload', {method: 'POST', body: {
        upload_id: id, filename, offset, total: file.size, data: encodeChunk(buffer)
      }});
    }
    const reference = encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29');
    setEditor(editorValue() + `\n\n![${name}](${reference})\n`);
    showFiles(await request('/publication'));
    notice('Mídia adicionada. Salve a página para publicar a referência.');
  }).finally(() => { $('media-file').value = ''; });
};

for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = async () => {
    const editing = button.dataset.mode === 'publisher';
    $('publisher').hidden = !editing;
    $('reader').hidden = editing;
    for (const sibling of document.querySelectorAll('[data-mode]')) {
      sibling.setAttribute('aria-pressed', String(sibling === button));
    }
    if (editing) {
      loadMonaco();
      try {
        await Promise.all([request('/server').then(showServer), request('/publication').then(showFiles)]);
      } catch (error) { notice(error.message); }
    }
  };
}

Promise.all([request('/directory').then(refreshServers), refreshCache()]).catch(error => notice(error.message));
