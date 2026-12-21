// Phase 5 browser checks: the interactive features inside an exported .html
// (export-runtime.js): search, floating date and jump to date, full-screen
// photos with touch gestures, the media gallery and the voice note player.
// Each export is opened from disk, alone (as a phone opens it), with no
// network: nothing may be fetched.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8765";
const OUT = new URL("./out/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : ""}`); };

const { page, close } = await launch({ port: 9337, shots: join(OUT, "shots") });

// ── Making exports ──────────────────────────────────────────────────────────
async function exportFrom(viewer, fixture, buttonId) {
    const ig = viewer === "instagram";
    await page.goto(`${BASE}/public/${ig ? "instagram-viewer" : "viewer"}.html`);
    await page.loadFixture(ig ? "ig-file-input" : "file-input", ig ? "ig-load-btn" : "load-chat", fixture);
    if (ig) {
        await page.waitFor(`document.querySelectorAll("#ig-thread-list [data-thread-idx]").length > 0`, { timeout: 60000 });
        const threads = await page.eval(`document.querySelectorAll("#ig-thread-list [data-thread-idx]").length`);
        let open = false;
        for (let i = 0; i < threads && !open; i++) {
            await page.eval(`document.querySelectorAll("#ig-thread-list [data-thread-idx]")[${i}].click()`);
            await sleep(900);
            open = await page.eval(`/media/.test(document.getElementById("ig-header-meta").textContent)`);
            if (!open) { await page.eval(`document.getElementById("ig-change-thread")?.click()`); await sleep(400); }
        }
    } else {
        await page.waitFor(`/messages/.test(document.getElementById("header-meta").textContent)`, { timeout: 60000 });
    }
    await sleep(600);
    await page.eval(`(() => { window.__d = []; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith("blob:")) { window.__d.push(this.href); return; } return o.call(this); }; return 1; })()`);
    await page.click(ig ? "#ig-menu-toggle" : "#menu-toggle");
    await sleep(250);
    await page.eval(`document.getElementById(${JSON.stringify(buttonId)}).click()`);
    await page.waitFor(`window.__d.length > 0`, { timeout: 120000 });
    const b64 = await page.eval(`(async () => { const u8 = new Uint8Array(await (await fetch(window.__d[0])).arrayBuffer()); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); })()`);
    return Buffer.from(b64, "base64");
}
function writeAlone(folder, bytes, name = "index.html") {
    const dir = join(OUT, folder);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
}

// ── Devices and touch ───────────────────────────────────────────────────────
async function asPhone() {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 412, height: 860, deviceScaleFactor: 2, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function asDesktop() {
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
}
const touch = (type, points) => page.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
async function swipe(x0, y0, x1, y1, steps = 8) {
    await touch("touchStart", [[x0, y0]]);
    for (let i = 1; i <= steps; i++) { await touch("touchMove", [[x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]]); await sleep(16); }
    await touch("touchEnd", []);
    await sleep(350);
}
async function tap(x, y) { await touch("touchStart", [[x, y]]); await sleep(30); await touch("touchEnd", []); }
async function pinch(cx, cy, from, to, steps = 10) {
    await touch("touchStart", [[cx - from, cy], [cx + from, cy]]);
    for (let i = 1; i <= steps; i++) { const d = from + (to - from) * i / steps; await touch("touchMove", [[cx - d, cy], [cx + d, cy]]); await sleep(16); }
    await touch("touchEnd", []);
    await sleep(300);
}
const center = (sel) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const scaleOf = () => page.eval(`(() => { const m = /scale\\(([\\d.]+)\\)/.exec(document.querySelector(".ce-lb-img").style.transform); return m ? Number(m[1]) : 1; })()`);
const lbCount = () => page.eval(`document.querySelector(".ce-lb-count").textContent`);
const lbOpen = () => page.eval(`!document.querySelector(".ce-lightbox").hidden`);

async function openFile(path) {
    const before = page.logs.length;
    await page.goto(`file://${path}`);
    await page.waitFor(`document.documentElement.hasAttribute("data-ce-ready")`, { timeout: 15000 }).catch(() => {});
    await sleep(600);
    return () => page.logs.slice(before).filter((l) => l.type === "exception" || l.type === "error");
}
// Search paints matches with the CSS Custom Highlight API: read them there.
const HITS = `(() => { const all = CSS.highlights.get("ce-hit"); const now = CSS.highlights.get("ce-hit-now"); return { all: all ? all.size : 0, texts: all ? [...all].map((r) => r.toString()) : [], now: now ? [...now].map((r) => r.toString()) : [], marks: document.querySelectorAll("mark").length, count: document.querySelector(".ce-search-count").textContent }; })()`;
const nowRect = `(() => { const now = CSS.highlights.get("ce-hit-now"); const r = [...now][0].getBoundingClientRect(); return { top: r.top, bottom: r.bottom, bar: document.querySelector(".ce-bar").getBoundingClientRect().bottom, h: innerHeight }; })()`;
const noNetwork = () => page.eval(`performance.getEntriesByType("resource").filter((e) => /^https?:/.test(e.name)).map((e) => e.name)`);

try {
    // ═══ Make the exports ═════════════════════════════════════════════════════
    await asDesktop();
    const singleHikers = await exportFrom("whatsapp", "WhatsApp Chat with Weekend Hikers.zip", "export-chat-embed-btn");
    const zipHikers = await exportFrom("whatsapp", "WhatsApp Chat with Weekend Hikers.zip", "export-chat-media-btn");
    const plainHikers = await exportFrom("whatsapp", "WhatsApp Chat with Weekend Hikers.zip", "export-chat-btn");
    const singleHebrew = await exportFrom("whatsapp", "WhatsApp Chat with Hebrew Android.zip", "export-chat-embed-btn");
    check("exports: all four files were made", singleHikers.length && zipHikers.length && plainHikers.length && singleHebrew.length);
    const html = singleHikers.toString("utf8");
    check("export: the features are inside the file, one <script>", (html.match(/<script>/g) || []).length === 1 && /chatlumeExportRuntime/.test(html));
    check("export: the script fetches nothing", !/\bfetch\(|XMLHttpRequest|import\(|new Worker|navigator\.sendBeacon/.test(html.slice(html.lastIndexOf("<script>"))));

    // ═══ Phone: single .html, opened alone ════════════════════════════════════
    await asPhone();
    let errors = await openFile(writeAlone("p5-single", singleHikers));
    check("load: the script sits above the messages, so the bar shows before they are read",
        html.indexOf("<script>") > 0 && html.indexOf("<script>") < html.indexOf('<main class="ce-list">'));
    check("load: when ready, 'Loading chat…' is gone and the buttons are live",
        await page.eval(`document.documentElement.hasAttribute("data-ce-ready") && !document.querySelector(".ce-bar-status") && !document.querySelector(".ce-bar").classList.contains("ce-loading")`));
    const lazy = await page.eval(`(() => { const m = [...document.querySelectorAll(".ce-list video, .ce-list audio")]; const far = m.filter((x) => x.getBoundingClientRect().top > innerHeight + 700); return { total: m.length, far: far.length, farLoaded: far.filter((x) => x.readyState > 0 || x.preload !== "none").length }; })()`);
    check("load: videos and voice notes far down the chat are not read yet", lazy.total > 0 && lazy.far > 0 && lazy.farLoaded === 0, JSON.stringify(lazy));
    await page.eval(`document.querySelector(".ce-list video").scrollIntoView({ block: "center" })`);
    await page.waitFor(`document.querySelector(".ce-list video").readyState > 0`, { timeout: 10000 }).catch(() => {});
    check("load: a video near the screen gets its first frame and length",
        await page.eval(`(() => { const v = document.querySelector(".ce-list video"); return v.preload === "metadata" && v.readyState > 0 && v.duration > 0; })()`));
    await page.eval(`window.scrollTo(0, 0)`);
    await sleep(200);
    check("phone: top bar with the chat's name and three actions",
        await page.eval(`document.querySelector(".ce-bar-title").textContent === "Weekend Hikers" && document.querySelectorAll(".ce-bar > .ce-icon-btn").length === 3`));
    await page.screenshot("p5-phone-top");

    // Search
    await page.click('[aria-label="Search in chat"]');
    check("search: the box opens and takes focus", await page.eval(`document.activeElement === document.querySelector(".ce-search-input")`));
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "TRIP"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    let s = await page.eval(HITS);
    check("search: case-insensitive, every match highlighted, one current, page untouched",
        s.all >= 2 && s.now.length === 1 && s.texts.every((t) => t.toLowerCase() === "trip") && s.marks === 0 && /^1 \/ \d+$/.test(s.count), JSON.stringify(s));
    const total = s.all;
    await page.click('[aria-label="Next match"]');
    check("search: next moves to match 2", (await page.eval(HITS)).count === `2 / ${total}`);
    for (let i = 2; i <= total; i++) await page.click('[aria-label="Next match"]');
    check("search: wraps from the last match to the first", (await page.eval(HITS)).count === `1 / ${total}`);
    const nr = await page.eval(nowRect);
    check("search: the current match is scrolled into view", nr.top > nr.bar && nr.bottom < nr.h, JSON.stringify(nr));
    const elementsBefore = await page.eval(`document.querySelectorAll(".ce-list *").length`);
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "<img src=x onerror=alert(1)>"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    s = await page.eval(HITS);
    check("search: a query that looks like HTML is searched as text, nothing added",
        s.all >= 1 && s.texts[0] === "<img src=x onerror=alert(1)>" && await page.eval(`document.querySelectorAll(".ce-list *").length`) === elementsBefore, JSON.stringify(s));
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "zzzz-no-such-text"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    check("search: no results says so", await page.eval(`document.querySelector(".ce-search-count").textContent === "No results"`));
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "alice"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    const textBefore = await page.eval(`document.querySelector(".ce-list").textContent.length`);
    await page.eval(`document.querySelector(".ce-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(200);
    check("search: Esc closes it and removes every mark, text unchanged",
        await page.eval(`!CSS.highlights.has("ce-hit") && !CSS.highlights.has("ce-hit-now") && document.querySelectorAll("mark").length === 0 && document.querySelector(".ce-search").hidden && document.querySelector(".ce-list").textContent.length === ${textBefore}`));

    // Floating date
    await page.eval(`(() => { const d = document.querySelectorAll(".ce-date")[1]; window.scrollTo(0, d.getBoundingClientRect().top + scrollY + 300); })()`);
    await sleep(400);
    let f = await page.eval(`({ shown: document.querySelector(".ce-float-date").classList.contains("show"), text: document.querySelector(".ce-float-date").textContent, want: document.querySelectorAll(".ce-date")[1].textContent })`);
    check("floating date: appears while scrolling, showing the day on screen", f.shown && f.text === f.want, JSON.stringify(f));
    await sleep(1900);
    check("floating date: fades when scrolling stops", await page.eval(`!document.querySelector(".ce-float-date").classList.contains("show")`));

    // Jump to date
    await page.click('[aria-label="Jump to date"]');
    await sleep(300);
    const dsheet = await page.eval(`({ open: !document.querySelector(".ce-date-sheet").hidden, items: document.querySelectorAll(".ce-date-item").length, dates: document.querySelectorAll(".ce-list .ce-date").length, current: document.querySelector(".ce-date-item.current span")?.textContent, want: document.querySelectorAll(".ce-list .ce-date")[1].textContent, barStays: document.querySelector(".ce-bar").getBoundingClientRect().top === 0 })`);
    check("jump to date: lists every day with the current one marked, bar stays", dsheet.open && dsheet.items === dsheet.dates && dsheet.current === dsheet.want && dsheet.barStays, JSON.stringify(dsheet));
    await page.eval(`(() => { const i = document.querySelector(".ce-sheet-filter"); i.value = "17/01"; i.dispatchEvent(new Event("input")); })()`);
    check("jump to date: the filter narrows the list", await page.eval(`[...document.querySelectorAll(".ce-date-item")].filter((b) => !b.hidden).map((b) => b.firstChild.textContent).join() === "17/01/2024"`));
    await page.eval(`[...document.querySelectorAll(".ce-date-item")].find((b) => !b.hidden).click()`);
    await sleep(500);
    const jumped = await page.eval(`(() => { const d = [...document.querySelectorAll(".ce-list .ce-date")].find((x) => x.textContent === "17/01/2024").getBoundingClientRect(); const bar = document.querySelector(".ce-bar").getBoundingClientRect(); return { top: Math.round(d.top), barBottom: Math.round(bar.bottom), closed: document.querySelector(".ce-date-sheet").hidden, focus: document.activeElement?.getAttribute("aria-label") }; })()`);
    check("jump to date: the day lands just under the bar, sheet closes, focus returns", jumped.closed && jumped.top >= jumped.barBottom && jumped.top < jumped.barBottom + 40 && jumped.focus === "Jump to date", JSON.stringify(jumped));

    // Photos full screen, touch
    await page.eval(`document.querySelector("img.ce-media-preview").scrollIntoView({ block: "center" })`);
    await sleep(300);
    const [px, py] = await center("img.ce-media-preview");
    await tap(px, py);
    await sleep(400);
    const photoCount = await page.eval(`document.querySelectorAll(".ce-list img.ce-media-preview").length`);
    check("photo: a tap opens it full screen, 1 of all photos", await lbOpen() && await lbCount() === `1 / ${photoCount}`, await lbCount());
    check("photo: shows who sent it and when", await page.eval(`document.querySelector(".ce-lb-who").textContent.length > 0 && /\\d/.test(document.querySelector(".ce-lb-when").textContent)`));
    check("photo: the image is the embedded one", await page.eval(`document.querySelector(".ce-lb-img").src.startsWith("data:image/") && document.querySelector(".ce-lb-img").complete && document.querySelector(".ce-lb-img").naturalWidth > 0`));
    await page.screenshot("p5-phone-photo");
    await swipe(330, 430, 80, 440);
    check("photo: swipe left shows the next one", await lbCount() === `2 / ${photoCount}`, await lbCount());
    await swipe(80, 430, 330, 440);
    check("photo: swipe right goes back", await lbCount() === `1 / ${photoCount}`, await lbCount());
    const [sx, sy] = await center(".ce-lb-stage");
    await tap(sx, sy); await sleep(80); await tap(sx, sy);
    await sleep(400);
    const zoomed = await scaleOf();
    check("photo: double tap zooms in", zoomed > 2, String(zoomed));
    await swipe(sx, sy, sx - 120, sy);
    check("photo: while zoomed, a drag pans instead of changing photo", await lbCount() === `1 / ${photoCount}` && /translate\(-?\d/.test(await page.eval(`document.querySelector(".ce-lb-img").style.transform`)));
    await tap(sx, sy); await sleep(80); await tap(sx, sy);
    await sleep(400);
    check("photo: double tap again zooms back out", await scaleOf() === 1);
    await pinch(sx, sy, 40, 140);
    const pinched = await scaleOf();
    check("photo: pinch zooms", pinched > 2 && pinched <= 5, String(pinched));
    await pinch(sx, sy, 140, 20);
    check("photo: pinch in returns to fit", await scaleOf() === 1);
    await swipe(sx, sy - 100, sx, sy + 200);
    check("photo: swipe down closes", !(await lbOpen()));
    check("photo: page scroll is unlocked after closing", await page.eval(`!document.documentElement.classList.contains("ce-locked")`));

    // Gallery
    await page.click('[aria-label="Media, links and docs"]');
    await sleep(300);
    const g = await page.eval(`({ tabs: [...document.querySelectorAll(".ce-tab")].map((t) => t.textContent), tiles: document.querySelectorAll(".ce-pane-media .ce-tile").length, media: document.querySelectorAll(".ce-list img.ce-media-preview, .ce-list video.ce-media-preview").length, docs: [...document.querySelectorAll(".ce-pane-docs .ce-list-title")].map((x) => x.textContent), links: document.querySelectorAll(".ce-pane-links .ce-list-item").length })`);
    check("gallery: Media tab holds every photo and video", g.tiles === g.media && g.tabs[0] === `Media (${g.media})`, JSON.stringify(g));
    check("gallery: Docs lists documents and contacts, not a missing photo", g.docs.includes("Trip plan.pdf") && g.docs.includes("Bob Jones.vcf") && !g.docs.some((d) => /\.jpg$/.test(d)), JSON.stringify(g.docs));
    check("gallery: Links lists the chat's links", g.links >= 3, String(g.links));
    await page.screenshot("p5-phone-gallery");
    await page.eval(`document.querySelectorAll(".ce-pane-media .ce-tile")[2].click()`);
    await sleep(400);
    check("gallery: a photo tile opens that photo full screen", await lbOpen() && await lbCount() === `3 / ${photoCount}`, await lbCount());
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(200);
    await page.click('[aria-label="Media, links and docs"]');
    await page.eval(`document.querySelector('.ce-tab[data-tab="docs"]').click()`);
    await page.eval(`document.querySelector(".ce-pane-docs .ce-list-main").click()`);
    await sleep(500);
    check("gallery: a document jumps to its message", await page.eval(`(() => { const row = document.querySelector(".ce-row.ce-flash"); return !!row && /Trip plan\\.pdf/.test(row.textContent); })()`));
    check("gallery: documents download from inside the file", await page.eval(`(() => { document.querySelector('[aria-label="Media, links and docs"]').click(); const a = document.querySelector('.ce-pane-docs a[download]'); const ok = !!a && a.href.startsWith("data:"); document.querySelector('.ce-gallery [aria-label="Close"]').click(); return ok; })()`));

    // Voice notes
    const voices = await page.eval(`document.querySelectorAll(".ce-voice").length`);
    check("voice: every voice note has the WhatsApp-style player, native controls hidden",
        voices > 0 && voices === await page.eval(`document.querySelectorAll(".ce-list audio").length`) && await page.eval(`[...document.querySelectorAll(".ce-list audio")].every((a) => !a.controls && a.hidden)`));
    await page.eval(`document.querySelector(".ce-voice").scrollIntoView({ block: "center" })`);
    await sleep(300);
    await page.eval(`document.querySelectorAll(".ce-voice-play")[0].click()`);
    await sleep(700);
    let v = await page.eval(`(() => { const a = document.querySelectorAll(".ce-voice audio"); return { p0: !a[0].paused, t: a[0].currentTime, label: document.querySelectorAll(".ce-voice-play")[0].getAttribute("aria-label"), time: document.querySelectorAll(".ce-voice-time")[0].textContent }; })()`);
    check("voice: play starts it and the button becomes Pause", v.p0 && v.t > 0 && v.label === "Pause voice note" && /\d:\d\d \/ \d:\d\d/.test(v.time), JSON.stringify(v));
    await page.eval(`document.querySelectorAll(".ce-voice-play")[1].click()`);
    await sleep(400);
    check("voice: starting another pauses the first, as in WhatsApp", await page.eval(`(() => { const a = document.querySelectorAll(".ce-voice audio"); return a[0].paused && !a[1].paused; })()`));
    const rates = [];
    for (let i = 0; i < 3; i++) {
        await page.eval(`document.querySelectorAll(".ce-voice-rate")[1].click()`);
        rates.push(await page.eval(`[document.querySelectorAll(".ce-voice-rate")[0].textContent, document.querySelectorAll(".ce-voice audio")[1].playbackRate, document.querySelectorAll(".ce-voice audio")[0].playbackRate].join("|")`));
    }
    check("voice: speed cycles 1.5× → 2× → 1×, for every voice note", rates.join(",") === "1.5×|1.5|1.5,2×|2|2,1×|1|1", rates.join(","));
    await page.eval(`(() => { const a = document.querySelectorAll(".ce-voice audio")[1]; a.pause(); const s = document.querySelectorAll(".ce-voice-seek")[1]; s.value = "500"; s.dispatchEvent(new Event("input")); s.dispatchEvent(new Event("change")); })()`);
    await sleep(300);
    check("voice: the seek bar moves playback", await page.eval(`(() => { const a = document.querySelectorAll(".ce-voice audio")[1]; return Math.abs(a.currentTime - a.duration / 2) < 0.3; })()`));
    await page.screenshot("p5-phone-voice");

    check("phone: nothing was fetched from the network", (await noNetwork()).length === 0, JSON.stringify(await noNetwork()));
    let errs = errors();
    check("phone: no script errors", errs.length === 0, JSON.stringify(errs.slice(0, 3)));
    check("phone: no alert ran from chat content or search", page.dialogs.length === 0, JSON.stringify(page.dialogs));

    // ═══ Hebrew single .html ══════════════════════════════════════════════════
    errors = await openFile(writeAlone("p5-hebrew", singleHebrew));
    await page.click('[aria-label="Search in chat"]');
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "הים"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    s = await page.eval(HITS);
    check("Hebrew: search finds Hebrew words", s.all >= 1 && s.texts[0] === "הים", JSON.stringify(s));
    check("Hebrew: the search box follows the text direction", await page.eval(`getComputedStyle(document.querySelector(".ce-search-input")).direction === "rtl"`));
    check("Hebrew: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));

    // ═══ Desktop: single .html ════════════════════════════════════════════════
    await asDesktop();
    errors = await openFile(writeAlone("p5-desktop", singleHikers));
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }))`);
    check("desktop: Ctrl+F opens the chat's search", await page.eval(`!document.querySelector(".ce-search").hidden && document.activeElement === document.querySelector(".ce-search-input")`));
    await page.eval(`document.querySelector(".ce-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.eval(`document.querySelector("img.ce-media-preview").scrollIntoView({ block: "center" })`);
    await page.eval(`document.querySelector("img.ce-media-preview").focus()`);
    await page.eval(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(300);
    check("desktop: Enter on a focused photo opens it", await lbOpen());
    check("desktop: arrow buttons are shown", await page.eval(`getComputedStyle(document.querySelector(".ce-lb-nav.next")).display !== "none"`));
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))`);
    check("desktop: → shows the next photo", /^2 \//.test(await lbCount()));
    const [wx, wy] = await center(".ce-lb-stage");
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: wx, y: wy, deltaX: 0, deltaY: -300 });
    await sleep(200);
    check("desktop: the mouse wheel zooms", await scaleOf() > 1);
    await page.screenshot("p5-desktop-photo");
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(200);
    check("desktop: Esc closes the photo and focus returns to it", !(await lbOpen()) && await page.eval(`document.activeElement?.classList.contains("ce-media-preview")`));
    await page.click('[aria-label="Media, links and docs"]');
    await sleep(300);
    await page.screenshot("p5-desktop-gallery");
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    check("desktop: Esc closes the gallery", await page.eval(`document.querySelector(".ce-gallery").hidden`));
    check("desktop: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));

    // ═══ ZIP export, with its folder ══════════════════════════════════════════
    const zipDir = join(OUT, "p5-zip");
    rmSync(zipDir, { recursive: true, force: true });
    mkdirSync(zipDir, { recursive: true });
    writeFileSync(join(zipDir, "export.zip"), zipHikers);
    execFileSync("unzip", ["-q", "-o", join(zipDir, "export.zip"), "-d", zipDir]);
    errors = await openFile(join(zipDir, "index.html"));
    const zipUrl = await page.eval(`location.href`);
    await page.eval(`document.querySelector("img.ce-media-preview").scrollIntoView({ block: "center" })`);
    await page.eval(`document.querySelector("a.ce-media-preview-link").click()`);
    await sleep(400);
    check("ZIP: a photo opens full screen in the page, not in a new tab", await lbOpen() && await page.eval(`location.href`) === zipUrl && await page.eval(`document.querySelector(".ce-lb-img").naturalWidth > 0`));
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.eval(`document.querySelector(".ce-voice-play").click()`);
    await sleep(500);
    check("ZIP: voice notes play from the attachments folder", await page.eval(`!document.querySelector(".ce-voice audio").paused`));
    check("ZIP: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));

    // ═══ Export without attachments ═══════════════════════════════════════════
    errors = await openFile(writeAlone("p5-plain", plainHikers));
    await page.click('[aria-label="Search in chat"]');
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "Trip plan"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    check("no attachments: search still works (file names too)", (await page.eval(HITS)).all >= 1);
    await page.eval(`document.querySelector(".ce-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.click('[aria-label="Media, links and docs"]');
    check("no attachments: the gallery opens, Media is empty", await page.eval(`document.querySelector(".ce-tab").textContent === "Media (0)" && !document.querySelector(".ce-gallery").hidden`));
    check("no attachments: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));

    // ═══ Instagram export ═════════════════════════════════════════════════════
    const igSingle = await exportFrom("instagram", "instagram-test.zip", "ig-export-chat-embed-btn").catch((e) => { check("Instagram: export made", false, e.message); return null; });
    if (igSingle) {
        errors = await openFile(writeAlone("p5-instagram", igSingle));
        check("Instagram: the top bar and features load", await page.eval(`!!document.querySelector(".ce-bar") && document.body.classList.contains("ig")`));
        check("Instagram: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));
    }

    // ═══ Older browsers: no CSS highlight support ══════════════════════════════
    const hide = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "try { delete window.Highlight; Object.defineProperty(CSS, 'highlights', { value: undefined }); } catch (e) {}" });
    errors = await openFile(writeAlone("p5-fallback", singleHikers));
    await page.click('[aria-label="Search in chat"]');
    await page.eval(`(() => { const i = document.querySelector(".ce-search-input"); i.value = "trip"; i.dispatchEvent(new Event("input")); })()`);
    await sleep(500);
    const fb1 = await page.eval(`({ marks: [...document.querySelectorAll("mark.ce-hit-now")].map((m) => m.textContent), count: document.querySelector(".ce-search-count").textContent })`);
    await page.click('[aria-label="Next match"]');
    const fb2 = await page.eval(`({ marks: [...document.querySelectorAll("mark.ce-hit-now")].map((m) => m.textContent), count: document.querySelector(".ce-search-count").textContent })`);
    check("older browsers: the current match is marked, one at a time", fb1.marks.join() === "trip" && fb2.marks.length === 1 && /^2 \//.test(fb2.count) && /^1 \//.test(fb1.count), JSON.stringify([fb1, fb2]));
    await page.eval(`document.querySelector(".ce-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    check("older browsers: closing search leaves the text exactly as it was", await page.eval(`document.querySelectorAll("mark").length === 0 && /Plan: https:\\/\\/example\\.com\\/trip\\?id=42/.test(document.querySelector(".ce-list").textContent)`));
    check("older browsers: no script errors", errors().length === 0, JSON.stringify(errors().slice(0, 3)));
    await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: hide.identifier });

    // ═══ JavaScript off ═══════════════════════════════════════════════════════
    await page.send("Emulation.setScriptExecutionDisabled", { value: true });
    await page.goto(`file://${writeAlone("p5-nojs", singleHikers)}`);
    await sleep(600);
    await page.send("Emulation.setScriptExecutionDisabled", { value: false });
    const nojs = await page.eval(`({ rows: document.querySelectorAll(".ce-row").length, bar: !!document.querySelector(".ce-bar"), controls: [...document.querySelectorAll("audio")].every((a) => a.controls) })`);
    check("JavaScript off: the whole chat still shows, with the browser's own players", nojs.rows > 10 && !nojs.bar && nojs.controls, JSON.stringify(nojs));
} catch (error) {
    check("suite ran to completion", false, error.stack || String(error));
} finally {
    await close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
