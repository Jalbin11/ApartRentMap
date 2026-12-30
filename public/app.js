// RentMap DFW pilot: hex map + price check + anonymous rent reports.
(() => {
  const PALETTE = ['#fde725', '#a0da39', '#4ac16d', '#1fa187', '#277f8e', '#365c8d', '#46327e'];
  const MIN_CROWD = 5;
  // Hex sizes, finest first. Data lives at res 8; coarser levels are roll-ups of it.
  const LEVELS = [
    { res: 8, name: 'Street', area: '0.7 km²', edgeKm: 0.461 },
    { res: 7, name: 'Neighborhood', area: '5 km²', edgeKm: 1.22 },
    { res: 6, name: 'District', area: '36 km²', edgeKm: 3.23 },
    { res: 5, name: 'Region', area: '250 km²', edgeKm: 8.54 },
  ];
  const MIN_HEX_PX = 15; // auto size: finest level whose hexes are at least this wide on screen
  const state = {
    mode: 'rent', hexes: [], crowd: new Map(), breaks: {}, meta: null, marker: null,
    levels: [], level: 0, auto: true, checkPoint: null,
  };

  const $ = (s, el = document) => el.querySelector(s);
  const money = (v) => (v == null ? '–' : '$' + Math.round(v).toLocaleString('en-US'));
  const moneyK = (v) => (v == null ? '–' : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${Math.round(v / 1e3)}k` : money(v));
  const bedLabel = (b) => ['Studio', '1BR', '2BR', '3BR', '4BR+'][b];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const median = (a) => {
    const s = a.filter((v) => v != null).sort((x, y) => x - y);
    if (!s.length) return null;
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const quantile = (s, q) => s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];

  // --- map ----------------------------------------------------------------------
  const map = L.map('map', { preferCanvas: true, zoomControl: false, attributionControl: true }).setView([32.76, -97.05], 10);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    className: 'basemap',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Census · HUD · Zillow · DCAD · TAD',
  }).addTo(map);
  // One pane + canvas per hex size, so switching sizes is a quick cross-fade.
  LEVELS.forEach((lv, i) => {
    const pane = map.createPane(`hex${i}`);
    pane.classList.add('hexpane');
    pane.style.zIndex = 400 + (3 - i);
    lv.renderer = L.canvas({ pane: `hex${i}`, padding: 0.3, tolerance: 2 });
  });
  const topRenderer = L.canvas({ padding: 0.3 });
  window.rentmap = { map, state };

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
  const confFromRel = (rel) => Math.max(0.12, Math.min(1, 1 - rel / 0.5));
  const confFromN = (n) => Math.min(1, 0.45 + n / 20);

  // Roll res-8 hexes up into one level. Medians keep one odd block group from skewing a big hex.
  function buildLevel(i) {
    const { res } = LEVELS[i];
    const groups = new Map();
    for (const h of state.hexes) {
      const id = res === 8 ? h.h3 : h3.cellToParent(h.h3, res);
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { h3: id, level: i, kids: [] }));
      g.kids.push(h);
    }
    const full = 7 ** (8 - res);
    for (const g of groups.values()) {
      for (const [key, moeKey] of [['rent', 'rentMoe'], ['value', 'valueMoe']]) {
        const have = g.kids.filter((k) => k[key] != null);
        g[key] = median(have.map((k) => k[key]));
        // Relative error shrinks with more independent estimates; thin coverage fades the hex.
        const rel = have.length ? have.reduce((s, k) => s + (k[moeKey] ?? k[key] * 0.5) / k[key], 0) / have.length / Math.sqrt(have.length) : 1;
        g[`${key}Conf`] = have.length ? confFromRel(rel) * (0.55 + 0.45 * Math.min(1, have.length / full)) : 0;
      }
    }
    return { groups: [...groups.values()], layers: new Map() };
  }

  function crowdFor(g) {
    if (g.level === 0) return state.crowd.get(g.h3) ?? null;
    let n = 0, sum = 0;
    for (const k of g.kids) {
      const c = state.crowd.get(k.h3);
      if (c) { n += c.n; sum += c.n * c.median; }
    }
    return n >= MIN_CROWD ? { n, median: sum / n } : null;
  }

  function styleFor(g) {
    const crowd = state.mode === 'rent' ? crowdFor(g) : null;
    let v, conf;
    if (crowd) [v, conf] = [crowd.median, confFromN(crowd.n)];
    else if (state.mode === 'rent') [v, conf] = [g.rent, g.rentConf];
    else [v, conf] = [g.value, g.valueConf];
    // No estimate (Census suppressed it): leave the hex nearly clear.
    if (v == null) return { stroke: false, fillColor: '#8a8a96', fillOpacity: 0.07 };
    return {
      stroke: Boolean(crowd) || g.level > 0,
      color: crowd ? '#16161a' : '#ffffff',
      weight: crowd ? 1.6 : g.level > 0 ? 0.8 : 0,
      opacity: crowd ? 1 : 0.55,
      fillColor: colorFor(v, state.breaks[crowd ? 'crowd' : state.mode]),
      fillOpacity: 0.1 + 0.62 * conf,
    };
  }

  // Draw a level's polygons the first time it's needed; restyle after that.
  function paint(i) {
    const lvl = (state.levels[i] ??= buildLevel(i));
    for (const g of lvl.groups) {
      let layer = lvl.layers.get(g.h3);
      if (!layer) {
        layer = L.polygon(h3.cellToBoundary(g.h3), { renderer: LEVELS[i].renderer, ...styleFor(g) }).addTo(map);
        layer.on('click', () => openCell(g));
        lvl.layers.set(g.h3, layer);
      } else layer.setStyle(styleFor(g));
    }
    lvl.mode = state.mode;
    lvl.crowdSize = state.crowd.size;
  }

  function draw() {
    state.breaks.rent = quantileBreaks(state.hexes.map((h) => h.rent));
    state.breaks.buy = quantileBreaks(state.hexes.map((h) => h.value));
    state.breaks.crowd = state.breaks.rent;
    // Restyle every level that's been drawn so a cross-fade never shows stale colors.
    state.levels.forEach((lv, i) => lv && paint(i));
    setLevel(state.level, true);
    drawLegend();
  }

  // --- hex size -------------------------------------------------------------------
  function autoLevel(zoom = map.getZoom()) {
    const lat = map.getCenter().lat;
    const mPerPx = (40075016 * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** zoom);
    const i = LEVELS.findIndex((lv) => (2 * lv.edgeKm * 1000) / mPerPx >= MIN_HEX_PX);
    return i < 0 ? LEVELS.length - 1 : i;
  }
  function setLevel(i, force = false) {
    if (i === state.level && !force && state.levels[i]) return;
    state.level = i;
    const lv = state.levels[i];
    if (!lv || lv.mode !== state.mode || lv.crowdSize !== state.crowd.size) paint(i);
    LEVELS.forEach((_, j) => map.getPane(`hex${j}`).classList.toggle('off', j !== i));
    $('#size').value = String(i);
    $('#size-label').textContent = `${LEVELS[i].name} · ${LEVELS[i].area}`;
  }
  // Switch at the start of a zoom so the new size fades in with the zoom animation.
  map.on('zoomanim', (e) => state.auto && state.hexes.length && setLevel(autoLevel(e.zoom)));
  map.on('zoomend', () => state.auto && state.hexes.length && setLevel(autoLevel()));
  $('#size').addEventListener('input', (e) => {
    state.auto = false;
    $('#size-auto').checked = false;
    setLevel(Number(e.target.value));
  });
  $('#size-auto').addEventListener('change', (e) => {
    state.auto = e.target.checked;
    if (state.auto) setLevel(autoLevel());
  });

  function drawLegend() {
    const rent = state.mode === 'rent';
    const b = state.breaks[state.mode];
    const crowdN = state.crowd.size;
    $('#legend-key').innerHTML = `
      <div class="ramp">${PALETTE.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
      <div class="ends"><span>${rent ? money(b[0]) : moneyK(b[0])} or less</span><span>${rent ? 'median rent' : 'median home value'}</span><span>${rent ? money(b[b.length - 1]) : moneyK(b[b.length - 1])}+</span></div>
      <div class="src">${rent ? 'Census 2020–24 · by block group, all sizes' : 'Census 2020–24 owner estimates · by block group'} · faded = less certain${rent && crowdN ? ` · outlined = ${MIN_CROWD}+ reports from people here` : ''}</div>
      ${rent ? '' : '<div class="warn">Texas keeps sale prices private, so these aren\'t sale prices. Tap a hex for Zillow and appraisal values.</div>'}`;
  }

  // --- sheet: drag the handle (or pull down at the top) to fold, open or expand -----------
  const sheet = $('#sheet');
  const body = $('#sheet-body');
  const grab = $('.grab-zone');
  const PEEK = 74;
  let sheetPx = 0;
  let sheetSnap = 'auto';
  const sheetH = () => sheetPx;
  function sheetSnaps() {
    const vh = window.innerHeight;
    const top = $('#top').getBoundingClientRect().height;
    const cs = getComputedStyle(sheet);
    const natural = body.scrollHeight + grab.offsetHeight + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const full = vh - top - 8;
    return { peek: PEEK, auto: Math.min(natural, vh * 0.62, full), full };
  }
  function applySheet(px, animate = true) {
    const { full } = sheetSnaps();
    sheetPx = Math.round(Math.max(PEEK - 20, Math.min(px, full)));
    sheet.classList.toggle('anim', animate);
    sheet.style.height = `${sheetPx}px`;
    sheet.classList.toggle('peek', sheetPx <= PEEK + 4);
    document.documentElement.style.setProperty('--sheet-h', `${sheetPx}px`);
  }
  function snapTo(name, animate = true) {
    sheetSnap = name;
    applySheet(sheetSnaps()[name], animate);
  }
  function syncSheetHeight() {
    requestAnimationFrame(() => snapTo(sheetSnap));
  }
  function setSheet(html) {
    if (typeof html === 'string') body.innerHTML = html;
    else body.replaceChildren(html);
    sheet.scrollTop = 0;
    // New content opens the sheet; measured now so revealAboveSheet sees the new height.
    snapTo('auto');
  }
  window.addEventListener('resize', syncSheetHeight);

  function release(px, v) {
    const s = sheetSnaps();
    const order = Object.entries(s).sort((a, b) => a[1] - b[1]);
    let pick;
    if (Math.abs(v) > 0.45) {
      // Fling: go to the next snap in the fling direction (v > 0 is downward).
      pick = v > 0 ? [...order].reverse().find(([, h]) => h < px - 10) ?? order[0] : order.find(([, h]) => h > px + 10) ?? order[order.length - 1];
    } else pick = order.reduce((best, cur) => (Math.abs(cur[1] - px) < Math.abs(best[1] - px) ? cur : best));
    snapTo(pick[0]);
  }
  function startDrag(y0, h0) {
    let lastY = y0, lastT = performance.now(), v = 0;
    return {
      move(y) {
        const now = performance.now();
        v = 0.7 * v + 0.3 * ((y - lastY) / Math.max(1, now - lastT));
        lastY = y; lastT = now;
        applySheet(h0 - (y - y0), false);
      },
      end() { release(sheetPx, v); },
      moved: () => Math.abs(lastY - y0) > 6,
    };
  }
  // Handle: pointer events, works with mouse and touch. A tap folds or unfolds.
  grab.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grab.setPointerCapture(e.pointerId);
    const d = startDrag(e.clientY, sheetPx);
    const move = (ev) => d.move(ev.clientY);
    const up = () => {
      grab.removeEventListener('pointermove', move);
      grab.removeEventListener('pointerup', up);
      grab.removeEventListener('pointercancel', up);
      if (d.moved()) d.end();
      else snapTo(sheetSnap === 'peek' ? 'auto' : 'peek');
    };
    grab.addEventListener('pointermove', move);
    grab.addEventListener('pointerup', up);
    grab.addEventListener('pointercancel', up);
  });
  // Body: pull down from the top of the content to fold, like a native sheet.
  let bodyDrag = null;
  sheet.addEventListener('touchstart', (e) => {
    if (e.target.closest('.grab-zone, input, textarea, select, .suggest')) return;
    bodyDrag = { y0: e.touches[0].clientY, top: sheet.scrollTop, d: null };
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (!bodyDrag) return;
    const y = e.touches[0].clientY;
    if (!bodyDrag.d) {
      if (bodyDrag.top <= 0 && y - bodyDrag.y0 > 8) bodyDrag.d = startDrag(y, sheetPx);
      else return;
    }
    e.preventDefault();
    bodyDrag.d.move(y);
  }, { passive: false });
  sheet.addEventListener('touchend', () => {
    bodyDrag?.d?.end();
    bodyDrag = null;
  });

  function show(tpl) {
    if (tpl === 'report') {
      const size = map.getSize();
      state.lastCenter = map.containerPointToLatLng([size.x / 2, Math.max(70, (size.y - sheetH()) / 2)]);
    }
    $('#crosshair').hidden = tpl !== 'report';
    if (tpl === 'home') { state.selected?.remove(); state.checkPoint = null; }
    setSheet($(`#tpl-${tpl}`).content.cloneNode(true));
    if (tpl === 'check') wireCheck();
    if (tpl === 'report') wireReport();
  }
  body.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (go) show(go);
  });

  // --- tap a hex --------------------------------------------------------------------
  function highlight(id) {
    state.selected?.remove();
    state.selected = L.polygon(h3.cellToBoundary(id), { renderer: topRenderer, color: '#16161a', weight: 3, fill: false, interactive: false }).addTo(map);
  }
  // Keep a point visible in the strip of map above the sheet.
  function revealAboveSheet(latlng) {
    requestAnimationFrame(() => {
      const size = map.getSize();
      const target = L.point(size.x / 2, Math.max(70, (size.y - sheetH()) / 2));
      const at = map.latLngToContainerPoint(latlng);
      map.panBy(at.subtract(target), { animate: true });
    });
  }
  // For a big hex, details come from the small hex with data nearest its center.
  function anchorKid(g) {
    if (g.level === 0) return g;
    const [clat, clon] = h3.cellToLatLng(g.h3);
    const key = state.mode === 'rent' ? 'rent' : 'value';
    const pool = g.kids.some((k) => k[key] != null) ? g.kids.filter((k) => k[key] != null) : g.kids;
    let best = pool[0], bd = Infinity;
    for (const k of pool) {
      const [a, b] = h3.cellToLatLng(k.h3);
      const d = (a - clat) ** 2 + (b - clon) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }
  function areaSummary(g) {
    if (g.level === 0) return '';
    const rent = state.mode === 'rent';
    const key = rent ? 'rent' : 'value';
    const vals = g.kids.map((k) => k[key]).filter((v) => v != null).sort((a, b) => a - b);
    const fmt = rent ? money : moneyK;
    const crowd = rent ? crowdFor(g) : null;
    return `<h2>${esc(LEVELS[g.level].name)} hex <span class="badge">${LEVELS[g.level].area}</span></h2>
      ${vals.length ? `<dl>
        <dt>Census median ${rent ? 'rent' : 'home value'}<span class="tag">middle of ${vals.length} street-level hexes</span></dt><dd>${fmt(median(vals))}</dd>
        <dt>Range inside<span class="tag">10th–90th percentile</span></dt><dd>${fmt(quantile(vals, 0.1))}–${fmt(quantile(vals, 0.9))}</dd>
        ${crowd ? `<dt>From people here<span class="tag">${crowd.n} reports</span></dt><dd>${money(crowd.median)}</dd>` : ''}
      </dl>` : '<p class="fine">No Census estimate inside this hex.</p>'}
      <p class="fine">Zoom in or slide hex size to Street for block-level detail. Below: the spot nearest the center.</p>
      <hr />`;
  }
  async function openCell(g) {
    $('#crosshair').hidden = true;
    highlight(g.h3);
    const h = anchorKid(g);
    const [clat, clon] = h3.cellToLatLng(g.h3);
    state.checkPoint = { lat: clat, lon: clon, label: g.level ? `${LEVELS[g.level].name} hex on the map` : 'Hex on the map', kind: 'area' };
    setSheet('<p class="hint">Loading…</p>');
    const r = await fetch(`/api/cell?h3=${h.h3}`).then((x) => x.json()).catch(() => null);
    if (!r || r.error) return setSheet('<p class="err">Couldn\'t load this spot.</p><button class="link" data-go="home">Back</button>');
    const z = r.zip ?? {};
    state.checkPoint.zip = z.zip ?? null;
    if (z.zip) state.checkPoint.label += ` · ZIP ${z.zip}`;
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
    const spotTitle = g.level ? `<h3 class="spot">${state.mode === 'rent' ? 'Rent' : 'Home values'} at the center <span class="badge">ZIP ${esc(z.zip ?? '?')}</span></h3>`
      : `<h2>${state.mode === 'rent' ? 'Rent here' : 'Home values here'} <span class="badge">ZIP ${esc(z.zip ?? '?')}</span></h2>`;
    setSheet(`<div class="cell">
      ${areaSummary(g)}
      ${spotTitle}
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
      <div class="actions" style="margin-top:14px"><button class="primary" data-check-here>Check a price here</button>${state.mode === 'rent' ? '<button class="secondary" data-go="report">Add my rent</button>' : ''}</div>
      <button class="link" data-go="home">Close</button>
    </div>`);
    revealAboveSheet(L.latLng(clat, clon));
  }
  body.addEventListener('click', (e) => {
    if (!e.target.closest('[data-check-here]')) return;
    const pt = state.checkPoint;
    show('check');
    if (pt) pickPlace({ ...pt }, { keepView: true });
  });

  // --- search suggestions (Photon, free OSM geocoder; called from the browser) -------------
  const PHOTON = 'https://photon.komoot.io/api/';
  const BBOX = '-97.6,32.4,-96.45,33.1';
  const suggestCache = new Map();
  let suggestCtl = null;
  let suggestTimer = 0;
  const TYPE_WORD = { house: 'Address', street: 'Street', locality: 'Neighborhood', district: 'Area', city: 'City', county: 'County', other: 'Place' };
  function featureToPlace(f) {
    const p = f.properties ?? {};
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const houseNum = p.housenumber && p.street ? `${p.housenumber} ${p.street}` : null;
    const isApt = p.osm_value === 'apartments';
    const kind = houseNum || isApt ? 'house' : 'area';
    const title = houseNum ?? p.name ?? p.street ?? 'Unnamed place';
    const sub = [isApt ? 'Apartments' : TYPE_WORD[p.type] ?? 'Place', houseNum && p.name ? p.name : null, p.city ?? p.district, p.postcode].filter(Boolean).join(' · ');
    return { lat, lon, label: [title, p.city, p.postcode].filter(Boolean).join(', '), title, sub, kind, zip: /^7[5-9]\d{3}$/.test(p.postcode ?? '') ? p.postcode : null };
  }
  async function fetchSuggestions(q) {
    if (suggestCache.has(q)) return suggestCache.get(q);
    suggestCtl?.abort();
    suggestCtl = new AbortController();
    const c = map.getCenter();
    const u = `${PHOTON}?q=${encodeURIComponent(q)}&limit=12&lang=en&bbox=${BBOX}&lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}`;
    const r = await fetch(u, { signal: suggestCtl.signal }).then((x) => x.json());
    // Drop duplicate street segments (OSM splits streets into many pieces).
    const seen = new Set();
    // Rank by how many typed words (abbreviations expanded) appear in the result's name or street.
    const ABBR = { n: 'north', s: 'south', e: 'east', w: 'west', st: 'street', ave: 'avenue', av: 'avenue', dr: 'drive', rd: 'road', blvd: 'boulevard', ln: 'lane', pkwy: 'parkway', hwy: 'highway', ct: 'court', pl: 'place', fwy: 'freeway' };
    const norm = (t) => String(t ?? '').toLowerCase().replace(/[.,#]/g, ' ').split(/\s+/).filter(Boolean).map((w) => ABBR[w] ?? w);
    const words = norm(q).filter((w) => !/^\d/.test(w));
    const score = (f) => {
      const hay = new Set(norm(`${f.properties?.name ?? ''} ${f.properties?.street ?? ''}`));
      return words.filter((w) => hay.has(w) || [...hay].some((h) => h.startsWith(w))).length;
    };
    const ranked = (r.features ?? []).map((f, i) => ({ f, i, sc: score(f) }));
    const best = Math.max(0, ...ranked.map((x) => x.sc));
    r.features = ranked.filter((x) => x.sc === best || x.sc >= words.length).sort((a, b) => b.sc - a.sc || a.i - b.i).map((x) => x.f);
    const MINOR = new Set(['service', 'footway', 'path', 'steps', 'cycleway', 'pedestrian', 'track', 'corridor', 'bridleway']);
    const out = (r.features ?? []).filter((f) => !(f.properties?.osm_key === 'highway' && MINOR.has(f.properties?.osm_value))).map(featureToPlace).filter((p) => {
      const k = `${p.title}|${p.zip}|${p.kind}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 5);
    suggestCache.set(q, out);
    return out;
  }
  function pickPlace(p, { keepView = false } = {}) {
    const form = $('#check-form');
    if (!form) return;
    state.checkPoint = p;
    form.input.value = p.label;
    form.input.dataset.picked = p.label;
    $('.suggest', form).hidden = true;
    state.marker?.remove();
    state.marker = L.circleMarker([p.lat, p.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#b4372e', fillOpacity: 1, renderer: topRenderer }).addTo(map);
    if (!keepView) map.setView([p.lat, p.lon], Math.max(map.getZoom(), p.kind === 'house' ? 15 : 14), { animate: false });
    snapTo('auto');
    revealAboveSheet(L.latLng(p.lat, p.lon));
  }
  function wireSuggest(form) {
    const input = form.input;
    const list = $('.suggest', form);
    let items = [];
    const render = () => {
      list.hidden = !items.length;
      list.innerHTML = items.map((p, i) => `<li role="option" data-i="${i}"><b>${esc(p.title)}</b><span>${esc(p.sub)}</span></li>`).join('');
    };
    input.addEventListener('input', () => {
      // Typing after a pick means a new search.
      if (input.value !== input.dataset.picked) { state.checkPoint = null; delete input.dataset.picked; }
      clearTimeout(suggestTimer);
      const q = input.value.trim();
      if (q.length < 3 || /^https?:/i.test(q)) { items = []; return render(); }
      suggestTimer = setTimeout(async () => {
        try { items = await fetchSuggestions(q); } catch (e) { if (e.name === 'AbortError') return; items = []; }
        if (input.value.trim() === q) render();
      }, 220);
    });
    list.addEventListener('pointerdown', (e) => {
      const li = e.target.closest('li');
      if (!li) return;
      e.preventDefault();
      let p = items[Number(li.dataset.i)];
      // Typed "3000 N Hall" and picked the street: keep the number so the server can geocode the address.
      const num = input.value.match(/^\s*(\d+[a-z]?)\s+\S/i)?.[1];
      if (num && p.kind === 'area' && p.sub.startsWith('Street')) {
        p = { ...p, kind: 'house', label: [`${num} ${p.title}`, ...p.label.split(', ').slice(1)].join(', ') };
      }
      pickPlace(p);
      items = [];
      input.blur();
    });
    input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
    input.addEventListener('focus', () => {
      // Give the keyboard and suggestions room.
      if (sheetSnap !== 'full') snapTo('full');
      if (items.length) render();
    });
  }

  // --- check a price -----------------------------------------------------------------
  function wireCheck() {
    const form = $('#check-form');
    const buy = state.mode === 'buy';
    $('[data-price-label]', form).textContent = buy ? 'Price' : 'Monthly rent';
    form.price.placeholder = buy ? '$425,000' : '$1,650';
    form.querySelectorAll('.buy-only').forEach((el) => (el.hidden = !buy));
    form.querySelectorAll('.rent-only').forEach((el) => (el.hidden = buy));
    wireSuggest(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      $('.suggest', form).hidden = true;
      const out = $('#check-result');
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      const pt = state.checkPoint;
      const picked = pt && form.input.value === form.input.dataset.picked;
      const payload = {
        mode: state.mode,
        // A picked place sends its point; typed text still matters for house numbers and links.
        input: picked && pt.kind !== 'house' ? '' : form.input.value,
        point: picked ? { lat: pt.lat, lon: pt.lon, label: pt.label, kind: pt.kind, zip: pt.zip } : null,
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
      snapTo('auto');
      if (r.place.lat) {
        state.marker?.remove();
        state.marker = L.circleMarker([r.place.lat, r.place.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#b4372e', fillOpacity: 1, renderer: topRenderer }).addTo(map);
        map.setView([r.place.lat, r.place.lon], Math.max(map.getZoom(), 13), { animate: false });
        revealAboveSheet(L.latLng(r.place.lat, r.place.lon));
      }
      // Scroll the verdict into view inside the sheet.
      requestAnimationFrame(() => out.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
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
    const where = { zip: 'in this ZIP', area: 'in this area', address: 'here' }[r.place.grain] ?? 'here';
    const why = p
      ? `${fmt(r.price)} vs ${fmt(p.value)}${p.pct != null ? ` · pricier than ${p.pct}% of them` : ''}. Confidence: ${r.confidence}.`
      : 'We have no benchmark for this spot yet.';
    out.innerHTML = `<div class="result">
      <div class="verdict ${r.verdict}">${words[r.verdict]}${r.verdict !== 'unknown' ? ` for ${bedLabel(r.beds)} ${where}` : ''}</div>
      <p class="why">${why}</p>
      <ul>
        ${p ? `<li><span>${esc(p.label)}</span><b>${fmt(p.value)}</b></li>` : ''}
        ${r.others.map((o) => `<li><span>${esc(o.label)}</span><b>${fmt(o.value)}</b></li>`).join('')}
      </ul>
      <p class="fine">${r.place.matched ? `Matched: ${esc(r.place.matched)}` : r.place.zip ? `Placed by ZIP ${esc(r.place.zip)} only` : ''}${r.shared ? ' · Added to the map, thanks.' : ''}${buy ? ' · Texas doesn\'t publish sale prices; appraisals often run below them.' : ''}</p>
    </div>`;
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
      const size = map.getSize();
      const ll = map.containerPointToLatLng([size.x / 2, (size.y - sheetH()) / 2]);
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
    state.crowd = new Map(c.rows.map(([h, n, med]) => [h, { n, median: med }]));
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
    state.level = autoLevel();
    draw();
  }
  init().catch((e) => {
    console.error(e);
    setSheet('<p class="err">Couldn\'t load the map data. Pull to refresh.</p>');
  });
})();
