/**
 * ChatLume HTML Export (v1.10.5)
 *
 * Builds a self-contained, themed HTML document from already-parsed message
 * data. Exports can be downloaded as a standalone HTML file, as a ZIP
 * package containing the HTML and its referenced attachments, or as one HTML
 * file with every attachment embedded in it (for phones, whose browsers open
 * a downloaded file without access to the folder around it). All CSS is
 * inlined and uses the system font stack, so the files have no dependencies.
 *
 * @param {Object}   opts
 * @param {string}   [opts.filename]      Download filename. Defaults to
 *                                        chatlume-export-YYYY-MM-DD.html
 * @param {"whatsapp"|"instagram"} [opts.theme]  Visual theme.
 * @param {"light"|"dark"} [opts.colorScheme] Viewer color scheme.
 * @param {boolean} [opts.includeAttachments] Package referenced media in ZIP.
 * @param {boolean} [opts.embedAttachments] Embed referenced media in one
 *                                        .html file (wins over the ZIP).
 * @param {Map} [opts.mediaStore] Media records keyed by attachment ID.
 * @param {string}   [opts.title]         Chat title shown in the header.
 * @param {number}   [opts.messageCount]  Total message count for the header.
 * @param {Array}    opts.messages        Normalised export items. Each item is
 *   one of:
 *     { type: "date",   label }
 *     { type: "system", text }
 *     { type: "msg", sender, time, isMe, color, text,
 *       media: [{ kind, name }], shareLink?, shareText?, reactions? }
 */
import { describeReactionGroup, groupReactions } from './shared/reactions.js?v=1.10.5';
import { buildRichText, safeHttpUrl } from './shared/text.js?v=1.10.5';
import { loadZip } from './shared/zip.js?v=1.10.5';
import { chatlumeExportRuntime } from './export-runtime.js?v=1.10.5';

export async function exportChatAsHTML({
  filename,
  theme = 'whatsapp',
  colorScheme = 'dark',
  includeAttachments = false,
  embedAttachments = false,
  mediaStore = new Map(),
  title = 'Chat',
  messageCount = 0,
  messages = [],
  textDirection = 'ltr',
} = {}) {
  const today = new Date();
  const dateStamp = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  const baseFilename = `chatlume-${filenameSlug(title) || 'export'}-${dateStamp}`;
  const buildDocument = (mediaPaths) =>
    buildExportDocument({ theme, colorScheme, title, messageCount, messages, today, mediaPaths, textDirection });

  if (embedAttachments) {
    const zip = await loadZip();
    const { mediaPaths, failedCount } = await collectEmbeddedMedia(zip, messages, mediaStore);
    const html = buildDocument(mediaPaths);
    triggerDownload(await assembleEmbeddedDocument(html, mediaPaths), filename || `${baseFilename}.html`);
    return { attachmentCount: mediaPaths.size, failedCount };
  }

  if (!includeAttachments) {
    const html = buildDocument(new Map());
    triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), filename || `${baseFilename}.html`);
    return { attachmentCount: 0, failedCount: 0 };
  }

  const zip = await loadZip();
  const zipWriter = new zip.ZipWriter(new zip.BlobWriter('application/zip'));
  try {
    // The page is written last so it only links attachments that made it in.
    const { mediaPaths, failedCount } = await addExportMedia(zip, zipWriter, messages, mediaStore);
    await zipWriter.add('index.html', new zip.TextReader(buildDocument(mediaPaths)));
    const archive = await zipWriter.close();
    triggerDownload(archive, filename || `${baseFilename}.zip`);
    return { attachmentCount: mediaPaths.size, failedCount };
  } catch (error) {
    await zipWriter.close().catch(() => {});
    throw error;
  }
}

/**
 * Copies every referenced attachment into the archive, one at a time so they
 * aren't all held in memory. A damaged attachment is skipped (and counted)
 * rather than failing the whole export.
 */
async function addExportMedia(zip, zipWriter, messages, mediaStore) {
  const mediaPaths = new Map();
  const failedCount = await forEachExportMedia(zip, messages, mediaStore, async ({ id, name, mime, blob, index }) => {
    const archivePath = `attachments/${String(index).padStart(4, '0')}-${name}`;
    await zipWriter.add(archivePath, new zip.BlobReader(blob), { level: 0 });
    mediaPaths.set(id, {
      archivePath,
      href: archivePath.split('/').map(encodeURIComponent).join('/'),
      mime,
    });
  });
  return { mediaPaths, failedCount };
}

