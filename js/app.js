// Main application state, controls, URL sync, tab management, and reactive rendering.
// Depends on DSDataEngine, AravaipaLiveClient, DSCharts, and Plotly.

(function () {
  'use strict';

  const TARGET_PRESETS_24H = [
    { label: '160 mi', value: 160.0 },
    { label: '173.02 US M NR', value: 173.02 },
    { label: '167.84 US W NR', value: 167.84 },
    { label: '172.47 W WR', value: 172.47 },
    { label: '198.60 M WR', value: 198.60 },
    { label: '156.76 DS W CR', value: 156.76 },
    { label: '157.57 FRA', value: 157.57 },
    { label: '143.77 IRL', value: 143.77 },
    { label: '150.0 M60', value: 150.0 },
  ];

  const TARGET_PRESETS_100MI = [
    { label: '10:51:39 M WR', sec: 39099 },
    { label: '11:19:09 US M NR', sec: 40749 },
    { label: '11:47:22 DS M CR', sec: 42442 },
    { label: '12:00:00 Sub-12', sec: 43200 },
    { label: '12:37:04 IRL W NR', sec: 45424 },
    { label: '12:42:40 W Ref', sec: 45760 },
    { label: '13:02:17 DS W CR', sec: 46937 },
    { label: '14:00:00 Sub-14', sec: 50400 },
  ];

  const state = {
    editions: {},
    benchmarks: [],
    presets: [],
    benchById: new Map(),
    pbByEntrantPid: new Map(),

    editionYear: '2026',
    mode: '24h', // '24h' | '100mi'
    yMode: 'target', // 'target' | 'absolute' | 'shape'
    target24hMi: 160.0,
    target100miS: 43200, // 12:00:00
    scrubHours: 24.0, // 24.0 = full / LIVE
    showEnvelope: false,
    activeViz: 'foresight',
    paceWindow: 3,
    paceXAxis: 'miles',
    wideMode: false,
    broadcastMode: false,

    selectedDsPids: new Set(),
    customTargets24h: new Map(),
    customTargets100mi: new Map(),
    selectedBenchIds: new Set(),

    dsFilterSex: 'all',
    dsSearch: '',
    benchFilterCat: 'all',
    benchFilterSex: 'all',
    benchSearch: '',
    activePresetId: null,

    playTimer: null,
    countdownTimer: null,
    liveStatus: { wsStatus: 'idle', snapshotStatus: 'bundled', lastSyncAt: null, wsMessageCount: 0 },
  };

  const liveClient = new AravaipaLiveClient({
    onUpdate: (updatedSnap) => {
      state.editions[String(updatedSnap.year || state.editionYear)] = updatedSnap;
      if (state.editionYear === '2026') {
        const hasAnyLaps = (updatedSnap.runners || []).some((r) => (r.laps || []).length > 0);
        if (hasAnyLaps && state.selectedDsPids.size === 0) {
          selectTopNActive(4);
        }
        renderAll();
      }
    },
    onStatus: (status) => {
      state.liveStatus = status;
      updateLiveStatusBadge();
      updateSettingsDebug();
    },
  });

  // --- Boot ---
  async function init() {
    try {
      const [benchResp, edResp] = await Promise.all([
        fetch('data/benchmarks.json'),
        fetch('data/ds_editions.json'),
      ]);
      const benchData = await benchResp.json();
      const edData = await edResp.json();

      state.benchmarks = benchData.benchmarks || [];
      state.presets = benchData.presets || [];
      state.benchById = new Map(state.benchmarks.map((b) => [b.id, b]));
      for (const b of state.benchmarks) {
        if (b.entrant_2026_pid) {
          const pid = Number(b.entrant_2026_pid);
          if (!state.pbByEntrantPid.has(pid)) state.pbByEntrantPid.set(pid, []);
          state.pbByEntrantPid.get(pid).push(b);
        }
      }
      state.editions = edData || {};

      populateEditionSelect();
      renderStoryPresets();
      applyUrlParamsOrDefaults();
      wireEvents();
      switchEdition(state.editionYear, true);
      startCountdownTimer();
    } catch (err) {
      console.error('Failed to load initial datasets:', err);
      document.getElementById('liveBadgeText').textContent = 'Load Error';
    }
  }

  function populateEditionSelect() {
    const sel = document.getElementById('editionSelect');
    const years = Object.keys(state.editions).sort((a, b) => Number(b) - Number(a));
    sel.innerHTML = years
      .map((y) => {
        if (y === '2026') return `<option value="2026">Desert Solstice 2026 (Live)</option>`;
        if (y === '2021') return `<option value="2021">Desert Solstice 2021 (Coury AR)</option>`;
        return `<option value="${y}">Desert Solstice ${y}</option>`;
      })
      .join('');
  }

  function applyUrlParamsOrDefaults() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('event') && state.editions[params.get('event')]) {
      state.editionYear = params.get('event');
    }
    if (params.get('mode') === '100mi') {
      state.mode = '100mi';
    }
    const ym = params.get('ymode');
    if (ym === 'absolute' || ym === 'shape' || ym === 'target') {
      state.yMode = ym;
    } else if (ym === 'relative') {
      state.yMode = 'target';
    }
    if (params.get('t24') && isFinite(Number(params.get('t24')))) {
      state.target24hMi = Number(params.get('t24'));
    }
    if (params.get('t100') && isFinite(Number(params.get('t100')))) {
      state.target100miS = Number(params.get('t100'));
    }
    if (params.get('scrub') && isFinite(Number(params.get('scrub')))) {
      state.scrubHours = Math.max(0.5, Math.min(24.0, Number(params.get('scrub'))));
    }
    if (params.get('viz') && ['foresight', 'cushion', 'pace', 'milestones'].includes(params.get('viz'))) {
      state.activeViz = params.get('viz');
    }
    if (params.get('ds')) {
      params.get('ds').split(',').filter(Boolean).forEach((id) => state.selectedDsPids.add(Number(id)));
    }
    if (params.get('ref')) {
      params.get('ref').split(',').filter((id) => state.benchById.has(id)).forEach((id) => state.selectedBenchIds.add(id));
    }

    // Default curated view on first visit when no explicit trace/edition URL params are present
    const hasExplicitTraces = params.has('ref') || params.has('ds') || params.has('event');
    if (!hasExplicitTraces && state.selectedBenchIds.size === 0) {
      applyStoryPreset(state.mode === '100mi' ? 'mens_100mi_records' : 'mens_24h_records', false);
      if (params.get('t24') && isFinite(Number(params.get('t24')))) {
        state.target24hMi = Number(params.get('t24'));
      }
      if (params.get('t100') && isFinite(Number(params.get('t100')))) {
        state.target100miS = Number(params.get('t100'));
      }
    }
  }

  function pushUrlState() {
    const params = new URLSearchParams();
    if (state.editionYear !== '2026') params.set('event', state.editionYear);
    if (state.mode !== '24h') params.set('mode', state.mode);
    if (state.yMode !== 'target') params.set('ymode', state.yMode);
    if (Math.abs(state.target24hMi - 160.0) > 0.01) params.set('t24', state.target24hMi.toFixed(2));
    if (state.target100miS !== 43200) params.set('t100', String(Math.round(state.target100miS)));
    if (state.scrubHours < 24.0) params.set('scrub', String(state.scrubHours));
    if (state.activeViz !== 'foresight') params.set('viz', state.activeViz);
    if (state.selectedDsPids.size) params.set('ds', Array.from(state.selectedDsPids).join(','));
    if (state.selectedBenchIds.size) params.set('ref', Array.from(state.selectedBenchIds).join(','));
    const qs = params.toString();
    const nextUrl = window.location.pathname + (qs ? `?${qs}` : '');
    history.replaceState(null, '', nextUrl);
  }

  function switchEdition(year, preserveSelection = false) {
    state.editionYear = String(year);
    document.getElementById('editionSelect').value = state.editionYear;

    if (!preserveSelection) {
      state.selectedDsPids.clear();
      state.customTargets24h.clear();
      state.customTargets100mi.clear();
    }

    const ed = state.editions[state.editionYear];
    if (state.editionYear === '2026' && ed) {
      liveClient.start(ed);
      const hasLaps = (ed.runners || []).some((r) => (r.laps || []).length > 0);
      if (hasLaps && state.selectedDsPids.size === 0) {
        selectTopNActive(4);
      }
    } else {
      liveClient.stop();
      if (state.selectedDsPids.size === 0) {
        selectTopNActive(4);
      }
    }

    updateLiveStatusBadge();
    renderAll();
  }

  function getReferenceClockS(ed, cutoffHours) {
    if (cutoffHours != null) return cutoffHours * 3600;
    const loopM = ed.loop_m || 400;
    let maxT = 0;
    for (const r of ed.runners || []) {
      const pts = DSDataEngine.normalizePoints(r, loopM);
      if (pts.length) {
        const lt = pts[pts.length - 1].t;
        if (lt > maxT) maxT = lt;
      }
    }
    return maxT > 0 ? maxT : null;
  }

  function getSortedDsRunners(runners, loopM, cutoffHours) {
    const prepared = runners.map((r, origIdx) => {
      const pts = DSDataEngine.truncateByHours(DSDataEngine.normalizePoints(r, loopM), cutoffHours);
      const last = pts.length ? pts[pts.length - 1] : null;
      const t100 = (state.mode === '100mi' && pts.length)
        ? DSDataEngine.interpolateTimeAtDist(pts, DSDataEngine.TARGET_100MI_M)
        : null;
      return { r, origIdx, pts, last, t100 };
    });

    prepared.sort((a, b) => {
      if (state.mode === '100mi') {
        if (a.t100 != null && b.t100 != null) return a.t100 - b.t100;
        if (a.t100 != null) return -1;
        if (b.t100 != null) return 1;
      }
      const ad = a.last ? a.last.d_m : -1;
      const bd = b.last ? b.last.d_m : -1;
      if (bd !== ad) return bd - ad;
      return a.origIdx - b.origIdx;
    });

    return prepared;
  }

  function selectTopNActive(n = 4) {
    const ed = getActiveEdition();
    const cutoff = getScrubCutoff();
    const sorted = getSortedDsRunners(ed.runners || [], ed.loop_m || 400, cutoff);
    let picked = 0;
    for (const entry of sorted) {
      if (!entry.pts.length) continue;
      state.selectedDsPids.add(Number(entry.r.pid));
      picked++;
      if (picked >= n) break;
    }
  }

  function applyStoryPreset(presetId, shouldRender = true) {
    const p = state.presets.find((x) => x.id === presetId);
    if (!p) return;
    state.activePresetId = presetId;
    state.mode = p.mode || '24h';
    if (p.target_24h_mi) state.target24hMi = Number(p.target_24h_mi);
    if (p.target_100mi_s) state.target100miS = Number(p.target_100mi_s);
    state.selectedBenchIds.clear();
    for (const bid of p.benchmark_ids || []) {
      if (state.benchById.has(bid)) state.selectedBenchIds.add(bid);
    }
    if (shouldRender) renderAll();
  }

  function getActiveEdition() {
    return state.editions[state.editionYear] || { runners: [], loop_m: 400 };
  }

  function getScrubCutoff() {
    return state.scrubHours < 24.0 ? state.scrubHours : null;
  }

  function getActiveRunnerEntries() {
    const ed = getActiveEdition();
    const loopM = ed.loop_m || 400;
    const cutoff = getScrubCutoff();
    const byPid = new Map((ed.runners || []).map((r) => [Number(r.pid), r]));
    const out = [];
    for (const pid of state.selectedDsPids) {
      const r = byPid.get(Number(pid));
      if (!r) continue;
      const rawPts = DSDataEngine.normalizePoints(r, loopM);
      const pts = DSDataEngine.truncateByHours(rawPts, cutoff);
      out.push({
        runner: r,
        points: pts,
        customTargetMi: state.customTargets24h.get(Number(pid)) ?? null,
        customTargetH: state.customTargets100mi.has(Number(pid))
          ? state.customTargets100mi.get(Number(pid)) / 3600
          : null,
      });
    }
    return out;
  }

  function getSelectedBenchmarkEntries() {
    const out = [];
    for (const id of state.selectedBenchIds) {
      const b = state.benchById.get(id);
      if (b) out.push(b);
    }
    return out;
  }

  // --- Rendering ---
  function renderAll() {
    syncControlsUI();
    updatePreRaceBanner();
    renderStoryPresets();
    renderDsPickerList();
    renderBenchPickerList();
    renderActiveChipsAndKpis();
    renderActiveViz();
    pushUrlState();
  }

  function syncControlsUI() {
    document.getElementById('mode24h').classList.toggle('active', state.mode === '24h');
    document.getElementById('mode100mi').classList.toggle('active', state.mode === '100mi');
    document.getElementById('yModeTarget').classList.toggle('active', state.yMode === 'target');
    document.getElementById('yModeAbs').classList.toggle('active', state.yMode === 'absolute');
    document.getElementById('yModeShape').classList.toggle('active', state.yMode === 'shape');
    document.getElementById('chkCohortEnvelope').checked = state.showEnvelope;

    const foresightNote = document.getElementById('foresightNote');
    if (foresightNote) {
      if (state.yMode === 'absolute') {
        foresightNote.textContent = 'Cumulative distance (24h) or elapsed time (100mi) from 0 vs the yellow diagonal even-pace Target schedule.';
      } else if (state.yMode === 'shape') {
        foresightNote.textContent = 'Ahead (+) or behind (−) each completed runner\'s own even average pace (0 at both 0h and finish); active racers compare vs Target pace.';
      } else {
        foresightNote.textContent = 'Miles (24h) or minutes (100mi) ahead (+) or behind (−) an even-paced runner on Target schedule from the gun. Starts at 0; positive splits arch up then bend down, negative splits dip below 0 early then climb.';
      }
    }

    const targetLabel = document.getElementById('targetInputLabel');
    const targetInput = document.getElementById('targetInput');
    const targetSlider = document.getElementById('targetSlider');
    const targetReadout = document.getElementById('targetReadout');
    const targetPresetsEl = document.getElementById('targetPresets');

    if (state.mode === '24h') {
      targetLabel.textContent = 'Target 24h Distance (mi)';
      if (document.activeElement !== targetInput) {
        targetInput.value = state.target24hMi.toFixed(2).replace(/\.00$/, '.0');
      }
      targetSlider.min = '100';
      targetSlider.max = '205';
      targetSlider.step = '0.01';
      targetSlider.value = String(state.target24hMi);
      const km = (state.target24hMi * DSDataEngine.MILE_M) / 1000;
      const pace = DSDataEngine.DAY_S / state.target24hMi;
      targetReadout.textContent = `${km.toFixed(1)} km · ${DSDataEngine.fmtPace(pace)}/mi avg`;

      targetPresetsEl.innerHTML = TARGET_PRESETS_24H.map(
        (p) => `<button type="button" class="preset-chip" data-val="${p.value}">${p.label}</button>`
      ).join('');
      targetPresetsEl.querySelectorAll('.preset-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.target24hMi = Number(btn.dataset.val);
          state.activePresetId = null;
          renderAll();
        });
      });
    } else {
      targetLabel.textContent = 'Target 100mi Time (H:MM:SS)';
      if (document.activeElement !== targetInput) {
        targetInput.value = DSDataEngine.fmtHMS(state.target100miS);
      }
      targetSlider.min = '10.5';
      targetSlider.max = '18.0';
      targetSlider.step = '0.05';
      targetSlider.value = String((state.target100miS / 3600).toFixed(2));
      const pace = state.target100miS / 100.0;
      targetReadout.textContent = `${DSDataEngine.fmtPace(pace)}/mi avg`;

      targetPresetsEl.innerHTML = TARGET_PRESETS_100MI.map(
        (p) => `<button type="button" class="preset-chip" data-sec="${p.sec}">${p.label}</button>`
      ).join('');
      targetPresetsEl.querySelectorAll('.preset-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.target100miS = Number(btn.dataset.sec);
          state.activePresetId = null;
          renderAll();
        });
      });
    }

    const scrubSlider = document.getElementById('scrubSlider');
    const scrubReadout = document.getElementById('scrubReadout');
    scrubSlider.value = String(state.scrubHours);
    if (state.scrubHours >= 24.0) {
      scrubReadout.textContent = state.editionYear === '2026' ? 'LIVE / Full' : '24.0h / Full';
    } else {
      scrubReadout.textContent = `@ ${state.scrubHours.toFixed(2)}h`;
    }

    document.getElementById('btnPlayReplay').textContent = state.playTimer ? '⏸ Pause' : '▶ Play';
    document.getElementById('paceWindowSelect').value = String(state.paceWindow);
    document.getElementById('paceXSelect').value = state.paceXAxis;
    document.getElementById('workspace').classList.toggle('broadcast-mode', state.broadcastMode);
    document.getElementById('btnBroadcast').classList.toggle('active', state.broadcastMode);

    // Sync tab aria-selected and panels
    syncTabsUI();
  }

  function renderStoryPresets() {
    const el = document.getElementById('storyPresets');
    el.innerHTML = state.presets
      .map(
        (p) =>
          `<button type="button" class="story-chip${state.activePresetId === p.id ? ' active' : ''}" ` +
          `data-preset="${p.id}" title="${escapeHtml(p.desc)}">${escapeHtml(p.label)}</button>`
      )
      .join('');
    el.querySelectorAll('.story-chip').forEach((btn) => {
      btn.addEventListener('click', () => applyStoryPreset(btn.dataset.preset, true));
    });
  }

  function updatePreRaceBanner() {
    const banner = document.getElementById('preRaceBanner');
    const ed = getActiveEdition();
    const hasLaps = (ed.runners || []).some((r) => (r.laps || []).length > 0);
    banner.hidden = !(state.editionYear === '2026' && !hasLaps);
  }

  function updateLiveStatusBadge() {
    const pill = document.getElementById('liveBadge');
    const txt = document.getElementById('liveBadgeText');
    pill.className = 'status-pill';

    if (state.editionYear !== '2026') {
      pill.classList.add('status-archive');
      txt.textContent = state.scrubHours < 24.0
        ? `DS ${state.editionYear} Replay @ ${state.scrubHours.toFixed(1)}h`
        : `DS ${state.editionYear} Archive`;
      return;
    }

    const { wsStatus, snapshotStatus, lastSyncAt } = state.liveStatus;
    const syncTime = lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (wsStatus === 'connected') {
      pill.classList.add('status-live');
      txt.textContent = `LIVE WS + ${snapshotStatus}${syncTime ? ' · ' + syncTime : ''}`;
    } else if (wsStatus === 'connecting') {
      pill.classList.add('status-warn');
      txt.textContent = `Connecting WS · ${snapshotStatus}`;
    } else {
      pill.classList.add('status-warn');
      txt.textContent = `Snapshot (${snapshotStatus})${syncTime ? ' · ' + syncTime : ''}`;
    }
  }

  function startCountdownTimer() {
    const update = () => {
      const badge = document.getElementById('countdownBadge');
      const gunMs = Date.parse(state.editions['2026']?.gun || '2026-12-19T15:00:00.000Z');
      const diff = gunMs - Date.now();
      if (state.editionYear === '2026' && diff > 0) {
        const d = Math.floor(diff / 86400000);
        const h = Math.floor((diff % 86400000) / 3600000);
        const m = Math.floor((diff % 3600000) / 60000);
        const s = Math.floor((diff % 60000) / 1000);
        badge.textContent = `Gun in ${d ? d + 'd ' : ''}${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
        badge.hidden = false;
      } else if (state.editionYear === '2026' && diff <= 0 && diff > -86400000) {
        const el = -diff / 1000;
        badge.textContent = `Race Clock ${DSDataEngine.fmtHMS(el)}`;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    };
    update();
    state.countdownTimer = setInterval(update, 1000);
  }

  function renderDsPickerList() {
    const ed = getActiveEdition();
    const loopM = ed.loop_m || 400;
    const cutoff = getScrubCutoff();
    const refClockS = getReferenceClockS(ed, cutoff);
    const q = state.dsSearch.toLowerCase().trim();
    const listEl = document.getElementById('dsList');

    const filteredRunners = (ed.runners || []).filter((r) => {
      if (state.dsFilterSex !== 'all' && r.sex !== state.dsFilterSex) return false;
      if (q) {
        const hay = `${r.name} ${r.bib} ${r.country || ''} ${r.ag || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const runners = getSortedDsRunners(filteredRunners, loopM, cutoff);

    document.getElementById('dsCountBadge').textContent = String(runners.length);

    if (!runners.length) {
      listEl.innerHTML = '<div class="empty-msg">No matching Desert Solstice athletes.</div>';
      return;
    }

    const selectedOrder = Array.from(state.selectedDsPids);
    listEl.innerHTML = runners
      .map(({ r, pts }) => {
        const pid = Number(r.pid);
        const checked = state.selectedDsPids.has(pid);
        const colorIdx = selectedOrder.indexOf(pid);
        const color = colorIdx >= 0 ? DSCharts.LIVE_COLORS[colorIdx % DSCharts.LIVE_COLORS.length] : null;
        const sum = DSDataEngine.computeRunnerSummary(pts, {
          mode: state.mode,
          anchorMi: state.target24hMi,
          anchorH: state.target100miS / 3600,
          referenceClockS: refClockS,
        });

        let rightHtml = '';
        if (sum.hasData) {
          const mark = state.mode === '24h'
            ? `${sum.distMi.toFixed(2)} mi`
            : (sum.finished100 ? DSDataEngine.fmtHMS(sum.elapsedS) : `${sum.distMi.toFixed(1)} mi`);
          const sub = sum.stoppedEarly
            ? `Stopped @ ${sum.stoppedAtH.toFixed(1)}h`
            : (state.mode === '24h'
                ? `${sum.bankMi >= 0 ? '+' : ''}${sum.bankMi.toFixed(1)} mi vs tgt`
                : `${sum.bankMin >= 0 ? '+' : ''}${sum.bankMin.toFixed(1)}m vs tgt`);
          rightHtml = `<span class="item-mark">${mark}</span><span>${sub}</span>`;
        } else {
          const pbs = state.pbByEntrantPid.get(pid) || [];
          rightHtml = `<span>Pre-race</span>` +
            (pbs.length ? `<button type="button" class="pb-btn" data-pb-pid="${pid}" title="Plot ${escapeHtml(r.name)}'s historical benchmark">Plot PB</button>` : '');
        }

        const tags = [
          r.bib ? `#${r.bib}` : null,
          r.sex,
          r.ag,
          r.country,
        ].filter(Boolean).map((t) => `<span class="tag-mini">${escapeHtml(t)}</span>`).join('');
        const noteTag = r.note ? `<span class="tag-mini" title="${escapeHtml(r.note)}">⚠</span>` : '';

        return `
          <label class="picker-item${checked ? ' selected' : ''}">
            <input type="checkbox" class="ds-chk" data-pid="${pid}" ${checked ? 'checked' : ''}>
            <div class="item-main">
              <div class="item-title">
                ${color ? `<span class="swatch" style="background:${color}"></span>` : ''}
                <span>${escapeHtml(r.name)}</span>
              </div>
              <div class="item-sub">${tags}${noteTag}</div>
            </div>
            <div class="item-right">${rightHtml}</div>
          </label>
        `;
      })
      .join('');

    listEl.querySelectorAll('.ds-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const pid = Number(chk.dataset.pid);
        if (chk.checked) state.selectedDsPids.add(pid);
        else state.selectedDsPids.delete(pid);
        renderAll();
      });
    });

    listEl.querySelectorAll('.pb-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const pid = Number(btn.dataset.pbPid);
        const pbs = state.pbByEntrantPid.get(pid) || [];
        for (const pb of pbs) {
          state.selectedBenchIds.add(pb.id);
        }
        renderAll();
      });
    });
  }

  function renderBenchPickerList() {
    const q = state.benchSearch.toLowerCase().trim();
    const listEl = document.getElementById('benchList');

    const rows = state.benchmarks
      .filter((b) => {
        if (state.mode === '24h' && !b.has_24h) return false;
        if (state.mode === '100mi' && !b.has_100mi) return false;
        if (state.benchFilterSex !== 'all' && b.sex !== state.benchFilterSex) return false;
        if (state.benchFilterCat !== 'all' && !(b.categories || []).includes(state.benchFilterCat)) return false;
        if (q) {
          const hay = `${b.name} ${b.year} ${b.series} ${b.country || ''} ${(b.badges || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (state.mode === '100mi') {
          return (a.t_100mi_s || 1e9) - (b.t_100mi_s || 1e9);
        }
        return (b.final_24h_mi || 0) - (a.final_24h_mi || 0);
      });

    document.getElementById('benchCountBadge').textContent = String(rows.length);

    if (!rows.length) {
      listEl.innerHTML = '<div class="empty-msg">No benchmarks match current filter in this mode.</div>';
      return;
    }

    const selectedOrder = Array.from(state.selectedBenchIds);
    listEl.innerHTML = rows
      .map((b) => {
        const checked = state.selectedBenchIds.has(b.id);
        const colorIdx = selectedOrder.indexOf(b.id);
        const color = colorIdx >= 0 ? DSCharts.REF_COLORS[colorIdx % DSCharts.REF_COLORS.length] : null;
        const mark = state.mode === '24h'
          ? `${b.final_24h_mi.toFixed(2)} mi`
          : DSDataEngine.fmtHMS(b.t_100mi_s);
        const sp = state.mode === '24h' ? b.split_24h_pct : b.split_100mi_pct;
        const spCls = sp == null ? 'pos' : sp < 0 ? 'neg' : sp <= 1.0 ? 'even' : 'pos';
        const spTxt = sp != null ? `${sp > 0 ? '+' : ''}${sp.toFixed(2)}%` : '';
        const badges = (b.badges || []).slice(0, 2).map((t) => `<span class="tag-mini">${escapeHtml(t)}</span>`).join('');

        return `
          <label class="picker-item${checked ? ' selected' : ''}">
            <input type="checkbox" class="bench-chk" data-bid="${b.id}" ${checked ? 'checked' : ''}>
            <div class="item-main">
              <div class="item-title">
                ${color ? `<span class="swatch" style="background:${color}"></span>` : ''}
                <span>${escapeHtml(b.name)} (${b.year})</span>
              </div>
              <div class="item-sub">
                <span>${escapeHtml(b.series)}</span>
                ${b.country ? `<span class="tag-mini">${escapeHtml(b.country)}</span>` : ''}
                ${badges}
              </div>
            </div>
            <div class="item-right">
              <span class="item-mark">${mark}</span>
              ${spTxt ? `<span class="pill ${spCls}">${spTxt}</span>` : ''}
            </div>
          </label>
        `;
      })
      .join('');

    listEl.querySelectorAll('.bench-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const bid = chk.dataset.bid;
        state.activePresetId = null;
        if (chk.checked) state.selectedBenchIds.add(bid);
        else state.selectedBenchIds.delete(bid);
        renderAll();
      });
    });
  }

  function renderActiveChipsAndKpis() {
    const activeEntries = getActiveRunnerEntries();
    const benchEntries = getSelectedBenchmarkEntries();
    const chipsBar = document.getElementById('activeChipsBar');
    const kpiStrip = document.getElementById('kpiStrip');

    const chips = [];
    activeEntries.forEach((item, idx) => {
      const color = DSCharts.LIVE_COLORS[idx % DSCharts.LIVE_COLORS.length];
      const pid = Number(item.runner.pid);
      const tLabel = state.mode === '24h'
        ? `${(item.customTargetMi ?? state.target24hMi).toFixed(1)} mi`
        : DSDataEngine.fmtHMS(state.customTargets100mi.get(pid) ?? state.target100miS);
      chips.push(
        `<span class="trace-chip live-chip">` +
        `<span class="swatch" style="background:${color}"></span>` +
        `<strong>${escapeHtml(item.runner.name)}</strong>` +
        `<button type="button" class="chip-target-btn" data-pid="${pid}" title="Set custom target for ${escapeHtml(item.runner.name)}">vs ${tLabel}</button>` +
        `<button type="button" class="chip-remove" data-rm-ds="${pid}" aria-label="Remove ${escapeHtml(item.runner.name)}">×</button>` +
        `</span>`
      );
    });

    benchEntries.forEach((b, idx) => {
      if (state.mode === '24h' && !b.has_24h) return;
      if (state.mode === '100mi' && !b.has_100mi) return;
      const color = DSCharts.REF_COLORS[idx % DSCharts.REF_COLORS.length];
      const mark = state.mode === '24h' ? `${b.final_24h_mi} mi` : DSDataEngine.fmtHMS(b.t_100mi_s);
      chips.push(
        `<span class="trace-chip">` +
        `<span class="swatch" style="background:${color}"></span>` +
        `<span>${escapeHtml(b.name)} '${String(b.year).slice(-2)} (${mark})</span>` +
        `<button type="button" class="chip-remove" data-rm-bench="${b.id}" aria-label="Remove ${escapeHtml(b.name)}">×</button>` +
        `</span>`
      );
    });

    chipsBar.innerHTML = chips.join('');

    chipsBar.querySelectorAll('[data-rm-ds]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedDsPids.delete(Number(btn.dataset.rmDs));
        renderAll();
      });
    });
    chipsBar.querySelectorAll('[data-rm-bench]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedBenchIds.delete(btn.dataset.rmBench);
        state.activePresetId = null;
        renderAll();
      });
    });
    chipsBar.querySelectorAll('.chip-target-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = Number(btn.dataset.pid);
        if (state.mode === '24h') {
          const cur = state.customTargets24h.get(pid) ?? state.target24hMi;
          const val = window.prompt('Custom 24h Target Distance in miles (leave blank to reset to page target):', String(cur));
          if (val === null) return;
          if (!val.trim()) state.customTargets24h.delete(pid);
          else if (isFinite(Number(val)) && Number(val) > 10) state.customTargets24h.set(pid, Number(val));
        } else {
          const cur = state.customTargets100mi.get(pid) ?? state.target100miS;
          const val = window.prompt('Custom 100mi Target Time (H:MM:SS, leave blank to reset to page target):', DSDataEngine.fmtHMS(cur));
          if (val === null) return;
          if (!val.trim()) state.customTargets100mi.delete(pid);
          else {
            const parsed = DSDataEngine.parseTargetTimeInput(val);
            if (parsed && parsed > 3600) state.customTargets100mi.set(pid, parsed);
          }
        }
        renderAll();
      });
    });

    const renderKpiCard = (title, color, s, extraSub = '') => {
      const isAhead = state.mode === '24h' ? s.bankMi >= 0 : s.bankMin >= 0;
      const bankTxt = state.mode === '24h'
        ? `${s.bankMi >= 0 ? '+' : ''}${s.bankMi.toFixed(2)} mi`
        : `${s.bankMin >= 0 ? '+' : ''}${s.bankMin.toFixed(1)} min`;
      const schedTxt = state.mode === '24h'
        ? `${s.schedMi.toFixed(2)} mi`
        : DSDataEngine.fmtHoursToHMS(s.schedH);
      const projTxt = state.mode === '24h'
        ? (s.elapsedS < 1800 ? '— (<30m)' : `${s.projMi.toFixed(2)} mi`)
        : (s.distMi < 3.0 ? '— (<3mi)' : DSDataEngine.fmtHoursToHMS(s.projH));
      const statusSub = s.stoppedEarly
        ? `Stopped @ ${s.stoppedAtH.toFixed(1)}h`
        : `${DSDataEngine.fmtHMS(s.elapsedS)} · ${s.distMi.toFixed(2)} mi`;

      return `
        <div class="kpi-card" style="border-left-color:${color}">
          <div class="kpi-head">
            <span class="kpi-name">${escapeHtml(title)}</span>
            <span class="kpi-sub">${statusSub}${extraSub}</span>
          </div>
          <div class="kpi-grid">
            <div class="kpi-metric">
              <div class="k">Vs Target Pace</div>
              <div class="v ${isAhead ? 'ahead' : 'behind'}">${bankTxt}</div>
            </div>
            <div class="kpi-metric">
              <div class="k">${state.mode === '24h' ? 'Target @ Clock' : 'Target @ Mile'}</div>
              <div class="v">${schedTxt}</div>
            </div>
            <div class="kpi-metric">
              <div class="k">On Pace For</div>
              <div class="v">${projTxt}</div>
            </div>
            <div class="kpi-metric">
              <div class="k">Avg Pace</div>
              <div class="v">${DSDataEngine.fmtPace(s.avgPace)}/mi</div>
            </div>
            <div class="kpi-metric">
              <div class="k">Recent 5mi</div>
              <div class="v">${DSDataEngine.fmtPace(s.recentPace)}/mi</div>
            </div>
            <div class="kpi-metric">
              <div class="k">Need Close</div>
              <div class="v">${s.reqPace ? DSDataEngine.fmtPace(s.reqPace) + '/mi' : '—'}</div>
            </div>
          </div>
        </div>
      `;
    };

    // KPI Cards for up to 4 active DS athletes with data (or selected benchmarks when pre-race / no active laps)
    const activeWithData = activeEntries.filter((x) => x.points.length > 0).slice(0, 4);
    const ed = getActiveEdition();
    const cutoff = getScrubCutoff();
    const refClockS = getReferenceClockS(ed, cutoff);

    if (activeWithData.length) {
      kpiStrip.innerHTML = activeWithData
        .map((item, idx) => {
          const color = DSCharts.LIVE_COLORS[idx % DSCharts.LIVE_COLORS.length];
          const anchorMi = item.customTargetMi ?? state.target24hMi;
          const anchorH = item.customTargetH ?? (state.target100miS / 3600);
          const s = DSDataEngine.computeRunnerSummary(item.points, {
            mode: state.mode,
            anchorMi,
            anchorH,
            referenceClockS: refClockS,
          });
          return renderKpiCard(item.runner.name, color, s);
        })
        .join('');
    } else {
      const benchCards = benchEntries
        .filter((b) => (state.mode === '24h' ? b.has_24h : b.has_100mi))
        .slice(0, 4);
      kpiStrip.innerHTML = benchCards
        .map((b, idx) => {
          const color = DSCharts.REF_COLORS[idx % DSCharts.REF_COLORS.length];
          const pts = DSDataEngine.truncateByHours(DSDataEngine.normalizePoints(b, 400), cutoff);
          if (!pts.length) return '';
          const s = DSDataEngine.computeRunnerSummary(pts, {
            mode: state.mode,
            anchorMi: state.target24hMi,
            anchorH: state.target100miS / 3600,
          });
          return renderKpiCard(`${b.name} '${String(b.year).slice(-2)}`, color, s, ` · ${b.series}`);
        })
        .join('');
    }
  }

  function renderActiveViz() {
    const activeRunners = getActiveRunnerEntries();
    const selectedBenchmarks = getSelectedBenchmarkEntries();
    const cohortEnvelope = state.benchmarks.filter((b) => {
      const band = state.mode === '24h' ? b.band_24h : b.band_100mi;
      return band === 'negative' || band === 'even';
    });

    const ctx = {
      editionYear: state.editionYear,
      mode: state.mode,
      yMode: state.yMode,
      targetMi: state.target24hMi,
      targetHours: state.target100miS / 3600,
      activeRunners,
      selectedBenchmarks,
      cohortEnvelope,
      showEnvelope: state.showEnvelope,
      scrubHours: state.scrubHours,
      wideWidth: state.wideMode ? 1400 : null,
      paceWindow: state.paceWindow,
      paceXAxis: state.paceXAxis,
    };

    if (state.activeViz === 'foresight') {
      DSCharts.renderForesight('chartForesight', ctx);
    } else if (state.activeViz === 'cushion') {
      DSCharts.renderCushionAndRequired('chartCushion', 'chartRequired', ctx);
    } else if (state.activeViz === 'pace') {
      const stops = DSCharts.renderRollingPace('chartPace', ctx);
      const bar = document.getElementById('stopSummaryBar');
      bar.innerHTML = stops
        .map(
          (s) =>
            `<span class="stop-badge">${escapeHtml(s.name)}: ${s.stopCount} stop${s.stopCount === 1 ? '' : 's'} (~${DSDataEngine.fmtHMS(s.stopTimeSec)})</span>`
        )
        .join('');
    } else if (state.activeViz === 'milestones') {
      DSCharts.renderMilestoneTable(document.getElementById('milestoneTableMount'), ctx);
    }
  }

  // --- Tabs (modern-web-guidance compliant) ---
  function syncTabsUI() {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
    tabs.forEach((tab) => {
      const sel = tab.dataset.viz === state.activeViz;
      tab.setAttribute('aria-selected', sel ? 'true' : 'false');
      tab.toggleAttribute('focusgroupstart', sel);
      if (sel) {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    panels.forEach((panel) => {
      const match = panel.id === `panel-${state.activeViz}`;
      if (match) {
        panel.removeAttribute('hidden');
        panel.setAttribute('tabindex', '0');
      } else {
        panel.setAttribute('hidden', 'until-found');
        panel.removeAttribute('tabindex');
      }
    });
  }

  function selectTab(vizId) {
    if (!vizId || vizId === state.activeViz) return;
    state.activeViz = vizId;
    syncTabsUI();
    renderActiveViz();
    pushUrlState();
    requestAnimationFrame(() => resizeCharts());
  }

  function resizeCharts() {
    ['chartForesight', 'chartCushion', 'chartRequired', 'chartPace'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.data) {
        try { Plotly.Plots.resize(el); } catch {}
      }
    });
  }

  // --- Event Wiring ---
  function wireEvents() {
    document.getElementById('editionSelect').addEventListener('change', (e) => {
      state.scrubHours = 24.0;
      switchEdition(e.target.value, false);
    });

    document.getElementById('mode24h').addEventListener('click', () => {
      state.mode = '24h';
      state.activePresetId = null;
      renderAll();
    });
    document.getElementById('mode100mi').addEventListener('click', () => {
      state.mode = '100mi';
      state.activePresetId = null;
      renderAll();
    });

    document.getElementById('yModeTarget').addEventListener('click', () => {
      state.yMode = 'target';
      renderAll();
    });
    document.getElementById('yModeAbs').addEventListener('click', () => {
      state.yMode = 'absolute';
      renderAll();
    });
    document.getElementById('yModeShape').addEventListener('click', () => {
      state.yMode = 'shape';
      renderAll();
    });

    document.getElementById('chkCohortEnvelope').addEventListener('change', (e) => {
      state.showEnvelope = e.target.checked;
      renderActiveViz();
    });

    // Target input + slider
    const targetInput = document.getElementById('targetInput');
    const targetSlider = document.getElementById('targetSlider');
    const commitTargetInput = () => {
      state.activePresetId = null;
      if (state.mode === '24h') {
        const v = Number(targetInput.value);
        if (isFinite(v) && v >= 50 && v <= 260) {
          state.target24hMi = v;
          renderAll();
        }
      } else {
        const sec = DSDataEngine.parseTargetTimeInput(targetInput.value);
        if (sec && sec >= 36000 && sec <= 86400) {
          state.target100miS = sec;
          renderAll();
        }
      }
    };
    targetInput.addEventListener('input', commitTargetInput);
    targetInput.addEventListener('change', commitTargetInput);
    targetInput.addEventListener('blur', () => syncControlsUI());
    targetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitTargetInput(); });
    targetSlider.addEventListener('input', () => {
      state.activePresetId = null;
      if (state.mode === '24h') {
        state.target24hMi = Number(targetSlider.value);
      } else {
        state.target100miS = Math.round(Number(targetSlider.value) * 3600);
      }
      renderAll();
    });

    // Scrub slider + Play
    document.getElementById('scrubSlider').addEventListener('input', (e) => {
      state.scrubHours = Number(e.target.value);
      renderAll();
    });
    document.getElementById('btnSnapLive').addEventListener('click', () => {
      stopReplay();
      state.scrubHours = 24.0;
      renderAll();
    });
    document.getElementById('btnPlayReplay').addEventListener('click', () => {
      if (state.playTimer) {
        stopReplay();
        syncControlsUI();
      } else {
        startReplay();
      }
    });

    // Pre-race quick simulation buttons
    document.getElementById('btnSim2025').addEventListener('click', () => {
      state.scrubHours = 14.5;
      state.selectedDsPids.clear();
      switchEdition('2025', true);
    });
    document.getElementById('btnSim2021').addEventListener('click', () => {
      state.scrubHours = 16.0;
      state.target24hMi = 173.02;
      state.selectedDsPids.clear();
      switchEdition('2021', true);
    });
    document.getElementById('btnShow2026PBs').addEventListener('click', () => {
      applyStoryPreset('intl_masters_watch', false);
      state.benchFilterCat = 'ds2026_entrant_pb';
      document.querySelectorAll('.cat-chip').forEach((c) => {
        c.classList.toggle('active', c.dataset.cat === 'ds2026_entrant_pb');
      });
      renderAll();
    });

    // DS Picker filters
    document.getElementById('dsSearch').addEventListener('input', (e) => {
      state.dsSearch = e.target.value;
      renderDsPickerList();
    });
    document.querySelectorAll('.ds-sex-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.dsFilterSex = btn.dataset.sex;
        document.querySelectorAll('.ds-sex-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderDsPickerList();
      });
    });
    document.getElementById('btnTop5DS').addEventListener('click', () => {
      state.selectedDsPids.clear();
      selectTopNActive(5);
      renderAll();
    });
    document.getElementById('btnClearDS').addEventListener('click', () => {
      state.selectedDsPids.clear();
      renderAll();
    });

    // Benchmark Picker filters
    document.getElementById('benchSearch').addEventListener('input', (e) => {
      state.benchSearch = e.target.value;
      renderBenchPickerList();
    });
    document.querySelectorAll('.bench-sex-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.benchFilterSex = btn.dataset.sex;
        document.querySelectorAll('.bench-sex-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderBenchPickerList();
      });
    });
    document.querySelectorAll('.cat-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.benchFilterCat = chip.dataset.cat;
        document.querySelectorAll('.cat-chip').forEach((c) => c.classList.toggle('active', c === chip));
        renderBenchPickerList();
      });
    });
    document.getElementById('btnClearBench').addEventListener('click', () => {
      state.selectedBenchIds.clear();
      state.activePresetId = null;
      renderAll();
    });

    // Tabs + keyboard fallback + beforematch
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => selectTab(tab.dataset.viz));
      tab.addEventListener('keydown', (e) => {
        let next = null;
        if (e.key === 'ArrowRight') next = tabs[(idx + 1) % tabs.length];
        else if (e.key === 'ArrowLeft') next = tabs[(idx - 1 + tabs.length) % tabs.length];
        else if (e.key === 'Home') next = tabs[0];
        else if (e.key === 'End') next = tabs[tabs.length - 1];
        if (next) {
          e.preventDefault();
          next.focus();
          selectTab(next.dataset.viz);
        }
      });
    });
    document.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
      panel.addEventListener('beforematch', () => {
        selectTab(panel.id.replace('panel-', ''));
      });
    });

    // Pace options
    document.getElementById('paceWindowSelect').addEventListener('change', (e) => {
      state.paceWindow = Number(e.target.value);
      renderActiveViz();
    });
    document.getElementById('paceXSelect').addEventListener('change', (e) => {
      state.paceXAxis = e.target.value;
      renderActiveViz();
    });

    // Wide mode toggle
    document.getElementById('btnWideForesight').addEventListener('click', () => {
      state.wideMode = !state.wideMode;
      const wrap = document.getElementById('foresightWrap');
      const chart = document.getElementById('chartForesight');
      const btn = document.getElementById('btnWideForesight');
      if (state.wideMode) {
        wrap.style.overflowX = 'auto';
        chart.style.width = '1400px';
        Plotly.relayout('chartForesight', { width: 1400 });
        btn.textContent = '⤢ Fit to screen';
      } else {
        wrap.style.overflowX = '';
        chart.style.width = '';
        Plotly.relayout('chartForesight', { width: null, autosize: true });
        Plotly.Plots.resize('chartForesight');
        btn.textContent = '↔ Wide mode';
      }
    });

    // Broadcast view toggle
    document.getElementById('btnBroadcast').addEventListener('click', () => {
      state.broadcastMode = !state.broadcastMode;
      syncControlsUI();
      requestAnimationFrame(() => resizeCharts());
    });

    // Refresh Now
    document.getElementById('btnRefreshNow').addEventListener('click', () => {
      if (state.editionYear === '2026') {
        liveClient.refreshSnapshot(true);
      }
    });

    // Settings dialog
    const dlg = document.getElementById('settingsDialog');
    document.getElementById('btnSettings').addEventListener('click', () => {
      document.getElementById('corsProxyInput').value = liveClient.corsProxy;
      updateSettingsDebug();
      dlg.showModal();
    });
    document.getElementById('btnSaveProxy').addEventListener('click', () => {
      liveClient.setCorsProxy(document.getElementById('corsProxyInput').value);
      updateSettingsDebug();
      if (state.editionYear === '2026') liveClient.refreshSnapshot(true);
    });
    document.getElementById('manualJsonInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        liveClient.importManualJson(data);
        dlg.close();
      } catch (err) {
        window.alert('Invalid JSON snapshot: ' + err.message);
      }
    });
  }

  function updateSettingsDebug() {
    const el = document.getElementById('syncDebugInfo');
    if (!el) return;
    const s = state.liveStatus;
    el.textContent =
      `Event: ${state.editionYear} | WebSocket: ${s.wsStatus} (${s.wsMessageCount} msgs) | ` +
      `Snapshot: ${s.snapshotStatus} | Last Sync: ${s.lastSyncAt || 'never'}`;
  }

  function startReplay() {
    if (state.scrubHours >= 24.0) state.scrubHours = 1.0;
    state.playTimer = setInterval(() => {
      state.scrubHours = Math.min(24.0, state.scrubHours + 0.5);
      renderAll();
      if (state.scrubHours >= 24.0) {
        stopReplay();
        syncControlsUI();
      }
    }, 450);
    syncControlsUI();
  }

  function stopReplay() {
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = null;
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
