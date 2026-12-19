const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const VIDEO = /\.(?:mp4|webm|ogv)(?:$|[?#])/i;

function inline(source, mediaUrl, localLink) {
  const pattern = /\\(.)|(!?)\[((?:\\.|[^\]\\])*)\]\(([^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let html = '';
  let position = 0;
  for (const match of source.matchAll(pattern)) {
    html += escapeHtml(source.slice(position, match.index));
    position = match.index + match[0].length;
    if (match[1]) html += escapeHtml(match[1]);
    else if (match[5]) html += '<code>' + escapeHtml(match[5]) + '</code>';
    else if (match[6]) html += '<strong>' + escapeHtml(match[6]) + '</strong>';
    else if (match[7]) html += '<em>' + escapeHtml(match[7]) + '</em>';
    else {
      const label = escapeHtml(match[3].replace(/\\(.)/g, '$1'));
      const target = match[4];
      if (match[2]) {
        const media = mediaUrl(target);
        if (!media) html += label;
        else if (media.video || VIDEO.test(target)) {
          html += `<video controls preload="none"${media.credentials ? ' crossorigin="use-credentials"' : ''} src="${escapeHtml(media.url)}" aria-label="${label}"></video>`;
        } else {
          html += `<img loading="lazy"${media.credentials ? ' crossorigin="use-credentials"' : ''} referrerpolicy="no-referrer" src="${escapeHtml(media.url)}" alt="${label}">`;
        }
      } else if (/^(?:gopher|https?):\/\//i.test(target)) {
        html += `<a href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      } else {
        const link = localLink?.(target);
        html += link ? `<a href="${escapeHtml(link)}">${label}</a>` : label;
      }
    }
  }
  return html + escapeHtml(source.slice(position));
}

export function renderMarkdown(markdown, mediaUrl, localLink) {
  const html = [];
  let list = null;
  let code = null;
  const closeList = () => { if (list) html.push(`</${list}>`); list = null; };
  const closeCode = () => {
    html.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>');
    code = null;
  };
  for (const line of String(markdown).split(/\r?\n/)) {
    if (/^```/.test(line)) {
      closeList();
      if (code) closeCode();
      else code = [];
      continue;
    }
    if (code) { code.push(line); continue; }
    const item = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/.exec(line);
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      if (kind !== list) { closeList(); html.push(`<${kind}>`); list = kind; }
      html.push('<li>' + inline(item[3], mediaUrl, localLink) + '</li>');
      continue;
    }
    closeList();
    if (!line.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2], mediaUrl, localLink)}</h${level}>`);
    } else if (line.startsWith('>')) html.push('<blockquote>' + inline(line.replace(/^>\s?/, ''), mediaUrl, localLink) + '</blockquote>');
    else if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) html.push('<hr>');
    else html.push('<p>' + inline(line, mediaUrl, localLink) + '</p>');
  }
  closeList();
  if (code) closeCode();
  return html.join('\n');
}
