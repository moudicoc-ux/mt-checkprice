/* ModaTrades Check Price — runs fully on the tablet.
   data.enc is PIN-locked (AES-GCM, key from PBKDF2-SHA256), gzip inside. */
(() => {
  const $ = (id) => document.getElementById(id);
  const LS = { pin: "mtcp_pin", blob: "mtcp_blob", stock: "mtcp_showstock", beep: "mtcp_beep" };
  const REFRESH_MS = 30 * 60 * 1000;      // check for new data every 30 min
  const STALE_HOURS = 26;                  // warn if data older than this

  let DB = null;           // {updated, count, items}
  let byCode = new Map(), byBar = new Map(), byStripped = new Map();
  let scanner = null, lastQuery = "";

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
    del: (k) => { try { localStorage.removeItem(k); } catch {} },
  };
  const showStock = () => store.get(LS.stock) !== "0";
  const beepOn = () => store.get(LS.beep) !== "0";

  /* ---------- crypto ---------- */
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function decrypt(blobText, pin) {
    const e = JSON.parse(blobText);
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: b64(e.salt), iterations: e.iter, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(e.iv) }, key, b64(e.data));
    const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
  }

  /* ---------- data ---------- */
  const norm = (s) => String(s || "").toUpperCase().replace(/\s+/g, "");
  const strip0 = (s) => norm(s).replace(/^0+(?=.)/, "");

  function index(db) {
    DB = db; byCode = new Map(); byBar = new Map(); byStripped = new Map();
    for (const it of db.items) {
      it._n = it.n.toUpperCase();
      byCode.set(norm(it.c), it);
      if (!byStripped.has(strip0(it.c))) byStripped.set(strip0(it.c), it);
      for (const b of it.b || []) { const k = norm(b); if (!byBar.has(k)) byBar.set(k, it); }
    }
    $("setUpdated").textContent = db.updated;
    $("setCount").textContent = db.count.toLocaleString();
    renderStatus();
  }

  async function fetchBlob() {
    const r = await fetch("data.enc?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  }

  let offline = false;
  async function loadData(pin, { fromNetwork = true } = {}) {
    let blob = null;
    if (fromNetwork) {
      try { blob = await fetchBlob(); offline = false; } catch { offline = true; }
    }
    if (!blob) blob = store.get(LS.blob);
    if (!blob) throw new Error("nodata");
    const db = await decrypt(blob, pin);   // throws if PIN wrong
    store.set(LS.blob, blob);
    index(db);
    return db;
  }

  function renderStatus() {
    if (!DB) return;
    const el = $("status");
    const age = (Date.now() - new Date(DB.updated.replace(" ", "T")).getTime()) / 36e5;
    el.className = "status" + (age > STALE_HOURS ? " stale" : offline ? " offline" : "");
    el.innerHTML = `<span class="dot"></span> Prices updated ${DB.updated}` +
      (offline ? " · offline (saved copy)" : "") +
      (age > STALE_HOURS ? " · ⚠ data is old" : "");
  }

  /* ---------- search ---------- */
  function find(qRaw) {
    const q = norm(qRaw);
    if (!q) return { list: [] };
    const exact = byCode.get(q) || byBar.get(q) || byStripped.get(strip0(q));
    if (exact) return { one: exact };
    const raw = qRaw.trim().toUpperCase();
    const starts = [], contains = [];
    for (const it of DB.items) {
      const n = it._n;
      if (n.startsWith(raw + " ") || n.startsWith(raw + "-") || norm(n.split(" ")[0]) === q) starts.push(it);
      else if (raw.length >= 2 && n.includes(raw)) contains.push(it);
      else if (q.length >= 4 && (it.b || []).some((b) => norm(b).includes(q))) contains.push(it);
    }
    const rank = (a, b) => (b.s > 0) - (a.s > 0) || a.n.localeCompare(b.n);
    const list = starts.sort(rank).concat(contains.sort(rank)).slice(0, 60);
    if (list.length === 1) return { one: list[0] };
    return { list };
  }

  const money = (v) => "$" + (Math.round(v * 100) / 100).toFixed(v % 1 === 0 ? 0 : 2);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmtQty = (n) => (Math.round(n * 100) / 100).toLocaleString();

  function stockHtml(it) {
    if (!showStock()) {
      return it.s > 0 ? `<div class="stock ok">● Available · متوفّر</div>`
                      : `<div class="stock out">● Out of stock · نفذ</div>`;
    }
    if (it.s <= 0) return `<div class="stock out">● Out of stock · نفذ</div>`;
    const packs = it.k > 1 ? ` · ${fmtQty(Math.floor(it.s / it.k))} ${it.u}` : "";
    const low = it.k > 1 ? it.s < it.k * 2 : it.s < 6;
    return `<div class="stock ${low ? "low" : "ok"}">● In stock: ${fmtQty(it.s)} pcs${packs}</div>`;
  }

  function cardHtml(it, backable) {
    const priced = it.p > 0;
    const unit = it.k > 1 ? `/ ${it.u}` : "/ pc";
    const per = it.k > 1 && priced
      ? `<div class="per">${it.u} = ${it.k} pcs · ${money(it.p / it.k)} per piece</div>` : "";
    return `${backable ? `<button class="back" data-back>‹ Back to results</button>` : ""}
      <div class="card">
        <span class="code">#${esc(it.c)}</span>
        <div class="name">${esc(it.n)}</div>
        ${it.b ? `<div class="bc">Barcode: ${esc(it.b.slice(0, 3).join(" · "))}</div>` : ""}
        <div class="price-box">
          ${priced ? `<div class="price">${money(it.p)}<small>${unit}</small></div>${per}`
                   : `<div class="noprice">No price set · ما في سعر</div>`}
        </div>
        ${stockHtml(it)}
      </div>`;
  }

  function render(qRaw) {
    lastQuery = qRaw;
    const out = $("results");
    if (!qRaw.trim()) { out.innerHTML = `<div class="empty"><b>Scan or type an item</b>امسح الباركود أو اكتب رقم الصنف</div>`; return; }
    const r = find(qRaw);
    if (r.one) { out.innerHTML = cardHtml(r.one, false); return; }
    if (!r.list.length) {
      out.innerHTML = `<div class="empty"><b>Not found · ما لقينا</b>"${esc(qRaw)}" isn't in the system. Check the number and try again.</div>`;
      beep(220, 0.25);
      return;
    }
    out.innerHTML = `<div class="list-h">${r.list.length}${r.list.length === 60 ? "+" : ""} matches — tap one</div>` +
      r.list.map((it, i) => `<div class="li" data-i="${i}">
          <div class="l1"><div class="nm">${esc(it.n)}</div><div class="cd">#${esc(it.c)}</div></div>
          <span class="pill ${it.s > 0 ? "ok" : "out"}">${it.s > 0 ? "In stock" : "Out"}</span>
          <div class="pr">${it.p > 0 ? money(it.p) : "–"}<small> ${it.k > 1 ? it.u : "pc"}</small></div>
        </div>`).join("");
    out.querySelectorAll(".li").forEach((el) => el.onclick = () => {
      out.innerHTML = cardHtml(r.list[+el.dataset.i], true);
      out.querySelector("[data-back]").onclick = () => render(lastQuery);
      window.scrollTo(0, 0);
    });
  }

  /* ---------- beep ---------- */
  let actx;
  function beep(freq = 1400, dur = 0.09) {
    if (!beepOn()) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.15, actx.currentTime);
      o.start(); o.stop(actx.currentTime + dur);
    } catch {}
  }

  /* ---------- camera scanner ---------- */
  async function openScanner() {
    $("camWrap").hidden = false;
    const F = Html5QrcodeSupportedFormats;
    scanner = new Html5Qrcode("reader", {
      formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.QR_CODE],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      verbose: false,
    });
    try {
      await scanner.start({ facingMode: "environment" },
        { fps: 15, qrbox: (w, h) => ({ width: Math.floor(w * 0.85), height: Math.floor(h * 0.45) }) },
        (text) => { beep(); closeScanner(); $("q").value = text; render(text); },
        () => {});
    } catch (e) {
      closeScanner();
      $("results").innerHTML = `<div class="empty"><b>Camera not available</b>Allow camera access for this site in the browser settings, then try again.</div>`;
    }
  }
  async function closeScanner() {
    $("camWrap").hidden = true;
    if (scanner) { try { await scanner.stop(); } catch {} try { scanner.clear(); } catch {} scanner = null; }
  }

  /* ---------- PIN / boot ---------- */
  async function unlock(pin) {
    $("pinMsg").textContent = "Unlocking…";
    try {
      await loadData(pin);
      store.set(LS.pin, pin);
      $("lock").hidden = true; $("main").hidden = false;
      render(""); $("q").focus();
    } catch (e) {
      $("pinMsg").textContent = e.message === "nodata"
        ? "No internet and no saved data yet. Connect to Wi-Fi once."
        : "Wrong PIN · الرمز غلط";
    }
  }

  async function boot() {
    $("optStock").checked = showStock();
    $("optBeep").checked = beepOn();
    const pin = store.get(LS.pin);
    if (pin) {
      // show saved copy instantly, then refresh from network
      try { await loadData(pin, { fromNetwork: false }); $("main").hidden = false; render(""); } catch {}
      try { await loadData(pin); $("main").hidden = false; if (lastQuery) render(lastQuery); else render(""); return; }
      catch (e) { if (DB) return; }
    }
    $("lock").hidden = false; $("pin").focus();
  }

  $("pinBtn").onclick = () => unlock($("pin").value.trim());
  $("pin").onkeydown = (e) => { if (e.key === "Enter") unlock($("pin").value.trim()); };

  $("searchForm").onsubmit = (e) => {
    e.preventDefault();
    render($("q").value);
    $("q").select();                // next scan/typing replaces the text
  };
  $("clearBtn").onclick = () => { $("q").value = ""; render(""); $("q").focus(); };
  $("scanBtn").onclick = openScanner;
  $("camClose").onclick = closeScanner;

  $("gear").onclick = () => { $("sheet").hidden = false; };
  $("sheetClose").onclick = () => { $("sheet").hidden = true; render(lastQuery); };
  $("sheet").onclick = (e) => { if (e.target.id === "sheet") $("sheetClose").onclick(); };
  $("optStock").onchange = (e) => store.set(LS.stock, e.target.checked ? "1" : "0");
  $("optBeep").onchange = (e) => store.set(LS.beep, e.target.checked ? "1" : "0");
  $("refreshBtn").onclick = async () => {
    $("refreshBtn").textContent = "Refreshing…";
    try { await loadData(store.get(LS.pin)); } catch {}
    $("refreshBtn").textContent = offline ? "Offline — kept saved copy" : "✓ Up to date";
    setTimeout(() => ($("refreshBtn").textContent = "↻ Refresh data now"), 2500);
  };
  $("lockBtn").onclick = () => { store.del(LS.pin); location.reload(); };

  setInterval(() => { const p = store.get(LS.pin); if (p && DB) loadData(p).then(() => renderStatus()).catch(() => {}); }, REFRESH_MS);
  setInterval(renderStatus, 60 * 1000);

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  boot();
})();
