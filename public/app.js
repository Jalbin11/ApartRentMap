// RentMap DFW pilot: hex map + price check + anonymous rent reports.
(() => {
  const PALETTE = ['#fde725', '#a0da39', '#4ac16d', '#1fa187', '#277f8e', '#365c8d', '#46327e'];
  const MIN_CROWD = 5;
  const state = { mode: 'rent', hexes: [], crowd: new Map(), layers: new Map(), breaks: {}, meta: null, marker: null };

  const $ = (s, el = document) => el.querySelector(s);
  const money = (v) => (v == null ? '–' : '$' + Math.round(v).toLocaleString('en-US'));
  const moneyK = (v) => (v == null ? '–' : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${Math.round(v / 1e3)}k` : money(v));
  const bedLabel = (b) => ['Studio', '1BR', '2BR', '3BR', '4BR+'][b];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // --- map ----------------------------------------------------------------------
  const map = L.map('map', { preferCanvas: true, zoomControl: false, attributionControl: true }).setView([32.76, -97.05], 10);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    className: 'basemap',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Census · HUD · Zillow · DCAD · TAD',
  }).addTo(map);
  const renderer = L.canvas({ padding: 0.3, tolerance: 2 });
  window.rentmap = { map };

  function quantileBreaks(values) {
    const a = values.filter((v) => v != null).sort((x, y) => x - y);
    if (!a.length) return [];
    return PALETTE.slice(1).map((_, i) => a[Math.floor(((i + 1) / PALETTE.length) * (a.length - 1))]);
  }
  const colorFor = (v, breaks) => {
    let i = 0;
    while (i < breaks.length && v > breaks[i]) i++;
    return PALETTE[i];
  };
  // ACS margin of error -> 0..1 confidence. MOE at half the estimate or worse = faint.
  const confFromMoe = (v, moe) => (v && moe != null ? Math.max(0.12, Math.min(1, 1 - moe / v / 0.5)) : 0.5);
  const confFromN = (n) => Math.min(1, 0.45 + n / 20);

  function styleFor(h) {
    const crowd = state.mode === 'rent' ? state.crowd.get(h.h3) : null;
    let v, conf;
    if (crowd) [v, conf] = [crowd.median, confFromN(crowd.n)];
    else if (state.mode === 'rent') [v, conf] = [h.rent, confFromMoe(h.rent, h.rentMoe)];
    else [v, conf] = [h.value, confFromMoe(h.value, h.valueMoe)];
    // No estimate (Census suppressed it): leave the hex nearly clear.
    if (v == null) return { stroke: false, fillColor: '#8a8a96', fillOpacity: 0.07 };
    return {
      stroke: Boolean(crowd), color: '#16161a', weight: crowd ? 1.6 : 0,
      fillColor: colorFor(v, state.breaks[crowd ? 'crowd' : state.mode]),
      fillOpacity: 0.1 + 0.62 * conf,
    };
  }

  function draw() {
    state.breaks.rent = quantileBreaks(state.hexes.map((h) => h.rent));
    state.breaks.buy = quantileBreaks(state.hexes.map((h) => h.value));
    state.breaks.crowd = state.breaks.rent;
    for (const h of state.hexes) {
      let layer = state.layers.get(h.h3);
      if (!layer) {
        layer = L.polygon(h3.cellToBoundary(h.h3), { renderer, ...styleFor(h) }).addTo(map);
        layer.on('click', () => openCell(h));
        state.layers.set(h.h3, layer);
      } else layer.setStyle(styleFor(h));
    }
    drawLegend();
  }

  function drawLegend() {
    const rent = state.mode === 'rent';
    const b = state.breaks[state.mode];
    const crowdN = state.crowd.size;
    $('#legend').innerHTML = `
      <div class="ramp">${PALETTE.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
      <div class="ends"><span>${rent ? money(b[0]) : moneyK(b[0])} or less</span><span>${rent ? 'median rent' : 'median home value'}</span><span>${rent ? money(b[b.length - 1]) : moneyK(b[b.length - 1])}+</span></div>
      <div class="src">${rent ? 'Census 2020–24 · by block group, all sizes' : 'Census 2020–24 owner estimates · by block group'} · faded = less certain${rent && crowdN ? ` · outlined = ${MIN_CROWD}+ reports from people here` : ''}</div>
      ${rent ? '' : '<div class="warn">Texas keeps sale prices private, so these aren\'t sale prices. Tap a hex for Zillow and appraisal values.</div>'}`;
  }

  // --- sheet ----------------------------------------------------------------------
  const sheet = $('#sheet');
  const body = $('#sheet-body');
  function setSheet(html) {
    if (typeof html === 'string') body.innerHTML = html;
    else body.replaceChildren(html);
    requestAnimationFrame(syncSheetHeight);
  }
  function syncSheetHeight() {
    const h = sheet.getBoundingClientRect().height;
    document.documentElement.style.setProperty('--sheet-h', `${Math.round(h)}px`);
  }
  window.addEventListener('resize', syncSheetHeight);
  function show(tpl) {
    if (tpl === 'report') {
      const size = map.getSize();
      const sheetH = sheet.getBoundingClientRect().height;
      state.lastCenter = map.containerPointToLatLng([size.x / 2, Math.max(70, (size.y - sheetH) / 2)]);
    }
    $('#crosshair').hidden = tpl !== 'report';
    if (tpl === 'home') state.selected?.remove();
    setSheet($(`#tpl-${tpl}`).content.cloneNode(true));
    if (tpl === 'check') wireCheck();
    if (tpl === 'report') wireReport();
  }
  body.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (go) show(go);
  });

  // --- tap a hex --------------------------------------------------------------------
  function highlight(h) {
    state.selected?.remove();
    state.selected = L.polygon(h3.cellToBoundary(h.h3), { renderer, color: '#16161a', weight: 3, fill: false, interactive: false }).addTo(map);
  }
  // Keep a point visible in the strip of map above the sheet.
  function revealAboveSheet(latlng) {
    requestAnimationFrame(() => {
      const size = map.getSize();
      const sheetH = sheet.getBoundingClientRect().height;
      const target = L.point(size.x / 2, Math.max(70, (size.y - sheetH) / 2));
      const at = map.latLngToContainerPoint(latlng);
      map.panBy(at.subtract(target), { animate: true });
    });
  }
  async function openCell(h) {
    $('#crosshair').hidden = true;
    highlight(h);
    setSheet('<p class="hint">Loading…</p>');
    const r = await fetch(`/api/cell?h3=${h.h3}`).then((x) => x.json()).catch(() => null);
    if (!r || r.error) return setSheet('<p class="err">Couldn\'t load this spot.</p><button class="link" data-go="home">Back</button>');
    const z = r.zip ?? {};
    const safmr = z.safmr;
    const ap = z.appraisal;
    const crowdRows = Object.entries(r.crowd.byBeds).map(([b, c]) => `<dt>${bedLabel(+b)}<span class="tag">${c.n} report${c.n === 1 ? '' : 's'}</span></dt><dd>${c.median != null ? money(c.median) : 'need 3+'}</dd>`).join('');
    const zl = z.zillow ?? {};
    const yoy = (x) => (x?.yoy != null ? ` <span class="tag">${x.yoy > 0 ? '+' : ''}${x.yoy}% in a year</span>` : '');
    const ZILLOW_NOTE = '<p class="fine">Zillow data via <a href="https://www.zillow.com/research/data/" target="_blank" rel="noopener">Zillow Research</a>, ZIP level, smoothed.</p>';
    const providerBlock = (z.providers ?? []).map((pv) => `<h3>${esc(pv.label)} · ZIP · ${esc(pv.month)}</h3><dl>${[0, 1, 2, 3, 4].filter((b) => pv.stats?.beds?.[b]?.median).map((b) => `<dt>${bedLabel(b)}<span class="tag">${pv.stats.beds[b].n ?? '?'} listings</span></dt><dd>${money(pv.stats.beds[b].median)}</dd>`).join('')}</dl>`).join('');
    const rentMarketBlock = zl.zori
      ? `<dl><dt>Zillow typical asking rent<span class="tag">ZORI, all sizes, ${esc(zl.zori.month)}</span></dt><dd>${money(zl.zori.value)}${yoy(zl.zori)}</dd></dl>${ZILLOW_NOTE}`
      : '<p class="fine">No Zillow rent index for this ZIP.</p>';
    const buyMarketBlock = zl.zhvi
      ? `<dl><dt>All homes<span class="tag">ZHVI, ${esc(zl.zhvi.month)}</span></dt><dd>${moneyK(zl.zhvi.all)}${yoy(zl.zhvi)}</dd>
         ${Object.entries(zl.zhvi.beds ?? {}).map(([b, v]) => `<dt>${+b >= 5 ? '5BR+' : bedLabel(+b)}</dt><dd>${moneyK(v)}</dd>`).join('')}</dl>${ZILLOW_NOTE}`
      : '<p class="fine">No Zillow home value index for this ZIP.</p>';
    setSheet(`<div class="cell">
      <h2>${state.mode === 'rent' ? 'Rent here' : 'Home values here'} <span class="badge">ZIP ${esc(z.zip ?? '?')}</span></h2>
      ${state.mode === 'rent' ? `
        <dl>
          <dt>Census median rent<span class="tag">block group, all sizes, 2020–24</span></dt><dd>${money(r.bg.rent)}${r.bg.rentMoe ? ` <span class="tag">±${money(r.bg.rentMoe)}</span>` : ''}</dd>
        </dl>
        <h3>HUD fair market rent · ZIP · FY2026</h3>
        ${safmr ? `<dl>${[0, 1, 2, 3, 4].map((b) => `<dt>${bedLabel(b)}</dt><dd>${money(safmr['b' + b])}</dd>`).join('')}</dl><p class="fine">40th percentile of rents incl. utilities, a floor more than a median.</p>` : '<p class="fine">No HUD figure for this ZIP.</p>'}
        <h3>Asking rents · ZIP</h3>${rentMarketBlock}${providerBlock}
        <h3>From people here <span class="badge">${r.crowd.n}</span></h3>
        ${r.crowd.n ? `<dl>${crowdRows}</dl>` : ''}
        <p class="fine">${r.crowd.n >= MIN_CROWD ? 'This hex shows the crowd median on the map.' : `Shows on the map at ${MIN_CROWD}+ reports. Add yours below.`}</p>
      ` : `
        <dl>
          <dt>Census median home value<span class="tag">owner estimate, block group, 2020–24</span></dt><dd>${moneyK(r.bg.value)}${r.bg.valueMoe ? ` <span class="tag">±${moneyK(r.bg.valueMoe)}</span>` : ''}</dd>
        </dl>
        <h3>Typical home values · ZIP</h3>${buyMarketBlock}
        <h3>Appraised values · ZIP</h3>
        ${ap ? `<dl>
          <dt>Median<span class="tag">${ap.n.toLocaleString()} homes</span></dt><dd>${moneyK(ap.median)}</dd>
          <dt>Middle half</dt><dd>${moneyK(ap.p25)}–${moneyK(ap.p75)}</dd>
          ${ap.psf ? `<dt>Per sq ft</dt><dd>${money(ap.psf)}</dd>` : ''}
          ${Object.entries(ap.beds ?? {}).sort().map(([b, v]) => `<dt>${bedLabel(+b)}<span class="tag">${v.n.toLocaleString()} homes</span></dt><dd>${moneyK(v.median)}</dd>`).join('')}
        </dl><p class="fine">${esc(ap.district)}. Texas doesn't publish sale prices, and appraisals often run below them.</p>` : '<p class="fine">No appraisal roll-up for this ZIP.</p>'}
      `}
      <div class="actions" style="margin-top:14px"><button class="primary" data-go="check">Check a price</button>${state.mode === 'rent' ? '<button class="secondary" data-go="report">Add my rent</button>' : ''}</div>
      <button class="link" data-go="home">Close</button>
    </div>`);
    revealAboveSheet(L.latLng(h3.cellToLatLng(h.h3)));
  }

  // --- check a price -----------------------------------------------------------------
  function wireCheck() {
    const form = $('#check-form');
    const buy = state.mode === 'buy';
    $('[data-price-label]', form).textContent = buy ? 'Price' : 'Monthly rent';
    form.price.placeholder = buy ? '$425,000' : '$1,650';
    form.querySelectorAll('.buy-only').forEach((el) => (el.hidden = !buy));
    form.querySelectorAll('.rent-only').forEach((el) => (el.hidden = buy));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('#check-result');
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      const payload = {
        mode: state.mode,
        input: form.input.value,
        price: Number(form.price.value.replace(/[^0-9.]/g, '')),
        sqft: Number(form.sqft.value.replace(/[^0-9.]/g, '')) || null,
        beds: Number(form.beds.value),
        share: !buy && form.share.checked,
      };
      const r = await fetch('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        .then((x) => x.json()).catch(() => ({ message: 'Network error. Try again.' }));
      btn.disabled = false;
      btn.textContent = 'Check';
      if (!r.verdict) {
        out.innerHTML = `<p class="err">${esc(r.message ?? 'Something went wrong.')}</p>`;
        return syncSheetHeight();
      }
      renderVerdict(out, r);
      if (r.place.lat) {
        state.marker?.remove();
        state.marker = L.circleMarker([r.place.lat, r.place.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#b4372e', fillOpacity: 1 }).addTo(map);
        map.setView([r.place.lat, r.place.lon], Math.max(map.getZoom(), 13), { animate: false });
        revealAboveSheet(L.latLng(r.place.lat, r.place.lon));
      }
      if (r.shared) loadCrowd().then(draw);
    });
  }

  function renderVerdict(out, r) {
    // Low-confidence verdicts say "Looks …" so a thin benchmark doesn't sound certain.
    const soft = r.confidence === 'low';
    const words = { low: soft ? 'Looks low' : 'Low', fair: soft ? 'Looks fair' : 'Fair', high: soft ? 'Looks high' : 'High', unknown: 'Not enough data' };
    const buy = r.mode === 'buy';
    const fmt = buy ? moneyK : money;
    const p = r.primary;
    const why = p
      ? `${fmt(r.price)} vs ${fmt(p.value)}${p.pct != null ? ` · pricier than ${p.pct}% of them` : ''}. Confidence: ${r.confidence}.`
      : 'We have no benchmark for this spot yet.';
    out.innerHTML = `<div class="result">
      <div class="verdict ${r.verdict}">${words[r.verdict]}${r.verdict !== 'unknown' ? ` for ${bedLabel(r.beds)} ${r.place.grain === 'zip' ? 'in this ZIP' : 'here'}` : ''}</div>
      <p class="why">${why}</p>
      <ul>
        ${p ? `<li><span>${esc(p.label)}</span><b>${fmt(p.value)}</b></li>` : ''}
        ${r.others.map((o) => `<li><span>${esc(o.label)}</span><b>${fmt(o.value)}</b></li>`).join('')}
      </ul>
      <p class="fine">${r.place.matched ? `Matched: ${esc(r.place.matched)}` : r.place.zip ? `Placed by ZIP ${esc(r.place.zip)} only` : ''}${r.shared ? ' · Added to the map, thanks.' : ''}${buy ? ' · Texas doesn\'t publish sale prices; appraisals often run below them.' : ''}</p>
    </div>`;
    syncSheetHeight();
  }

  // --- what do you pay -----------------------------------------------------------------
  function wireReport() {
    const form = $('#report-form');
    // Put whatever was in the middle of the visible map under the crosshair.
    requestAnimationFrame(() => revealAboveSheet(state.lastCenter ?? map.getCenter()));
    $('#locate')?.addEventListener('click', () => {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(
        (pos) => { map.setView([pos.coords.latitude, pos.coords.longitude], 14, { animate: false }); revealAboveSheet(L.latLng(pos.coords.latitude, pos.coords.longitude)); },
        () => { $('#report-result').innerHTML = '<p class="err">Couldn\'t get your location. Move the map instead.</p>'; syncSheetHeight(); },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 }
      );
    });
    const d = new Date();
    form.moveIn.max = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('#report-result');
      const sheetH = sheet.getBoundingClientRect().height;
      const size = map.getSize();
      const ll = map.containerPointToLatLng([size.x / 2, (size.y - sheetH) / 2]);
      const payload = { lat: ll.lat, lon: ll.lng, rent: Number(form.rent.value.replace(/[^0-9.]/g, '')), beds: Number(form.beds.value), moveIn: form.moveIn.value };
      const r = await fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        .then((x) => x.json()).catch(() => ({ message: 'Network error. Try again.' }));
      if (!r.ok) {
        out.innerHTML = `<p class="err">${esc(r.message ?? 'Check the fields and try again.')}</p>`;
        return syncSheetHeight();
      }
      form.reset();
      out.innerHTML = '<p class="ok">Added. Thank you! Hexes show the crowd median once 5 people nearby add theirs.</p>';
      syncSheetHeight();
      loadCrowd().then(draw);
    });
  }

  // --- mode toggle -----------------------------------------------------------------
  document.querySelectorAll('.seg button').forEach((b) =>
    b.addEventListener('click', () => {
      state.mode = b.dataset.mode;
      document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      draw();
      show('home');
    })
  );

  // --- load -----------------------------------------------------------------
  async function loadCrowd() {
    const c = await fetch('/api/crowd').then((x) => x.json()).catch(() => ({ rows: [] }));
    state.crowd = new Map(c.rows.map(([h, n, median]) => [h, { n, median }]));
  }
  async function init() {
    show('home');
    const [hx, meta] = await Promise.all([
      fetch('/api/hexes').then((x) => x.json()),
      fetch('/api/meta').then((x) => x.json()).catch(() => null),
      loadCrowd(),
    ]);
    state.meta = meta;
    state.hexes = hx.rows.map(([h3id, rent, rentMoe, value, valueMoe]) => ({ h3: h3id, rent, rentMoe, value, valueMoe }));
    draw();
  }
  init().catch((e) => {
    console.error(e);
    setSheet('<p class="err">Couldn\'t load the map data. Pull to refresh.</p>');
  });
})();