/**
 * Reads each referenced attachment once (a message may repeat one) and hands
 * it to `onMedia`. A damaged attachment is skipped and counted.
 */
async function forEachExportMedia(zip, messages, mediaStore, onMedia) {
  const seen = new Set();
  let failedCount = 0;
  let index = 0;

  for (const item of messages) {
    for (const attachment of item?.media || []) {
      if (!attachment.id || seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      const media = mediaStore.get(attachment.id);
      if (!media?.entry) continue;

      // The message's own name first: in Anonymize mode it is the masked one.
      const name = safeArchiveFilename(attachment.name || media.name || `attachment-${index + 1}`);
      const mime = media.mime || 'application/octet-stream';
      let blob;
      try {
        blob = await media.entry.getData(new zip.BlobWriter(mime));
      } catch (error) {
        console.warn('[ChatLume] Skipped an attachment that could not be read:', error);
        failedCount += 1;
        continue;
      }
      await onMedia({ id: attachment.id, name, mime, blob, index: ++index });
    }
  }

  return failedCount;
}

// ── Single-file export (attachments embedded) ───────────────────────────────
// The page is built with a placeholder in place of each attachment's address,
// then split at the placeholders and joined with the attachments as data:
// URLs. Parts stay separate Blobs, so no single string ever holds the whole
// file: a chat with hundreds of megabytes of video still exports.

/** MIME types a data: URL can carry as-is; anything else is sent as bytes. */
const SAFE_MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const BASE64_CHUNK = 3 * 1024 * 1024; // a multiple of 3, so chunks join cleanly

async function collectEmbeddedMedia(zip, messages, mediaStore) {
  const mediaPaths = new Map();
  // Random per export, so no message text can contain a placeholder.
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const failedCount = await forEachExportMedia(zip, messages, mediaStore, async ({ id, mime, blob, index }) => {
    mediaPaths.set(id, {
      href: `chatlume-embed-${nonce}-${index}`,
      mime: SAFE_MIME.test(mime) ? mime : 'application/octet-stream',
      blob,
      embedded: true,
    });
  });
  return { mediaPaths, failedCount };
}

async function assembleEmbeddedDocument(html, mediaPaths) {
  const byPlaceholder = new Map([...mediaPaths.values()].map((m) => [m.href, m]));
  if (!byPlaceholder.size) return new Blob([html], { type: 'text/html;charset=utf-8' });

  const nonce = byPlaceholder.keys().next().value.split('-')[2];
  const parts = [];
  let last = 0;
  for (const match of html.matchAll(new RegExp(`chatlume-embed-${nonce}-\\d+`, 'g'))) {
    const media = byPlaceholder.get(match[0]);
    if (!media) continue;
    parts.push(html.slice(last, match.index), `data:${media.mime};base64,`);
    for await (const chunk of base64Chunks(media.blob)) parts.push(chunk);
    last = match.index + match[0].length;
  }
  parts.push(html.slice(last));
  return new Blob(parts, { type: 'text/html;charset=utf-8' });
}

/** Base64 of a Blob, a few megabytes at a time, each chunk its own Blob. */
async function* base64Chunks(blob) {
  for (let offset = 0; offset < blob.size; offset += BASE64_CHUNK) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + BASE64_CHUNK).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    yield new Blob([btoa(binary)]);
  }
}

/** A chat title reduced to something every file system accepts. */
function filenameSlug(title) {
  return String(title || '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase();
}

function safeArchiveFilename(name) {
  return String(name || 'attachment')
    .split(/[\\/]/).pop()
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '') || 'attachment';
}

// ── Constants ──────────────────────────────────────────────────────────────
const MEDIA_NOTICE =
  '⚡ Media files are not included in this export to keep file size minimal and loading fast. ' +
  'Use the filenames shown in the message cards to locate media in your original export folder.';

// kind → emoji icon (spec section 1)
const MEDIA_ICONS = {
  image: '🖼️',
  sticker: '🎭',
  video: '🎥',
  audio: '🎵',
  voice: '🎵',
  document: '📄',
  archive: '📄',
  contact: '📄',
  missing: '📎',
};

const MEDIA_LABELS = {
  image: 'Image',
  sticker: 'Sticker',
  video: 'Video',
  audio: 'Voice note / audio',
  voice: 'Voice note',
  document: 'Document',
  archive: 'Archive',
  contact: 'Contact',
  missing: 'Attachment',
};

