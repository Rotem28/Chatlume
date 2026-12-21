# Changelog

All notable changes to ChatLume. Versions match the `?v=` release token (see `scripts/bump-version.mjs`).

## 1.10.5

### Fixed
- **Exported chats with many attachments were slow to start and froze on every tap.** Measured on a 163 MB single `.html` (5,040 messages, 296 photos, 58 voice notes, 12 videos) at phone speed:
  - The top bar appeared only after the whole file had been read (21 s): the script sat after the messages. It now sits above them, so the bar shows at once (0.3 s) with "Loading chat…"; a button tapped meanwhile runs as soon as the chat is ready.
  - Every video and voice note in the file was read as it opened (freezes of up to 3 s). Players inside the file now start with `preload="none"` and load as they come near the screen.
  - Each tap froze the page for 0.1–0.15 s while the browser re-checked 5,000 rows for visibility. Messages are now grouped by day (`<section class="ce-day">`), so it tracks about 120 blocks: taps take 0.02–0.05 s, a jump to the middle of the chat 0.03 s, and the file finishes loading in 8 s instead of 21.
  - The date list and the media gallery are built the first time they are opened, and every photo shares one tap listener.

### Tests
- e2e phase 5: the script comes before the messages, "Loading chat…" clears when ready, far-away videos and voice notes are not read, a nearby video gets its first frame and length.
- `tests/export.test.mjs`: script position, `preload="none"` for embedded players.

## 1.10.4

