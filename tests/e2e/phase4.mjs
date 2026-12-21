// Phase 4 browser checks: localized (Hebrew) ZIP exports show their photos,
// and the ZIP reader loads with every outside host unreachable.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8765";
const PORT = 9336;
const OUT = new URL("./out/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : ""}`); };

const { page, close } = await launch({ port: PORT, shots: join(OUT, "shots") });

// Offline: every outside host the pages mention fails, as with no connection.
await page.send("Network.enable");
await page.send("Network.setBlockedURLs", { urls: ["*://cdn.jsdelivr.net/*", "*://cdnjs.cloudflare.com/*", "*://fonts.googleapis.com/*", "*://fonts.gstatic.com/*", "*://umami.parassharma.in/*"] });

async function loadZip(name) {
    await page.goto(`${BASE}/public/viewer.html`);
    await page.loadFixture("file-input", "load-chat", name);
    await page.waitFor(`/messages/.test(document.getElementById("header-meta").textContent)`);
    await sleep(800);
    // Bring every image into view so the lazy loader decodes it.
    for (let i = 0; i < 4; i++) {
        await page.eval(`document.querySelectorAll("#viewport img[data-media-id]").forEach((img) => img.scrollIntoView({ block: "center" }))`);
        await sleep(400);
    }
}

const imageState = () => page.eval(`(() => {
    const imgs = [...document.querySelectorAll("#viewport img[data-media-id]")];
    return {
        images: imgs.length,
        decoded: imgs.filter((img) => img.src.startsWith("blob:") && img.complete && img.naturalWidth > 0).length,
        missing: document.querySelectorAll("#viewport .media-missing").length,
        rawNames: /\\(\\u05d4\\u05e7\\u05d5\\u05d1\\u05e5 \\u05de\\u05e6\\u05d5\\u05e8\\u05e3\\)|<\\u05de\\u05e6\\u05d5\\u05e8\\u05e3:/.test(document.getElementById("viewport").textContent)
    };
})()`);

try {
    await loadZip("WhatsApp Chat with Hebrew Android.zip");
    let s = await imageState();
    check("HE Android: both photos render as images", s.images === 2, JSON.stringify(s));
    check("HE Android: photos decode from the ZIP with no network", s.decoded === 2, JSON.stringify(s));
    check("HE Android: no missing-attachment cards", s.missing === 0, JSON.stringify(s));
    check("HE Android: the raw “(הקובץ מצורף)” text is gone", !s.rawNames);
    check("HE Android: the caption on the next line stays", await page.eval(`document.getElementById("viewport").textContent.includes("\\u05ea\\u05e8\\u05d0\\u05d5 \\u05d0\\u05ea \\u05d4\\u05e0\\u05d5\\u05e3")`));
    await page.screenshot("phase4-hebrew-android");

    await loadZip("WhatsApp Chat - Hebrew iOS.zip");
    s = await imageState();
    check("HE iOS: both photos render as images", s.images === 2, JSON.stringify(s));
    check("HE iOS: photos decode from the ZIP with no network", s.decoded === 2, JSON.stringify(s));
    check("HE iOS: no missing-attachment cards", s.missing === 0, JSON.stringify(s));
    check("HE iOS: the raw “<מצורף: …>” text is gone", !s.rawNames);
    await page.screenshot("phase4-hebrew-ios");

    const errors = page.logs.filter((l) => l.type === "exception" || /ZIP reader couldn't be loaded/.test(l.text));
    check("no ZIP-loader errors or exceptions", errors.length === 0, JSON.stringify(errors.slice(0, 3)));

    // ═══ Settings › Text Direction ═══════════════════════════════════════════
    await loadZip("WhatsApp Chat with Hebrew Android.zip");
    const setDirection = async (value) => {
        await page.eval(`(() => { const s = document.getElementById("setting-text-direction"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        await sleep(500);
    };
    const layout = () => page.eval(`(() => {
        const texts = [...document.querySelectorAll("#viewport .msg-text.has-meta")];
        const last = texts[texts.length - 1];
        const bubble = last.closest(".bubble").getBoundingClientRect();
        const meta = last.closest(".bubble").querySelector(".meta").getBoundingClientRect();
        return {
            dirs: [...new Set(texts.map((t) => t.getAttribute("dir")))],
            align: getComputedStyle(last).direction,
            metaSide: meta.left - bubble.left < bubble.right - meta.right ? "left" : "right"
        };
    })()`);
    check("direction: the setting is in the Settings drawer, Left by default",
        await page.eval(`document.getElementById("setting-text-direction")?.value`) === "ltr");
    let d = await layout();
    check("direction: Left → dir=ltr, time on the right", d.dirs.join() === "ltr" && d.align === "ltr" && d.metaSide === "right", JSON.stringify(d));
    await setDirection("rtl");
    d = await layout();
    check("direction: Right → dir=rtl, time moves to the left", d.dirs.join() === "rtl" && d.align === "rtl" && d.metaSide === "left", JSON.stringify(d));
    await setDirection("auto");
    d = await layout();
    check("direction: Auto → Hebrew text resolves right-to-left", d.dirs.join() === "auto" && d.align === "rtl" && d.metaSide === "left", JSON.stringify(d));
    await setDirection("rtl");
    await loadZip("WhatsApp Chat with Hebrew Android.zip");
    d = await layout();
    check("direction: the choice is kept after a reload",
        await page.eval(`document.getElementById("setting-text-direction").value`) === "rtl" && d.dirs.join() === "rtl", JSON.stringify(d));
    await page.screenshot("phase4-text-direction-rtl");
    await setDirection("ltr");

    // ═══ Export with attachments (single .html) ══════════════════════════════
    // Android browsers open a downloaded .html through a content:// URI and
    // can't see the folder around it. Each export is therefore opened ALONE,
    // in an empty folder, to stand in for a phone.
    await loadZip("WhatsApp Chat with Weekend Hikers.zip");
    await page.eval(`(() => {
        window.__downloads = [];
        const original = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
            if (this.download && this.href.startsWith("blob:")) { window.__downloads.push({ href: this.href, name: this.download }); return; }
            return original.call(this);
        };
        return true;
    })()`);
    const download = async (buttonId) => {
        const before = await page.eval(`window.__downloads.length`);
        await page.click("#menu-toggle");
        await sleep(200);
        check(`export: the menu has ${buttonId}`, await page.eval(`!!document.getElementById(${JSON.stringify(buttonId)})`));
        await page.click(`#${buttonId}`);
        await page.waitFor(`window.__downloads.length > ${before}`, { timeout: 120000 });
        return page.eval(`(async () => {
            const d = window.__downloads.at(-1);
            const bytes = new Uint8Array(await (await fetch(d.href)).arrayBuffer());
            let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return { name: d.name, base64: btoa(bin) };
        })()`);
    };
    const openAlone = async (folder, html) => {
        const dir = join(OUT, folder);
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "index.html"), html);
        await page.goto(`file://${join(dir, "index.html")}`);
        await sleep(1500);
        return page.eval(`(async () => {
            const imgs = [...document.querySelectorAll("img.ce-media-preview")];
            // Photos load lazily, as they come on screen: scroll to each.
            for (const img of imgs) {
                img.scrollIntoView({ block: "center" });
                await new Promise((r) => (img.complete ? r() : (img.addEventListener("load", r, { once: true }), img.addEventListener("error", r, { once: true }), setTimeout(r, 3000))));
            }
            const players = [...document.querySelectorAll("video.ce-media-preview, audio.ce-media-audio")];
            await Promise.all(players.map((p) => p.readyState >= 1 ? 0 : new Promise((r) => { p.addEventListener("loadedmetadata", r, { once: true }); p.addEventListener("error", r, { once: true }); p.querySelector("source")?.addEventListener("error", r, { once: true }); setTimeout(r, 4000); p.load(); })));
            return {
                images: imgs.length,
                imagesShown: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
                players: players.length,
                playersReady: players.filter((p) => p.readyState >= 1 && p.duration > 0).length,
                downloads: [...document.querySelectorAll("a.ce-media-download")].map((a) => a.href.slice(0, 5)),
                notice: document.querySelector(".ce-notice")?.textContent || ""
            };
        })()`);
    };

    const single = await download("export-chat-embed-btn");
    check("single .html: downloads as one .html file", /\.html$/.test(single.name), single.name);
    const singleHtml = Buffer.from(single.base64, "base64").toString("utf8");
    check("single .html: refers to no outside file", !/(src|href)="attachments\//.test(singleHtml));
    let alone = await openAlone("embed-alone", singleHtml);
    check("single .html opened alone: every photo and sticker shows", alone.images > 0 && alone.imagesShown === alone.images, JSON.stringify(alone));
    check("single .html opened alone: video and voice notes are playable", alone.players > 0 && alone.playersReady === alone.players, JSON.stringify(alone));
    check("single .html opened alone: documents download from the file itself", alone.downloads.length > 0 && alone.downloads.every((h) => h === "data:"), JSON.stringify(alone.downloads));
    check("single .html: says the attachments are inside it", /embedded in this file/.test(alone.notice), alone.notice);
    await page.screenshot("phase4-single-html-alone");

    // The ZIP's index.html opened the same way shows what a phone saw.
    await loadZip("WhatsApp Chat with Weekend Hikers.zip");
    await page.eval(`(() => { window.__downloads = []; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith("blob:")) { window.__downloads.push({ href: this.href, name: this.download }); return; } return o.call(this); }; return true; })()`);
    const zipped = await download("export-chat-media-btn");
    const zipPath = join(OUT, "zip-export.zip");
    writeFileSync(zipPath, Buffer.from(zipped.base64, "base64"));
    const zipIndex = execFileSync("unzip", ["-p", zipPath, "index.html"]).toString();
    alone = await openAlone("zip-index-alone", zipIndex);
    check("ZIP's index.html opened without its folder: photos break (the phone problem)", alone.images > 0 && alone.imagesShown === 0, JSON.stringify(alone));

    // ═══ Connection lost after the page opened ═══════════════════════════════
    // Open the viewer online, then cut every connection — the site's own server
    // included — and only then open a .zip and ask for the Wrapped image.
    const fixtureName = "WhatsApp Chat with Hebrew Android.zip";
    await page.goto(`${BASE}/public/viewer.html?fresh=1`);
    await page.waitFor(`typeof html2canvas !== "undefined"`);
    await sleep(500);
    await page.eval(`(async () => {
        const blob = await (await fetch("/__fixtures__/" + encodeURIComponent(${JSON.stringify(fixtureName)}))).blob();
        window.__offlineFixture = new File([blob], ${JSON.stringify(fixtureName)}, { type: blob.type });
        return true;
    })()`);
    await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    // Chrome's own Offline mode (the DevTools "Offline" switch). Blocking
    // URL patterns instead would also block the page's blob: URLs, which a
    // real offline browser serves from memory.
    await page.send("Network.setBypassServiceWorker", { bypass: true });
    check("offline: the site's own server is unreachable", await page.eval(`fetch("/public/viewer.html", { cache: "no-store" }).then(() => false, () => true)`));

    await page.eval(`(() => {
        const dt = new DataTransfer(); dt.items.add(window.__offlineFixture);
        const input = document.getElementById("file-input");
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
    })()`);
    await sleep(100);
    await page.click("#load-chat");
    await page.waitFor(`/messages/.test(document.getElementById("header-meta").textContent)`);
    await sleep(800);
    for (let i = 0; i < 4; i++) {
        await page.eval(`document.querySelectorAll("#viewport img[data-media-id]").forEach((img) => img.scrollIntoView({ block: "center" }))`);
        await sleep(400);
    }
    s = await imageState();
    check("offline: the .zip opens and both photos decode", s.images === 2 && s.decoded === 2 && s.missing === 0, JSON.stringify(s));
    check("offline: the Wrapped image generator is already in the page", await page.eval(`typeof html2canvas === "function"`));
    await page.screenshot("phase4-offline-after-load");

    await page.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
} catch (error) {
    check("suite ran to completion", false, error.stack || String(error));
} finally {
    await close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