// ── Document builder ─────────────────────────────────────────────────────────
function buildExportDocument({ theme, colorScheme, title, messageCount, messages, today, mediaPaths, textDirection = 'ltr' }) {
  const isIg = theme === 'instagram';
  const isLight = colorScheme === 'light';
  const exportedAt = today.toLocaleString(undefined, {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

  const body = renderMessages(messages, theme, mediaPaths, textDirection);
  const includedCount = mediaPaths.size;
  const hasMedia = messages.some((item) => item?.media?.length);
  const embedded = [...mediaPaths.values()].some((m) => m.embedded);
  const mediaNotice = !includedCount
    ? MEDIA_NOTICE
    : embedded
      ? `Attachments are embedded in this file (${includedCount.toLocaleString()}), so it opens on its own, on a phone too.`
      : `Attachments are included in the <code>attachments</code> folder (${includedCount.toLocaleString()}). Keep that folder beside this HTML file.`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ChatLume Export — ${escapeHtml(title)}</title>
<style>${exportStyles(isIg, isLight)}</style>
</head>
<body class="${isIg ? 'ig' : 'wa'}">
  <div class="ce-wrap">
    <header class="ce-header">
      <div class="ce-brand">${isIg ? '📸' : '💬'} ChatLume Export</div>
      <h1>${escapeHtml(title)}</h1>
      <div class="ce-sub">${escapeHtml(exportedAt)} · ${Number(messageCount).toLocaleString()} messages</div>
    </header>

    ${hasMedia ? `<div class="ce-notice">${mediaNotice}</div>` : ''}
<script>${EXPORT_RUNTIME}</script>

    <main class="ce-list">
${body}
    </main>

    <footer class="ce-footer">
      <p>Generated by ChatLume — <a href="https://chatlume.app" target="_blank" rel="noopener noreferrer">chatlume.app</a>.</p>
    </footer>
  </div>
</body>
</html>`;
}

// Search, jump to date, full-screen photos, the media gallery and the voice
// note player (export-runtime.js), copied into every exported file so they
// work offline. "</script" can't appear in it, but is escaped all the same.
const EXPORT_RUNTIME = `(${chatlumeExportRuntime.toString()})();`.replace(/<\/script/gi, '<\\/script');

// ── Message rendering ────────────────────────────────────────────────────────
// "ltr" | "rtl" | "auto" (Settings › Text Direction); anything else → "ltr".
const TEXT_DIRECTIONS = ['ltr', 'rtl', 'auto'];

function renderMessages(messages, theme, mediaPaths, textDirection = 'ltr') {
  const dir = TEXT_DIRECTIONS.includes(textDirection) ? textDirection : 'ltr';
  let lastSender = null;
  const out = [];
  // Messages are grouped by day. The browser then keeps track of a few
  // hundred day blocks rather than every message, which kept a long chat
  // with media slow to respond on a phone (see .ce-day in the styles).
  let inDay = false;
  const openDay = () => { if (!inDay) { out.push('      <section class="ce-day">'); inDay = true; } };

  for (const item of messages) {
    if (!item) continue;

    if (item.type === 'date') {
      if (inDay) out.push('      </section>');
      inDay = false;
      openDay();
      out.push(`      <div class="ce-date">${escapeHtml(item.label || '')}</div>`);
      lastSender = null;
      continue;
    }
    openDay();

    if (item.type === 'system') {
      out.push(`      <div class="ce-system">${renderText(item.text || '', theme)}</div>`);
      lastSender = null;
      continue;
    }

    // msg
    const isFirst = item.sender !== lastSender;
    const rowCls = `ce-row ${item.isMe ? 'sent' : 'received'}${isFirst ? ' first' : ''}`;
    const senderHtml = !item.isMe && isFirst && item.sender
      ? `<div class="ce-sender" style="color:${escapeAttr(item.color || '#888')}">${escapeHtml(item.sender)}</div>`
      : '';
    const textHtml = item.text ? `<div class="ce-text" dir="${dir}">${renderText(item.text, theme)}</div>` : '';
    const mediaHtml = (item.media && item.media.length) ? renderMediaCards(item.media, mediaPaths) : '';
    const shareHtml = item.shareLink || item.shareText ? renderShare(item.shareLink, item.shareText) : '';
    const reactionsHtml = (item.reactions && item.reactions.length) ? renderReactions(item.reactions) : '';
    const timeHtml = item.time ? `<div class="ce-time">${escapeHtml(item.time)}</div>` : '';

    out.push(
`      <div class="${rowCls}">
        <div class="ce-bubble">${senderHtml}${textHtml}${mediaHtml}${shareHtml}${timeHtml}</div>${reactionsHtml}
      </div>`
    );
    lastSender = item.sender;
  }

  if (inDay) out.push('      </section>');
  return out.join('\n');
}

function renderMediaCards(media, mediaPaths) {
  return media.map((m) => {
    const kind = m.kind || 'document';
    const icon = MEDIA_ICONS[kind] || MEDIA_ICONS.document;
    const label = MEDIA_LABELS[kind] || 'File';
    const name = m.name || 'attachment';
    const included = m.id && mediaPaths.get(m.id);
    let preview = '';
    if (included) {
      const href = escapeAttr(included.href);
      // Embedded players wait until they near the screen (export-runtime.js):
      // reading every video and voice note in the file at once froze phones.
      const preload = included.embedded ? 'none' : 'metadata';
      if ((kind === 'image' || kind === 'sticker') && included.embedded) {
        // Embedded: the picture is written once, without a link that would
        // carry a second copy of it.
        preview = `<img class="ce-media-preview" src="${href}" alt="${escapeAttr(name)}" loading="lazy" decoding="async">`;
      } else if (kind === 'image' || kind === 'sticker') {
        preview = `<a class="ce-media-preview-link" href="${href}" target="_blank" rel="noopener noreferrer"><img class="ce-media-preview" src="${href}" alt="${escapeAttr(name)}" loading="lazy" decoding="async"></a>`;
      } else if (kind === 'video') {
        preview = `<video class="ce-media-preview" controls preload="${preload}"><source src="${href}" type="${escapeAttr(included.mime)}"></video>`;
      } else if (kind === 'audio' || kind === 'voice') {
        preview = `<audio class="ce-media-audio" controls preload="${preload}"><source src="${href}" type="${escapeAttr(included.mime)}"></audio>`;
      } else {
        preview = `<a class="ce-media-download" href="${href}" download="${escapeAttr(name)}">Download attachment</a>`;
      }
    }
    return `<div class="ce-media" data-kind="${escapeAttr(kind)}"><div class="ce-media-heading"><span class="ce-media-icon">${icon}</span><span class="ce-media-info"><span class="ce-media-label">${escapeHtml(label)}</span><span class="ce-media-name">${escapeHtml(name)}</span></span></div>${preview}</div>`;
  }).join('');
}

function renderShare(link, text) {
  const label = escapeHtml(text || link);
  const href = safeHttpUrl(link);
  if (!href) return `<div class="ce-share">🔗 <span>${label}</span></div>`;
  return `<div class="ce-share">🔗 <a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${label}</a></div>`;
}

// Reaction pills under the bubble, grouped like the viewer (❤ and ❤️ are
// one). The pills are the <summary> of a <details>, so tapping or pressing
// Enter on them lists who reacted — no script needed in the exported file.
// Actor names arrive already masked when Anonymize is on.
function renderReactions(reactions) {
  const groups = groupReactions(reactions);
  if (!groups.length) return '';
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const pills = groups
    .map((group) => `<span class="ce-react" title="${escapeAttr(describeReactionGroup(group))}">${escapeHtml(group.emoji)}${group.count > 1 ? ` <small>${group.count}</small>` : ''}</span>`)
    .join('');
  const who = groups
    .map((group) => `<li><span class="ce-react-emoji">${escapeHtml(group.emoji)}</span> ${group.actors.map((actor) => `<bdi>${escapeHtml(actor)}</bdi>`).join(', ')}</li>`)
    .join('');
  return `<details class="ce-reactions"><summary aria-label="${escapeAttr(`${total} ${total === 1 ? 'reaction' : 'reactions'} — show who reacted`)}">${pills}</summary><ul class="ce-reactors">${who}</ul></details>`;
}

// Escape, linkify, and apply WhatsApp-style formatting. Newlines → <br>.
// The interleaved link/format pass lives in shared/text.js so the viewer and
// the export can never drift apart on what a message looks like.
function renderText(text, theme) {
  return buildRichText(escapeHtml(text || ''), { formatting: theme !== 'instagram' })
    .replace(/\n/g, '<br>');
}

// ── Theme styles ─────────────────────────────────────────────────────────────
function exportStyles(isIg, isLight) {
  const t = isIg
    ? {
        bg: isLight ? '#ffffff' : '#000000',
        surface: isLight ? '#fafafa' : '#121212',
        text: isLight ? '#262626' : '#f5f5f5',
        muted: isLight ? '#737373' : '#a8a8a8',
        sentBg: 'linear-gradient(135deg, #405DE6 0%, #833AB4 55%, #C13584 100%)',
        sentText: '#ffffff',
        sentMuted: 'rgba(255,255,255,0.78)',
        sentLink: '#ffffff',
        recvBg: isLight ? '#efefef' : '#262626',
        recvText: isLight ? '#262626' : '#f5f5f5',
        accent: '#C13584',
        chip: isLight ? 'rgba(239,239,239,0.92)' : 'rgba(38,38,38,0.92)',
        border: isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)',
        link: isLight ? '#385898' : '#7aa7ff',
        textLink: isLight ? '#385898' : '#cbe',
        media: isLight ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.06)',
        share: isLight ? 'rgba(0,0,0,0.025)' : 'rgba(255,255,255,0.05)',
      }
    : {
        bg: isLight ? '#efeae2' : '#0b141a',
        surface: isLight ? '#ffffff' : '#111b21',
        text: isLight ? '#111b21' : '#e9edef',
        muted: isLight ? '#667781' : '#8696a0',
        sentBg: isLight ? '#d9fdd3' : '#005c4b',
        sentText: isLight ? '#111b21' : '#e9edef',
        sentMuted: isLight ? 'rgba(17,27,33,0.62)' : 'rgba(255,255,255,0.7)',
        sentLink: isLight ? '#027eb5' : '#aef',
        recvBg: isLight ? '#ffffff' : '#202c33',
        recvText: isLight ? '#111b21' : '#e9edef',
        accent: '#00a884',
        chip: isLight ? 'rgba(255,255,255,0.92)' : 'rgba(24,34,41,0.92)',
        border: isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.06)',
        link: isLight ? '#027eb5' : '#53bdeb',
        textLink: isLight ? '#027eb5' : '#aef',
        media: isLight ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.06)',
        share: isLight ? 'rgba(0,0,0,0.025)' : 'rgba(255,255,255,0.05)',
      };

  return `
*{margin:0;padding:0;box-sizing:border-box;}
html{scroll-behavior:auto;}
body{
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  background:${t.bg};color:${t.text};line-height:1.5;
  -webkit-font-smoothing:antialiased;padding:16px;
}
a{color:${t.link};}
.ce-wrap{max-width:780px;margin:0 auto;}
.ce-header{text-align:center;padding:22px 16px 18px;border-bottom:1px solid ${t.border};margin-bottom:6px;}
.ce-brand{font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${t.accent};}
.ce-header h1{font-size:24px;font-weight:700;margin:8px 0 6px;word-break:break-word;}
.ce-sub{font-size:13px;color:${t.muted};}
.ce-notice{
  background:${t.surface};border:1px solid ${t.border};border-left:3px solid ${t.accent};
  border-radius:10px;padding:12px 16px;margin:16px 0;font-size:13.5px;color:${t.muted};line-height:1.6;
}
.ce-list{display:flex;flex-direction:column;gap:2px;padding:4px 0 24px;}
.ce-date{
  align-self:center;background:${t.chip};color:${t.muted};font-size:12px;font-weight:600;
  padding:5px 14px;border-radius:999px;margin:14px 0 8px;
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
}
.ce-system{
  align-self:center;text-align:center;background:${t.surface};color:${t.muted};
  font-size:12px;padding:6px 14px;border-radius:8px;margin:8px 0;max-width:90%;
}
.ce-row{display:flex;flex-direction:column;max-width:78%;margin-bottom:2px;}
.ce-row.first{margin-top:8px;}
.ce-row.received{align-self:flex-start;align-items:flex-start;}
.ce-row.sent{align-self:flex-end;align-items:flex-end;}
.ce-bubble{
  border-radius:16px;padding:7px 11px 6px;font-size:14.5px;position:relative;
  box-shadow:0 1px 1px rgba(0,0,0,0.18);word-break:break-word;overflow-wrap:anywhere;
}
.ce-row.received .ce-bubble{background:${t.recvBg};color:${t.recvText};border-top-left-radius:4px;}
.ce-row.sent .ce-bubble{background:${t.sentBg};color:${t.sentText};border-top-right-radius:4px;}
.ce-row:not(.first) .ce-bubble{border-radius:16px;}
.ce-sender{font-size:12.8px;font-weight:600;margin-bottom:3px;}
.ce-text a{color:${t.textLink};text-decoration:underline;}
.ce-text{white-space:normal;}
.ce-bubble:has(> .ce-text:dir(rtl)) > .ce-time{text-align:left;}
.ce-bubble:has(> .ce-text:dir(rtl)) > .ce-sender{text-align:right;}
.ce-time{font-size:10.5px;color:${t.muted};opacity:0.7;text-align:right;margin-top:3px;}
.ce-row.sent .ce-time{color:${t.sentMuted};opacity:1;}
.ce-row.sent .ce-media-label,.ce-row.sent .ce-media-name{color:${t.sentMuted};}
.ce-row.sent a{color:${t.sentLink};}
.ce-text code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:0.92em;}
.ce-media{
  margin-top:6px;padding:9px 11px;
  background:${t.media};border:1px solid ${t.border};border-radius:10px;
}
.ce-media-heading{display:flex;align-items:center;gap:10px;min-width:0;}
.ce-media-icon{font-size:22px;flex-shrink:0;line-height:1;}
.ce-media-info{display:flex;flex-direction:column;min-width:0;}
.ce-media-preview-link{display:block;margin-top:9px;}
.ce-media-preview{display:block;max-width:100%;max-height:420px;border-radius:7px;object-fit:contain;}
.ce-media-audio{display:block;width:min(340px,100%);margin-top:9px;}
.ce-media-download{display:inline-block;margin-top:8px;color:${t.link};font-size:13px;}
.ce-media-label{font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:${t.muted};font-weight:600;}
.ce-media-name{
  font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;
  font-size:12.5px;word-break:break-all;
}
.ce-share{
  display:flex;align-items:center;gap:6px;margin-top:6px;padding:8px 11px;
  background:${t.share};border:1px solid ${t.border};border-radius:10px;font-size:13px;
}
.ce-share a{word-break:break-all;}
.ce-reactions{margin-top:-4px;max-width:100%;position:relative;z-index:1;}
.ce-reactions summary{display:flex;flex-wrap:wrap;gap:4px;list-style:none;cursor:pointer;}
.ce-reactions summary::-webkit-details-marker{display:none;}
.ce-reactions summary:focus-visible{outline:2px solid ${t.link};outline-offset:2px;border-radius:12px;}
.ce-react{
  background:${t.surface};border:1px solid ${t.border};border-radius:12px;
  padding:2px 8px;font-size:13px;line-height:1.4;
}
.ce-react small{font-size:11px;opacity:.75;}
.ce-reactors{
  list-style:none;margin:6px 0 2px;padding:8px 11px;border-radius:10px;
  background:${t.surface};border:1px solid ${t.border};font-size:12.5px;line-height:1.6;
}
.ce-react-emoji{display:inline-block;min-width:1.4em;}
.ce-footer{
  text-align:center;padding:24px 16px 12px;margin-top:12px;border-top:1px solid ${t.border};
  font-size:12px;color:${t.muted};line-height:1.7;
}
.ce-footer a{color:${t.accent};}
/* ── Smart loading: rows off screen are laid out but not painted ── */
.ce-day{display:flex;flex-direction:column;gap:2px;content-visibility:auto;contain-intrinsic-size:auto 1200px;}
.ce-date{scroll-margin-top:64px;}
.ce-flash > .ce-bubble,.ce-system.ce-flash,.ce-date.ce-flash{animation:ce-flash 1.6s ease;}
@keyframes ce-flash{0%,30%{box-shadow:0 0 0 3px ${t.accent};}100%{box-shadow:0 1px 1px rgba(0,0,0,0.18);}}
html.ce-locked{overflow:hidden;}
/* ── Top bar ── */
.ce-bar{
  position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:4px;
  margin:-16px -16px 0;padding:8px 10px;min-height:54px;
  background:${t.surface};border-bottom:1px solid ${t.border};
  box-shadow:0 1px 3px rgba(0,0,0,0.12);
}
.ce-bar-status{font-size:12px;color:${t.muted};white-space:nowrap;padding:0 4px;}
.ce-bar.ce-loading .ce-icon-btn{opacity:.55;}
.ce-bar.ce-waiting::after{
  content:"";position:absolute;left:0;bottom:-1px;height:2px;width:40%;background:${t.accent};
  animation:ce-progress 1.1s ease-in-out infinite;
}
@keyframes ce-progress{0%{left:-40%;}100%{left:100%;}}
.ce-bar-title{flex:1;min-width:0;font-weight:600;font-size:16px;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ce-bar.ce-searching .ce-bar-title,.ce-bar.ce-searching > .ce-icon-btn{display:none;}
.ce-icon-btn{
  flex-shrink:0;display:inline-grid;place-items:center;width:40px;height:40px;border-radius:50%;
  border:0;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer;text-decoration:none;
}
.ce-icon-btn:hover{background:${t.media};}
.ce-icon-btn:focus-visible,.ce-tab:focus-visible,.ce-date-item:focus-visible,.ce-list-main:focus-visible,.ce-tile:focus-visible,.ce-zoomable:focus-visible,.ce-voice button:focus-visible{outline:2px solid ${t.accent};outline-offset:2px;}
.ce-icon-btn:disabled{opacity:.35;cursor:default;}
.ce-search{flex:1;display:flex;align-items:center;gap:2px;min-width:0;}
.ce-search[hidden]{display:none;}
.ce-search-input,.ce-sheet-filter{
  flex:1;min-width:0;height:40px;padding:0 14px;border-radius:20px;font:inherit;font-size:15px;
  border:1px solid ${t.border};background:${t.bg};color:${t.text};
}
.ce-search-input:focus,.ce-sheet-filter:focus{outline:2px solid ${t.accent};outline-offset:0;}
.ce-search-count{font-size:12.5px;color:${t.muted};padding:0 6px;white-space:nowrap;}
::highlight(ce-hit){background-color:#ffe066;color:#111;}
::highlight(ce-hit-now){background-color:#ff9f1c;color:#111;}
mark.ce-hit-now{background:#ff9f1c;color:#111;border-radius:3px;}
/* ── Floating date ── */
.ce-float-date{
  position:fixed;left:50%;top:62px;z-index:25;transform:translate(-50%,-6px);
  background:${t.chip};color:${t.muted};font-size:12px;font-weight:600;
  padding:5px 14px;border-radius:999px;box-shadow:0 1px 3px rgba(0,0,0,0.2);
  opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;cursor:pointer;
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
}
.ce-float-date.show{opacity:1;transform:translate(-50%,0);pointer-events:auto;}
/* ── Sheets (jump to date, gallery) ── */
.ce-sheet{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,0.5);display:flex;align-items:flex-end;justify-content:center;}
.ce-sheet[hidden]{display:none;}
.ce-sheet-panel{
  width:min(640px,100%);max-height:88vh;display:flex;flex-direction:column;
  background:${t.surface};color:${t.text};border-radius:18px 18px 0 0;box-shadow:0 -4px 24px rgba(0,0,0,0.35);
}
@media (min-width:700px){.ce-sheet{align-items:center;}.ce-sheet-panel{border-radius:18px;max-height:80vh;}}
.ce-sheet-head{display:flex;align-items:center;gap:8px;padding:10px 10px 6px 18px;}
.ce-sheet-title{flex:1;font-size:17px;font-weight:700;}
.ce-sheet-body{display:flex;flex-direction:column;gap:8px;padding:4px 14px 16px;overflow:auto;min-height:0;}
.ce-sheet-filter{flex:none;}
.ce-date-list{display:flex;flex-direction:column;gap:2px;}
.ce-date-item{
  display:flex;justify-content:space-between;align-items:center;gap:12px;width:100%;
  padding:11px 12px;border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;font-size:15px;text-align:start;cursor:pointer;
}
.ce-date-item[hidden]{display:none;}
.ce-date-item small{color:${t.muted};font-size:12px;}
.ce-date-item:hover,.ce-list-main:hover{background:${t.media};}
.ce-date-item.current{background:${t.media};box-shadow:inset 3px 0 0 ${t.accent};}
.ce-tabs{display:flex;gap:4px;border-bottom:1px solid ${t.border};position:sticky;top:-4px;background:${t.surface};z-index:1;}
.ce-tab{flex:1;padding:10px 6px;border:0;background:transparent;color:${t.muted};font:inherit;font-size:14px;font-weight:600;cursor:pointer;border-bottom:3px solid transparent;}
.ce-tab[aria-selected="true"]{color:${t.accent};border-bottom-color:${t.accent};}
.ce-pane[hidden]{display:none;}
.ce-empty{color:${t.muted};text-align:center;padding:28px 0;font-size:14px;}
.ce-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:4px;}
.ce-tile{
  position:relative;aspect-ratio:1;border:0;padding:0;border-radius:6px;overflow:hidden;cursor:pointer;
  background:${t.media};color:${t.text};display:grid;place-items:center;
}
.ce-tile img{width:100%;height:100%;object-fit:cover;display:block;}
.ce-tile-video{grid-template-rows:1fr auto;padding:8px;gap:4px;}
.ce-tile-play{font-size:28px;color:${t.accent};}
.ce-tile-name{font-size:11px;color:${t.muted};word-break:break-all;line-height:1.3;max-height:2.6em;overflow:hidden;}
.ce-list-item{display:flex;align-items:center;gap:4px;}
.ce-list-main{
  flex:1;min-width:0;display:flex;align-items:center;gap:12px;padding:10px;border:0;border-radius:10px;
  background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;
}
.ce-list-icon{font-size:22px;flex-shrink:0;}
.ce-list-text{display:flex;flex-direction:column;min-width:0;}
.ce-list-title{font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ce-list-sub{font-size:12px;color:${t.muted};}
/* ── Photos full screen ── */
.ce-zoomable{cursor:zoom-in;}
.ce-lightbox{
  --ce-lb-fade:1;position:fixed;inset:0;z-index:60;isolation:isolate;
  color:#fff;display:flex;flex-direction:column;user-select:none;-webkit-user-select:none;
}
.ce-lightbox::before{content:"";position:absolute;inset:0;z-index:-1;background:#000;opacity:var(--ce-lb-fade);}
.ce-lightbox[hidden]{display:none;}
.ce-lb-top{display:flex;align-items:center;gap:4px;padding:8px 8px 8px 16px;background:linear-gradient(rgba(0,0,0,.55),transparent);position:relative;z-index:2;}
.ce-lightbox .ce-icon-btn{color:#fff;}
.ce-lightbox .ce-icon-btn:hover{background:rgba(255,255,255,.12);}
.ce-lb-info{flex:1;min-width:0;}
.ce-lb-who{font-weight:600;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ce-lb-when{font-size:12px;opacity:.75;}
.ce-lb-stage{flex:1;min-height:0;position:relative;display:grid;place-items:center;overflow:hidden;touch-action:none;}
.ce-lb-img{max-width:100%;max-height:100%;object-fit:contain;transform-origin:center center;will-change:transform;}
.ce-lightbox.zoomed .ce-lb-stage{cursor:grab;}
.ce-lb-nav{
  position:absolute;top:50%;transform:translateY(-50%);z-index:2;width:44px;height:64px;border:0;border-radius:10px;
  background:rgba(0,0,0,.35);color:#fff;font-size:34px;line-height:1;cursor:pointer;
}
.ce-lb-nav.prev{left:8px;}
.ce-lb-nav.next{right:8px;}
.ce-lb-nav[hidden],.ce-lightbox.zoomed .ce-lb-nav{display:none;}
.ce-lb-count{text-align:center;font-size:12.5px;opacity:.75;padding:8px 0 14px;}
@media (pointer:coarse){.ce-lb-nav{display:none;}}
/* ── Voice notes ── */
.ce-voice{display:flex;align-items:center;gap:10px;margin-top:9px;width:min(340px,100%);}
.ce-voice-play{
  flex-shrink:0;width:42px;height:42px;border-radius:50%;border:0;cursor:pointer;
  background:${t.accent};color:#fff;font-size:15px;line-height:1;display:grid;place-items:center;
}
.ce-voice-track{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;}
.ce-voice-seek{
  --ce-progress:0%;-webkit-appearance:none;appearance:none;width:100%;height:4px;border-radius:2px;margin:8px 0 2px;
  background:linear-gradient(to right,${t.accent} var(--ce-progress),${t.border} var(--ce-progress));cursor:pointer;
}
.ce-voice-seek::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:${t.accent};border:0;}
.ce-voice-seek::-moz-range-thumb{width:14px;height:14px;border-radius:50%;background:${t.accent};border:0;}
.ce-voice-time{font-size:11px;color:${t.muted};font-variant-numeric:tabular-nums;}
.ce-row.sent .ce-voice-time{color:${t.sentMuted};}
.ce-voice-rate{
  flex-shrink:0;min-width:44px;height:28px;padding:0 8px;border-radius:14px;border:0;cursor:pointer;
  background:${t.media};color:inherit;font:inherit;font-size:12.5px;font-weight:700;
}
.ce-voice-error .ce-voice-play{opacity:.4;}
@media (max-width:600px){.ce-bar{margin:-10px -10px 0;}}
@media (max-width:600px){
  .ce-row{max-width:88%;}
  body{padding:10px;}
}
`;
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function pad2(n) {
  return String(n).padStart(2, '0');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function triggerDownload(htmlString, filename) {
  const blob = htmlString instanceof Blob
    ? htmlString
    : new Blob([htmlString], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