### Added
- **Exported chats are interactive**, offline. Every `.html` export (without attachments, the `.zip`'s `index.html`, and the single `.html`) now carries a small script, `js/export-runtime.js`, copied into the file so nothing is fetched:
  - **Top bar** with the chat's name, search, jump to date, and media.
  - **Search** (also Ctrl+F or /): every match highlighted, a counter, previous / next, Enter and Shift+Enter, Esc to close. Case-insensitive, Hebrew included; it starts from where you are reading. Matches are painted with the CSS Custom Highlight API, so the page itself is never changed and a search in a 30,000-message chat takes a fraction of a second on a phone; browsers without that API mark the current match only.
  - **Floating date** while scrolling, as in WhatsApp; tap it, or the calendar button, for **Jump to date**: every day with its message count, the current day marked, and a filter.
  - **Photos full screen**: tap a photo (or press Enter on it); pinch or double-tap to zoom, drag to pan, swipe for the next or previous one, swipe down or Esc to close, ←/→ and the mouse wheel on a computer. Shows who sent it and when, with "Show in chat" and Save.
  - **Media, links and docs**: a grid of every photo and video, a list of documents and contacts (with download), and a list of links; each jumps to its message.
  - **Voice notes** in WhatsApp's style: a round play button, a seek bar, the time, and 1× / 1.5× / 2× for all of them; starting one pauses the others.
  - **Smart loading**: rows off screen aren't painted (`content-visibility`) and photos load as they come into view, so a long chat opens and scrolls quickly on a phone.
- With JavaScript off, an export still shows the whole chat as before, with the browser's own players.
- Attachment cards in an export say what they are (`data-kind`), so a photo missing from the export isn't listed as a document.

### Tests
- e2e phase 5: each export opened from disk, alone, on a phone with real touch gestures (swipe, double tap, pinch) and on a computer (keyboard, mouse wheel), in Hebrew, without highlight support, with JavaScript off, and from the Instagram viewer; nothing is fetched, no script errors, nothing in a chat or a search can run.
- `tests/export.test.mjs`: one inline script, message text can't open or close one, the script loads nothing, attachment kinds.

## 1.10.3

### Added
- **Export with attachments (single .html)**, a third choice in the chat menu of both viewers. Every attachment (photos, stickers, video, voice notes and documents) is embedded in the one file as a `data:` URL, so it opens on its own. The `.zip` export's `index.html` shows broken images on Android: phone browsers open a downloaded file through a `content://` address and can't reach the `attachments` folder beside it. Each attachment is written once (a picture is no longer repeated in a link around it), the file is assembled in parts so no single string holds it, and a damaged attachment is skipped and counted as in the `.zip` export. Videos make the file large; the `.zip` export stays the lighter choice on a computer.

### Tests
- `tests/export.test.mjs`: one copy per attachment, every media kind, a file larger than one encoding chunk byte for byte, unsafe MIME types, look-alike placeholders in message text, damaged attachments.
- e2e phase 4: the single `.html` opened alone in an empty folder (as a phone opens it) shows every photo and plays video and voice notes; the `.zip`'s `index.html` opened the same way shows the broken images it replaces.

## 1.10.2

Photos from localized (Hebrew) WhatsApp exports, offline use after the page has opened, and a text-direction setting. Released under a new `?v=` token so browsers that cached 1.10.1 fetch these files (the service worker serves each `?v=` file cache-first).

### Added
- **Text Direction** (Settings › Chat Display): Left (LTR, the default, as before), Right (RTL, for Hebrew and Arabic) or Auto per message. Applied with the `dir` attribute, so punctuation lands on the correct side. In right-to-left bubbles the time sits bottom-left and the sender name aligns right, as in WhatsApp's own RTL layout. The .html and .zip exports follow the setting.

### Fixed
- **Photos in Hebrew and other non-English WhatsApp exports.** Only the English and German attachment markers were recognised, so a photo in a Hebrew export (`IMG-….jpg (הקובץ מצורף)` on Android, `<מצורף: …>` on iOS) showed as its file name instead of the image. The parser now knows the markers of Hebrew, Spanish, Portuguese, French, Italian, Dutch, Russian, Turkish and Arabic exports, with the direction marks WhatsApp puts around names. A marker in any other language counts only when the named file is in the ZIP, so ordinary text such as "report.pdf (page 2)" is never taken for an attachment.
- **Working offline once the page has opened.** The ZIP reader (zip.js 2.25.0) and the Wrapped image generator (html2canvas 1.4.1) were fetched from CDNs at the moment a .zip was opened or Wrapped was downloaded, so losing the connection after opening the viewer broke both. They now ship in `js/vendor/` and load in the background when a viewer starts.

### Tests
- Localized attachment markers (`tests/whatsapp-parser.test.mjs`), the Text Direction setting (`tests/settings.test.mjs`) and its export (`tests/export.test.mjs`).
- e2e phase 4: Hebrew Android and iOS ZIPs with CDNs blocked, opening a ZIP after going fully offline, and each text direction including after a reload.

## 1.10.1

Instagram reactions, and a release-token bump: 1.10.0 had been deployed twice, and the service worker serves each `?v=` file cache-first, so a browser that cached the first 1.10.0 kept those modules. 1.10.1 makes every browser fetch this release's files.

### Added
- **Instagram reactions you can open.** Reactions sit in a compact row of pills under the bubble, one per emoji with a count, most-used first. Tapping a pill (or pressing Enter / Space on it) opens a small list of who reacted, with their emoji; Escape, the close button, a tap outside, scrolling or Tab closes it and focus returns to the pill. A message with many different reactions shows five pills and a "+N" pill that lists everyone. Pills are real buttons (`aria-haspopup="dialog"`, `aria-expanded`, a spoken label such as "❤️ 2 reactions: Bob and Zoë"), 28px+ tall, and never selectable text; they don't compete with the gallery's long-press, which only lives in the gallery.
  - **One emoji, one pill:** ❤, ❤️ and ❤︎ (and the same emoji with zero-width or direction marks) group together and show in colour; skin tones, ZWJ families and flags stay distinct.
  - **One reaction per person**, as on Instagram: if an export lists someone twice, their latest reaction counts. A reaction with no actor shows as "Someone".
  - Emoji and names get the same encoding repair as message text; a non-text value in the field is ignored rather than shown as "[object Object]", and an over-long "emoji" is cut to a few characters. Everything is escaped.
  - **Anonymize:** names in the list, pill labels and exports are the same "Person A" placeholders as the rest of the chat; switching the mode closes an open list.
  - **Exports** (.html and .zip) show the same grouped pills, and tapping them (or Enter) reveals who reacted — a `<details>` list that needs no script.
  - WhatsApp: its chat export contains no reactions, so none are shown; App Info now says so.

### Fixed (found while testing the above)
- The who-reacted list was measured while its open animation was running, so it read slightly small and could spill a few pixels past the right edge of the window.
- Reaction pills tucked under the bubble covered its timestamp; they now sit just below it.

### Tests
- Browser suites now live in the repo: `npm run test:e2e` builds synthetic fixtures (`tests/e2e/fixtures/gen.py`; python3 + ffmpeg, output gitignored), serves the checkout on 127.0.0.1 and drives headless Chrome through Anonymize (phase 1), the gallery (phase 2) and reactions (phase 3): touch, mouse and keyboard, both viewers, phone layout, light and dark, injection, both exports and a 50,000-message thread with reactions.
- `tests/reactions.test.mjs`: grouping keys (variation selectors, invisible marks, skin tones, ZWJ, flags, keycaps, NFC, non-strings), display form and length cap, one-per-person with timestamps, missing actors, many kinds, 100,000 reactions, labels, parser repair of emoji and names, and the export (grouping, who reacted, injection, Anonymize).

## 1.10.0

### Added
- **Media, links and docs** in both viewers (chat menu). A panel over the chat with tabs built only from messages already parsed — nothing is re-read from the export:
  - **Media** (photos and videos) in a grid. Tap opens a lightbox with previous / next buttons, ←/→ (Home/End) keys and swipe; Tab stays inside it and focus returns to the tile of the photo last shown.
  - **Links** (WhatsApp) open in a new tab (`rel="noopener noreferrer"`). Instagram has no Links tab: nearly every Instagram link is a shared reel or post, which would bury everything else, so those stay in the chat.
  - **Docs**: documents, contact cards and archives open in the viewer; voice notes and other audio play and pause inline, one at a time, with progress.
  - **Jump to message**: long-press (about 400ms; moving the finger cancels it, so scrolling never triggers it), right-click, or the Menu key / Shift+F10 opens a small menu. It closes the gallery, scrolls the chat to the message, briefly highlights it and moves focus to it.
  - The browser's own text selection, callout, link preview, context menu and drag ghost are suppressed on gallery items; scrolling and pinch-zoom still work.
  - Clear empty states: a WhatsApp `.txt` export explains that it was exported without media ("&lt;Media omitted&gt;") and links to the export guide; missing files are counted ("1 photo or video mentioned in the chat isn't in this export").
  - Accessible: proper `tablist` / `tab` / `tabpanel` roles with arrow-key navigation, the hidden chat is `inert` while the panel is open, Escape and Back close the topmost layer (menu → lightbox → gallery), and focus returns to where it came from.
  - Fast on huge chats: lists render 40–60 items a page and load more as you scroll; thumbnails decode only near the viewport and are released when they scroll far away; every blob URL the gallery uses is pinned while shown and revoked after (checked on 60,000-message WhatsApp and 50,000-message Instagram chats).
  - Respects Anonymize mode and the sender filter, and repaints in place when either changes.
- **Instagram reel and post cards.** A shared reel, post, IGTV video or story now shows as a cover card (kind, owner handle, caption, "Open on Instagram") instead of a bare link. The export contains no thumbnails, and fetching one from Instagram would send the chat's links off the device, so the cover is drawn locally.

### Fixed
- **Instagram voice notes were shown as videos.** They are `.mp4` files listed under `audio_files`; classification used only the extension. The message structure now wins (in the chat, the gallery, the media viewer and the HTML export), and WhatsApp's own audio names (`PTT-…`, `AUD-…`, iOS `…-AUDIO-…`) stay audio even in an `.mp4` / `.3gp` / `.webm` container. `.opus`, `.ogg` and `.m4a` voice notes were already audio and are now covered by tests.
- **Anonymize: a name inside a link broke the link.** Masking the whole message rewrote `https://example.com/u/Alice%20Smith` into `…/u/Person A`, and the link ended at the space. Links now keep their original target untouched; only the visible text is masked (percent-escapes and `_`-joined words are recognised). The Instagram shared-post link that 1.9.0 showed as plain text when masked is a working link again. The HTML export is unchanged: a link whose URL contains a hidden name is still written as text there, so a file meant for sharing never carries it.
- Lightbox opened from the chat now moves focus into the dialog and back out when closed.

### Tests
- `tests/gallery.test.mjs`: voice-note classification (Instagram `audio_files`, WhatsApp `PTT`/`AUD`/iOS names, `.opus`/`.ogg`/`.m4a`/`.mp4`), share-link kinds (with look-alike hosts), the gallery model (tabs, newest-first order, omitted/missing counts, link extraction and de-duplication, malformed input, 60,000 messages under 500ms), and masked links (href byte-identical, visible text masked, RTL names, injection attempts, identical output to the normal linkifier when nothing is masked, linear time on pathological input).

## 1.9.0

### Added
- **Anonymize mode** in both viewers (header menu → *Anonymize names*). Replaces every participant with a consistent placeholder ("Person A", "Person B", …) and masks phone numbers, email addresses and @handles in message text.
  - Covers bubbles, system lines and group events (people added, removed, left, security-code notices), Instagram reaction actors, attachment names, the sender filter, the "You in this chat" select, analytics, Wrapped, saved-chat lists, the Instagram conversation picker, search and both HTML exports (`.html` and `.zip`, including attachment file names inside the ZIP and the download file name).
  - A banner shows while it is on, with a one-tap *Show names*. Switching is instant and fully reversible, with no reload; the choice lasts for the browser session, so a reload (or Persistent Storage reopening the last chat) stays anonymized.
  - Phone-number participants keep their alias wherever their number appears, including `@mentions`; a first or last name two people share becomes `[name]`; a group's name becomes `[group name]`; a participant literally called "Person B" never collides with an alias.
  - Matching is deliberately conservative: full names match in any case, single name parts only as written, so ordinary words ("will", "grace") are left alone. The banner asks you to review before sharing.

### Fixed (found while building and auditing the above)
- Search now matches what is on screen, so in Anonymize mode a hidden name can't be found (or probed for) by searching it, and "Person A" finds Person A's messages.
- An Instagram shared-post link whose URL had to be masked is shown as text instead of a broken link that could carry a name.
- Sender-filter checkboxes and the identity select no longer hold real names in their `value` attributes while anonymized.
- The media viewer, download links and "can't preview" cards use the displayed (masked) attachment name.
- WhatsApp's own generated attachment names (`IMG-20240101-WA0001.jpg`) are never mistaken for phone numbers.

### Tests
- `tests/anonymize.test.mjs`: aliases, collisions, case rules, emails/phones/handles, dates and counters that must not be masked, RTL/emoji names, HTML and regex metacharacters in names, pathological inputs (linear time), group-event name extraction, and end-to-end checks that run the real WhatsApp and Instagram parsers and the real HTML export with Anonymize on and assert no original name, number or email survives.
