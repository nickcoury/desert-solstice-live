// Main application state, controls, URL sync, tab management, and reactive rendering.
// Depends on DSDataEngine, AravaipaLiveClient, DSCharts, and Plotly.

(function () {
  'use strict';

  // Conditional Popover API polyfill (only when native support is missing)
  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    import('https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js').catch(() => {});
  }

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
    entrantHistory: {},

    editionYear: '2026',
    mode: '24h', // '24h' | '100mi'
    yMode: 'target', // 'target' | 'absolute' | 'shape'
    xWindow: 'auto', // 'auto' | 'live' | 'full'
    zoomResetSeq: 0,
    target24hMi: 160.0,
    target100miS: 43200, // 12:00:00
    scrubHours: 24.0, // 24.0 = full / LIVE
    showEnvelope: false,
    activeViz: 'foresight',
    paceWindow: 3,
    paceXAxis: 'miles',
    wideMode: false,
    showLineLabels: true,
    hudMode: 'compact', // 'compact' | 'detailed' | 'hidden'
    cinemaMode: false,
    sidebarDocked: false,
    pickerTab: 'all', // 'all' | 'ds' | 'bench'
    preRaceDismissed: false,

    hasExplicitUrlTraces: false,
    userModifiedSelection: false,
    didAutoSelectLive2026: false,
    didInitialLiveSync: false,
    liveRenderTimer: null,
    urlPushTimer: null,
    lastLiveSignature: '',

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
    toastTimer: null,
    peekHideTimer: null,
    cmdSelectedIdx: 0,
    cmdItems: [],
    liveStatus: { wsStatus: 'idle', snapshotStatus: 'bundled', lastSyncAt: null, wsMessageCount: 0 },
  };

  function isMobileViewport() {
    return window.innerWidth < 860;
  }

  function isMobilePlot() {
    return window.innerWidth < 768;
  }

  function maybeApplyInitialLiveSelection(snap) {
    const hasAnyLaps = (snap?.runners || []).some((r) => (r.laps || []).length > 0);
    if (hasAnyLaps && !state.didAutoSelectLive2026) {
      state.didAutoSelectLive2026 = true;
      if (!state.hasExplicitUrlTraces && !state.userModifiedSelection) {
        state.selectedDsPids.clear();
        selectTopNActive(4);
        const refId = state.mode === '100mi' ? 'db_1001' : 'db_929';
        state.selectedBenchIds.clear();
        if (state.benchById.has(refId)) state.selectedBenchIds.add(refId);
        state.activePresetId = null;
        return true;
      }
    }
    return false;
  }

  function getSelectedLiveSignature() {
    const ed = getActiveEdition();
    const byPid = new Map((ed.runners || []).map((r) => [Number(r.pid), r]));
    const parts = [];
    for (const pid of state.selectedDsPids) {
      const r = byPid.get(Number(pid));
      if (!r) continue;
      const laps = r.laps || [];
      const last = laps.length ? `${laps[laps.length - 1][0]}:${laps[laps.length - 1][1]}` : '0';
      parts.push(`${pid}:${laps.length}:${last}:${r.place ?? ''}:${r.status ?? ''}`);
    }
    return `${state.editionYear}|${state.mode}|${parts.join(',')}`;
  }

  function isBenchVisibleInMode(b, mode) {
    if (!b) return false;
    if (mode === '24h') return !!(b.has_24h || b.has_100mi || (b.pts && b.pts.length));
    return !!(b.has_100mi || b.t_100mi_s || (b.pts && b.pts.length && b.pts[b.pts.length - 1][1] >= 160750));
  }

  function renderLiveUpdate() {
    updatePreRaceBanner();
    const activeCount = state.selectedDsPids.size + Array.from(state.selectedBenchIds).filter((id) => {
      return isBenchVisibleInMode(state.benchById.get(id), state.mode);
    }).length;
    const countPill = document.getElementById('activeCountPill');
    if (countPill) countPill.textContent = String(activeCount);

    const pickerOpen = state.sidebarDocked || !!document.getElementById('pickerDrawer')?.open;
    if (pickerOpen && document.activeElement?.id !== 'dsSearch') {
      renderDsPickerList();
    }

    const sig = getSelectedLiveSignature();
    if (sig === state.lastLiveSignature) return;
    state.lastLiveSignature = sig;

    const kpiStrip = document.getElementById('kpiStrip');
    const chipsBar = document.getElementById('activeChipsBar');
    const prevKpiLeft = kpiStrip ? kpiStrip.scrollLeft : 0;
    const prevChipsLeft = chipsBar ? chipsBar.scrollLeft : 0;
    renderActiveChipsAndKpis();
    if (kpiStrip) kpiStrip.scrollLeft = prevKpiLeft;
    if (chipsBar) chipsBar.scrollLeft = prevChipsLeft;
    syncXWinUI();
    renderActiveViz();
  }

  const liveClient = new AravaipaLiveClient({
    onUpdate: (updatedSnap) => {
      state.editions[String(updatedSnap.year || state.editionYear)] = updatedSnap;
      if (state.editionYear !== '2026') return;
      if (!state.didInitialLiveSync) {
        state.didInitialLiveSync = true;
        const autoPicked = maybeApplyInitialLiveSelection(updatedSnap);
        if (autoPicked) {
          renderLiveUpdate();
        } else {
          renderLiveUpdate();
        }
        return;
      }
      if (!state.liveRenderTimer) {
        state.liveRenderTimer = setTimeout(() => {
          state.liveRenderTimer = null;
          if (state.editionYear !== '2026') return;
          maybeApplyInitialLiveSelection(state.editions['2026']);
          renderLiveUpdate();
        }, 1400);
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
      const [benchResp, edResp, histData] = await Promise.all([
        fetch('data/benchmarks.json?v=10'),
        fetch('data/ds_editions.json?v=10'),
        fetch('data/entrant_history.json?v=10').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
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
      state.entrantHistory = histData || {};
      for (const rec of Object.values(state.entrantHistory)) {
        for (const item of rec.items || []) {
          if (item && item.id) state.benchById.set(item.id, item);
        }
      }
      state.editions = edData || {};

      populateEditionSelect();
      renderStoryPresets();
      applyUrlParamsOrDefaults();
      wireEvents();
      setupResizeObserver();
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
    if (params.get('xwin') === 'live' || params.get('xwin') === 'full') {
      state.xWindow = params.get('xwin');
    }
    if (params.get('ds')) {
      params.get('ds').split(',').filter(Boolean).forEach((id) => state.selectedDsPids.add(Number(id)));
    }
    if (params.get('ref')) {
      params.get('ref').split(',').filter((id) => state.benchById.has(id)).forEach((id) => state.selectedBenchIds.add(id));
    }

    // Default curated view on first visit when no explicit trace/edition URL params are present
    const hasExplicitTraces = params.has('ref') || params.has('ds') || params.has('event');
    state.hasExplicitUrlTraces = hasExplicitTraces;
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
    if (state.xWindow === 'full') params.set('xwin', 'full');
    if (Math.abs(state.target24hMi - 160.0) > 0.01) params.set('t24', state.target24hMi.toFixed(2));
    if (state.target100miS !== 43200) params.set('t100', String(Math.round(state.target100miS)));
    if (state.scrubHours < 24.0) params.set('scrub', String(state.scrubHours));
    if (state.activeViz !== 'foresight') params.set('viz', state.activeViz);
    if (state.selectedDsPids.size) params.set('ds', Array.from(state.selectedDsPids).join(','));
    if (state.selectedBenchIds.size) params.set('ref', Array.from(state.selectedBenchIds).join(','));
    const qs = params.toString();
    const nextUrl = window.location.pathname + (qs ? `?${qs}` : '');
    const currentUrl = window.location.pathname + window.location.search;
    if (nextUrl !== currentUrl) {
      history.replaceState(null, '', nextUrl);
    }
  }

  function schedulePushUrlState(delayMs = 250) {
    if (state.urlPushTimer) clearTimeout(state.urlPushTimer);
    state.urlPushTimer = setTimeout(() => {
      state.urlPushTimer = null;
      pushUrlState();
    }, delayMs);
  }

  function switchEdition(year, preserveSelection = false) {
    state.editionYear = String(year);
    document.getElementById('editionSelect').value = state.editionYear;

    if (!preserveSelection) {
      state.selectedDsPids.clear();
      state.customTargets24h.clear();
      state.customTargets100mi.clear();
      state.userModifiedSelection = false;
    }

    const ed = state.editions[state.editionYear];
    if (state.editionYear === '2026' && ed) {
      state.didInitialLiveSync = false;
      liveClient.start(ed);
      maybeApplyInitialLiveSelection(ed);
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

  function isolateRunnerCareer(pid, keepTarget = false) {
    const numPid = Number(pid);
    const rec = state.entrantHistory[String(numPid)];
    const items = rec?.items || [];
    state.userModifiedSelection = true;
    state.activePresetId = null;
    state.selectedDsPids.clear();
    state.selectedDsPids.add(numPid);
    state.selectedBenchIds.clear();
    state.customTargets24h.delete(numPid);
    state.customTargets100mi.delete(numPid);

    if (items.length) {
      for (const it of items) {
        if (it && it.id) state.selectedBenchIds.add(it.id);
      }
      if (!keepTarget) {
        const hasFull24 = items.some((it) => it.has_24h);
        if (hasFull24 && rec.best_24h_mi) {
          state.target24hMi = Number(rec.best_24h_mi);
        }
        if (rec.best_100mi_s) {
          state.target100miS = Math.round(Number(rec.best_100mi_s));
        }
      }
    }

    const dlg = document.getElementById('pickerDrawer');
    if (!state.sidebarDocked && dlg?.open) dlg.close();

    state.zoomResetSeq++;
    renderAll();

    const visibleCount = items.filter((it) => isBenchVisibleInMode(it, state.mode)).length;
    const runnerName = rec?.name || 'Athlete';
    const hasFull24 = items.some((it) => it.has_24h);
    const tgtNote = !keepTarget
      ? (state.mode === '24h' && hasFull24 && rec?.best_24h_mi
          ? ` · PB ${Number(rec.best_24h_mi).toFixed(2)} mi`
          : state.mode === '100mi' && rec?.best_100mi_s
            ? ` · PB ${DSDataEngine.fmtHMS(rec.best_100mi_s)}`
            : '')
      : '';
    showToast(`${runnerName} · vs ${visibleCount} career best${visibleCount === 1 ? '' : 's'}${tgtNote}`);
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
    if (shouldRender) {
      state.userModifiedSelection = true;
      state.xWindow = 'full';
      renderAll();
    }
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
  function renderAll(opts = {}) {
    syncControlsUI();
    updatePreRaceBanner();
    renderStoryPresets();
    renderDsPickerList();
    renderBenchPickerList();
    renderActiveChipsAndKpis();
    renderActiveViz();
    state.lastLiveSignature = getSelectedLiveSignature();
    if (opts.debounceUrl) schedulePushUrlState(250);
    else if (!opts.skipUrl) pushUrlState();
  }

  function getLiveMaxProgress(activeRunners) {
    let maxLiveH = 0;
    let maxLiveMi = 0;
    for (const item of activeRunners || []) {
      const pts = item.points || [];
      if (!pts.length) continue;
      const last = pts[pts.length - 1];
      if (last.t / 3600 > maxLiveH) maxLiveH = last.t / 3600;
      if (last.d_mi > maxLiveMi) maxLiveMi = last.d_mi;
    }
    return { maxLiveH, maxLiveMi };
  }

  function computeLiveHorizon(activeRunners) {
    if (state.editionYear !== '2026' || state.scrubHours < 23.99 || !activeRunners || !activeRunners.length) {
      return null;
    }
    const { maxLiveH, maxLiveMi } = getLiveMaxProgress(activeRunners);
    const rawMax = state.mode === '24h' ? maxLiveH : maxLiveMi;
    const fullLimit = state.mode === '24h' ? 21.5 : 88;
    const isInProgress = rawMax > 0 && rawMax < fullLimit;
    const effectiveLive =
      (state.xWindow === 'live' && rawMax > 0 && rawMax < (state.mode === '24h' ? 23.2 : 96)) ||
      (state.xWindow === 'auto' && isInProgress);
    if (!effectiveLive) return null;
    if (state.mode === '24h') {
      return Math.min(24, Math.max(2.0, Math.ceil((maxLiveH * 1.25 + 0.15) * 2) / 2));
    }
    return Math.min(100, Math.max(10, Math.ceil((maxLiveMi * 1.25 + 1) / 5) * 5));
  }

  function getViewCycleState(activeRunners, selectedBenchmarks) {
    const active = activeRunners ?? getActiveRunnerEntries();
    const benches = selectedBenchmarks ?? getSelectedBenchmarkEntries();
    const has24h = benches.length === 0 || benches.some((b) => !!b.has_24h);
    const has100mi = benches.length === 0 || benches.some((b) => isBenchVisibleInMode(b, '100mi'));

    let liveMode = null;
    if (state.editionYear === '2026' && state.scrubHours >= 23.99 && active.length > 0) {
      const { maxLiveH, maxLiveMi } = getLiveMaxProgress(active);
      if (has24h && maxLiveH > 0 && maxLiveH < 23.2) {
        liveMode = '24h';
      } else if (has100mi && maxLiveMi > 0 && maxLiveMi < 96) {
        liveMode = '100mi';
      }
    }

    const steps = [];
    if (liveMode) steps.push('live');
    if (has100mi) steps.push('100mi');
    if (has24h) steps.push('24h');
    if (!steps.length) steps.push(state.mode);

    const curHorizon = computeLiveHorizon(active);
    const currentStep = curHorizon != null ? 'live' : state.mode;
    return { steps, currentStep, curHorizon, liveMode, has100mi, has24h };
  }

  function syncXWinUI() {
    const { steps, currentStep, curHorizon, liveMode, has100mi, has24h } = getViewCycleState();
    const stepLabels = { live: 'Live', '100mi': '100 mi', '24h': '24h' };
    const cycleTitle = steps.length > 1
      ? `Cycle view: ${steps.map((s) => stepLabels[s]).join(' → ')} (Z)`
      : `Full ${stepLabels[steps[0]]} (only ${stepLabels[steps[0]]} refs loaded)`;
    const isSingleLocked = steps.length === 1 && currentStep === steps[0];

    document.querySelectorAll('.xwin-toggle-btn').forEach((btn) => {
      btn.classList.toggle('toggle-active', currentStep === 'live');
      btn.disabled = isSingleLocked;
      btn.title = cycleTitle;
      if (currentStep === 'live') {
        btn.textContent = `🔍 Live (${state.mode === '24h' ? curHorizon + 'h' : curHorizon + ' mi'})`;
      } else if (currentStep === '100mi') {
        btn.textContent = '↔ 100 mi';
      } else {
        btn.textContent = '↔ 24h';
      }
    });
    document.querySelectorAll('[data-ctx-view]').forEach((btn) => {
      const target = btn.dataset.ctxView;
      btn.classList.toggle('active', target === currentStep);
      btn.disabled = (target === 'live' && !liveMode) || (target === '100mi' && !has100mi) || (target === '24h' && !has24h);
    });
  }

  function applyViewStep(step) {
    const { liveMode } = getViewCycleState();
    state.activePresetId = null;
    if (step === 'live') {
      if (liveMode) state.mode = liveMode;
      state.xWindow = 'live';
    } else if (step === '100mi') {
      state.mode = '100mi';
      state.xWindow = 'full';
    } else if (step === '24h') {
      state.mode = '24h';
      state.xWindow = 'full';
    }
    state.zoomResetSeq++;
    renderAll();
    const nextHorizon = computeLiveHorizon(getActiveRunnerEntries());
    if (step === 'live' && nextHorizon != null) {
      showToast(`View → Live (${state.mode === '24h' ? nextHorizon + 'h' : nextHorizon + ' mi'})`);
    } else if (step === '100mi') {
      showToast('View → Full 100 mi');
    } else {
      showToast('View → Full 24h');
    }
  }

  function toggleXWindow() {
    const { steps, currentStep } = getViewCycleState();
    if (!steps.length) return;
    const idx = steps.indexOf(currentStep);
    const nextStep = idx >= 0 ? steps[(idx + 1) % steps.length] : steps[0];
    if (nextStep === currentStep) return;
    applyViewStep(nextStep);
  }

  function syncControlsUI() {
    document.getElementById('mode24h').classList.toggle('active', state.mode === '24h');
    document.getElementById('mode100mi').classList.toggle('active', state.mode === '100mi');
    document.getElementById('topMode24h')?.classList.toggle('active', state.mode === '24h');
    document.getElementById('topMode100mi')?.classList.toggle('active', state.mode === '100mi');
    document.getElementById('yModeTarget').classList.toggle('active', state.yMode === 'target');
    document.getElementById('yModeAbs').classList.toggle('active', state.yMode === 'absolute');
    document.getElementById('yModeShape').classList.toggle('active', state.yMode === 'shape');
    document.querySelectorAll('.ymode-mirror-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.ymode === state.yMode);
    });
    document.getElementById('chkCohortEnvelope').checked = state.showEnvelope;

    const btnLabels = document.getElementById('btnLineLabels');
    if (btnLabels) {
      btnLabels.classList.toggle('toggle-active', state.showLineLabels);
      btnLabels.setAttribute('aria-pressed', String(state.showLineLabels));
    }

    const btnHud = document.getElementById('btnHudMode');
    if (btnHud) {
      const lbl = state.hudMode === 'compact' ? 'Compact' : state.hudMode === 'detailed' ? 'Full' : 'Off';
      btnHud.textContent = `HUD: ${lbl}`;
    }

    const btnCinema = document.getElementById('btnCinema');
    if (btnCinema) {
      btnCinema.classList.toggle('active', state.cinemaMode);
      btnCinema.setAttribute('aria-pressed', String(state.cinemaMode));
    }
    document.body.classList.toggle('cinema-mode', state.cinemaMode);

    const btnDock = document.getElementById('btnDockSidebar');
    if (btnDock) {
      btnDock.textContent = state.sidebarDocked ? '↩ Float' : '📌 Dock';
      btnDock.title = state.sidebarDocked ? 'Return sidebar to slide-over drawer (D)' : 'Pin sidebar left (D)';
    }

    const activeCount = state.selectedDsPids.size + Array.from(state.selectedBenchIds).filter((id) => {
      return isBenchVisibleInMode(state.benchById.get(id), state.mode);
    }).length;
    const countPill = document.getElementById('activeCountPill');
    if (countPill) countPill.textContent = String(activeCount);

    const topTarget = document.getElementById('topTargetSummary');
    const chartTargetBadge = document.getElementById('chartTargetBadge');
    if (state.mode === '24h') {
      const tStr = state.target24hMi.toFixed(2).replace(/\.00$/, '.0');
      if (topTarget) topTarget.textContent = `${tStr} mi`;
      if (chartTargetBadge) chartTargetBadge.textContent = `Target: ${tStr} mi (${DSDataEngine.fmtPace(DSDataEngine.DAY_S / state.target24hMi)}/mi)`;
    } else {
      const tStr = DSDataEngine.fmtHMS(state.target100miS);
      if (topTarget) topTarget.textContent = tStr;
      if (chartTargetBadge) chartTargetBadge.textContent = `Target: ${tStr} (${DSDataEngine.fmtPace(state.target100miS / 100.0)}/mi)`;
    }

    const topReplay = document.getElementById('topReplaySummary');
    if (topReplay) {
      const clk = state.scrubHours >= 24.0
        ? (state.editionYear === '2026' ? 'LIVE' : 'Full')
        : `@ ${state.scrubHours.toFixed(1)}h`;
      topReplay.textContent = `DS ${state.editionYear} · ${clk}`;
    }

    const foresightNote = document.getElementById('foresightNote');
    if (foresightNote) {
      if (state.yMode === 'absolute') {
        foresightNote.textContent = 'Cumulative distance (24h) or elapsed time (100mi) from 0 vs yellow diagonal Target schedule.';
      } else if (state.yMode === 'shape') {
        foresightNote.textContent = 'Ahead (+) or behind (−) each completed runner\'s own even avg pace (0 at start & finish).';
      } else {
        foresightNote.textContent = 'Ahead (+) or behind (−) even Target schedule from 0. Positive splits arch up then bend down; negative splits dip then climb.';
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
          showToast(`Target → ${state.target24hMi.toFixed(2).replace(/\.00$/, '.0')} mi`);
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
          showToast(`Target → ${DSDataEngine.fmtHMS(state.target100miS)}`);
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

    syncPickerTabsUI();
    syncContextMenuUI();
    syncXWinUI();
    syncTabsUI();
  }

  function syncPickerTabsUI() {
    const content = document.getElementById('pickerContent');
    const dsSec = document.getElementById('dsPickerSection');
    const benchSec = document.getElementById('benchPickerSection');
    if (dsSec) dsSec.hidden = state.pickerTab === 'bench';
    if (benchSec) benchSec.hidden = state.pickerTab === 'ds';
    if (content) content.classList.toggle('single-section', state.pickerTab !== 'all');
    document.querySelectorAll('.picker-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.pickerTab === state.pickerTab);
    });
  }

  function syncContextMenuUI() {
    const ctxTarget = document.getElementById('ctxTargetInput');
    if (ctxTarget && document.activeElement !== ctxTarget) {
      ctxTarget.value = state.mode === '24h'
        ? state.target24hMi.toFixed(2).replace(/\.00$/, '.0')
        : DSDataEngine.fmtHMS(state.target100miS);
    }
    const ctxChips = document.getElementById('ctxTargetChips');
    if (ctxChips) {
      if (state.mode === '24h') {
        const quick = [
          { label: '150', val: 150 },
          { label: '160', val: 160 },
          { label: '167.84 W NR', val: 167.84 },
          { label: '173.02 M NR', val: 173.02 },
        ];
        ctxChips.innerHTML = quick.map((p) => `<button type="button" class="preset-chip" data-ctx-val="${p.val}">${p.label}</button>`).join('');
        ctxChips.querySelectorAll('[data-ctx-val]').forEach((btn) => {
          btn.addEventListener('click', () => {
            state.target24hMi = Number(btn.dataset.ctxVal);
            state.activePresetId = null;
            renderAll();
            showToast(`Target → ${state.target24hMi.toFixed(2).replace(/\.00$/, '.0')} mi`);
          });
        });
      } else {
        const quick = [
          { label: '11:19:09', sec: 40749 },
          { label: '11:47:22', sec: 42442 },
          { label: '12:00:00', sec: 43200 },
          { label: '13:02:17', sec: 46937 },
        ];
        ctxChips.innerHTML = quick.map((p) => `<button type="button" class="preset-chip" data-ctx-sec="${p.sec}">${p.label}</button>`).join('');
        ctxChips.querySelectorAll('[data-ctx-sec]').forEach((btn) => {
          btn.addEventListener('click', () => {
            state.target100miS = Number(btn.dataset.ctxSec);
            state.activePresetId = null;
            renderAll();
            showToast(`Target → ${DSDataEngine.fmtHMS(state.target100miS)}`);
          });
        });
      }
    }
    document.querySelectorAll('[data-ctx-viz]').forEach((b) => b.classList.toggle('active', b.dataset.ctxViz === state.activeViz));
    document.querySelectorAll('[data-ctx-mode]').forEach((b) => b.classList.toggle('active', b.dataset.ctxMode === state.mode));
    document.querySelectorAll('[data-ctx-ymode]').forEach((b) => b.classList.toggle('active', b.dataset.ctxYmode === state.yMode));
    const lblBtn = document.querySelector('[data-ctx-action="labels"]');
    if (lblBtn) lblBtn.classList.toggle('active', state.showLineLabels);
    const corBtn = document.querySelector('[data-ctx-action="corridor"]');
    if (corBtn) corBtn.classList.toggle('active', state.showEnvelope);
    const hudBtn = document.querySelector('[data-ctx-action="hud"]');
    if (hudBtn) hudBtn.classList.toggle('active', state.hudMode !== 'hidden');
    const cinBtn = document.querySelector('[data-ctx-action="cinema"]');
    if (cinBtn) cinBtn.classList.toggle('active', state.cinemaMode);
    const dockBtn = document.querySelector('[data-ctx-action="dock"]');
    if (dockBtn) dockBtn.classList.toggle('active', state.sidebarDocked);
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
    banner.hidden = state.preRaceDismissed || !(state.editionYear === '2026' && !hasLaps);
  }

  function updateLiveStatusBadge() {
    const pill = document.getElementById('liveBadge');
    const txt = document.getElementById('liveBadgeText');
    pill.className = 'status-pill';

    if (state.editionYear !== '2026') {
      pill.classList.add('status-archive');
      txt.textContent = state.scrubHours < 24.0
        ? `Replay ${state.scrubHours.toFixed(1)}h`
        : `${state.editionYear} Archive`;
      return;
    }

    const { wsStatus, snapshotStatus } = state.liveStatus;
    if (wsStatus === 'connected') {
      pill.classList.add('status-live');
      txt.textContent = `LIVE`;
    } else if (wsStatus === 'connecting') {
      pill.classList.add('status-warn');
      txt.textContent = `Connecting`;
    } else {
      pill.classList.add('status-warn');
      txt.textContent = snapshotStatus === 'bundled' ? 'Pre-Race' : `Sync`;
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
    const prevListScroll = listEl.scrollTop;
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

        const histRec = state.editionYear === '2026' ? state.entrantHistory[String(pid)] : null;
        const histCount = histRec?.items?.length || 0;
        const careerBtnHtml = histCount
          ? `<button type="button" class="career-btn ds-career-btn" data-career-pid="${pid}" title="Isolate ${escapeHtml(r.name)} vs ${histCount} career best${histCount === 1 ? '' : 's'} (Shift+click keeps current target)">Career (${histCount})</button>`
          : '';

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
          rightHtml = `<span class="item-mark">${mark}</span><div class="item-right-actions"><span>${sub}</span>${careerBtnHtml}<button type="button" class="solo-btn ds-solo-btn" data-solo-pid="${pid}" title="Show only ${escapeHtml(r.name)}">Solo</button></div>`;
        } else {
          const pbs = state.pbByEntrantPid.get(pid) || [];
          rightHtml = `<span>Pre-race</span><div class="item-right-actions">` +
            (careerBtnHtml || (pbs.length ? `<button type="button" class="pb-btn" data-pb-pid="${pid}" title="Plot ${escapeHtml(r.name)}'s historical benchmark">Plot PB</button>` : '')) +
            `</div>`;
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
    listEl.scrollTop = prevListScroll;

    listEl.querySelectorAll('.ds-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const pid = Number(chk.dataset.pid);
        state.userModifiedSelection = true;
        if (chk.checked) state.selectedDsPids.add(pid);
        else state.selectedDsPids.delete(pid);
        renderAll();
      });
    });

    listEl.querySelectorAll('.pb-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.userModifiedSelection = true;
        const pid = Number(btn.dataset.pbPid);
        const pbs = state.pbByEntrantPid.get(pid) || [];
        for (const pb of pbs) {
          state.selectedBenchIds.add(pb.id);
        }
        renderAll();
      });
    });

    listEl.querySelectorAll('.ds-career-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        isolateRunnerCareer(Number(btn.dataset.careerPid), e.shiftKey);
      });
    });

    listEl.querySelectorAll('.ds-solo-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.userModifiedSelection = true;
        const pid = Number(btn.dataset.soloPid);
        state.selectedDsPids.clear();
        state.selectedDsPids.add(pid);
        if (!e.shiftKey) state.selectedBenchIds.clear();
        renderAll();
        showToast('Solo athlete');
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
    const prevBenchScroll = listEl.scrollTop;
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
              <div class="item-right-actions">
                ${spTxt ? `<span class="pill ${spCls}">${spTxt}</span>` : ''}
                <button type="button" class="solo-btn bench-solo-btn" data-solo-bid="${b.id}" title="Show only ${escapeHtml(b.name)} (${b.year})">Solo</button>
              </div>
            </div>
          </label>
        `;
      })
      .join('');
    listEl.scrollTop = prevBenchScroll;

    listEl.querySelectorAll('.bench-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const bid = chk.dataset.bid;
        state.userModifiedSelection = true;
        state.activePresetId = null;
        if (chk.checked) state.selectedBenchIds.add(bid);
        else state.selectedBenchIds.delete(bid);
        renderAll();
      });
    });

    listEl.querySelectorAll('.bench-solo-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.userModifiedSelection = true;
        const bid = btn.dataset.soloBid;
        state.activePresetId = null;
        state.selectedBenchIds.clear();
        state.selectedBenchIds.add(bid);
        if (!e.shiftKey) state.selectedDsPids.clear();
        renderAll();
        showToast('Solo benchmark');
      });
    });
  }

  function renderActiveChipsAndKpis() {
    const activeEntries = getActiveRunnerEntries();
    const benchEntries = getSelectedBenchmarkEntries().filter((b) =>
      isBenchVisibleInMode(b, state.mode)
    );
    const chipsBar = document.getElementById('activeChipsBar');
    const kpiStrip = document.getElementById('kpiStrip');

    kpiStrip.className = `kpi-strip${state.hudMode === 'hidden' ? ' hud-hidden' : state.hudMode === 'compact' ? ' hud-compact' : ''}`;

    const activeWithData = activeEntries.filter((x) => x.points.length > 0);
    const showActiveCards = activeWithData.length > 0;
    const cardIdsDs = new Set(showActiveCards ? activeWithData.slice(0, 4).map((x) => Number(x.runner.pid)) : []);
    const cardIdsBench = new Set(!showActiveCards ? benchEntries.slice(0, 4).map((b) => b.id) : []);

    // Overflow chips (only items not already represented by a visible KPI card)
    const chips = [];
    if (state.hudMode === 'hidden' || !showActiveCards || activeEntries.length > 4 || benchEntries.length > 0) {
      activeEntries.forEach((item, idx) => {
        const pid = Number(item.runner.pid);
        if (state.hudMode !== 'hidden' && cardIdsDs.has(pid)) return;
        const color = DSCharts.LIVE_COLORS[idx % DSCharts.LIVE_COLORS.length];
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
        if (state.hudMode !== 'hidden' && cardIdsBench.has(b.id)) return;
        const color = DSCharts.REF_COLORS[idx % DSCharts.REF_COLORS.length];
        const mark = state.mode === '24h'
          ? (b.has_24h && b.final_24h_mi != null
              ? `${b.final_24h_mi} mi`
              : `100mi · ${DSDataEngine.fmtHMS(b.t_100mi_s)}`)
          : DSDataEngine.fmtHMS(b.t_100mi_s || DSDataEngine.interpolateTimeAtDist(DSDataEngine.normalizePoints(b, 400), DSDataEngine.TARGET_100MI_M));
        const chipLabel = b.short_label || `${b.name} '${String(b.year).slice(-2)}`;
        chips.push(
          `<span class="trace-chip">` +
          `<span class="swatch" style="background:${color}"></span>` +
          `<span>${escapeHtml(chipLabel)} (${mark})</span>` +
          `<button type="button" class="chip-remove" data-rm-bench="${b.id}" aria-label="Remove ${escapeHtml(chipLabel)}">×</button>` +
          `</span>`
        );
      });
    }

    chipsBar.innerHTML = chips.join('');
    chipsBar.hidden = chips.length === 0;

    const wireCardAndChipActions = (root) => {
      root.querySelectorAll('[data-rm-ds]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.userModifiedSelection = true;
          state.selectedDsPids.delete(Number(btn.dataset.rmDs));
          renderAll();
        });
      });
      root.querySelectorAll('[data-rm-bench]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.userModifiedSelection = true;
          state.selectedBenchIds.delete(btn.dataset.rmBench);
          state.activePresetId = null;
          renderAll();
        });
      });
      root.querySelectorAll('.kpi-career-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          isolateRunnerCareer(Number(btn.dataset.careerPid), e.shiftKey);
        });
      });
      root.querySelectorAll('.chip-target-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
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
    };

    wireCardAndChipActions(chipsBar);

    const renderKpiCard = (title, color, s, opts = {}) => {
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
        ? `Stop ${s.stoppedAtH.toFixed(1)}h`
        : `${state.mode === '24h' ? s.distMi.toFixed(1) + ' mi' : (s.finished100 ? '100 mi ✓ ' : s.distMi.toFixed(1) + ' mi · ') + DSDataEngine.fmtHMS(s.elapsedS)}`;
      const rmBtn = opts.rmDsPid != null
        ? `<button type="button" class="chip-remove" data-rm-ds="${opts.rmDsPid}" aria-label="Remove ${escapeHtml(title)}">×</button>`
        : `<button type="button" class="chip-remove" data-rm-bench="${opts.rmBenchId}" aria-label="Remove ${escapeHtml(title)}">×</button>`;
      const targetPill = opts.rmDsPid != null
        ? `<button type="button" class="chip-target-btn" data-pid="${opts.rmDsPid}" title="Set custom target">vs ${opts.targetLabel}</button>`
        : '';
      const careerPill = opts.careerCount > 0
        ? `<button type="button" class="career-btn kpi-career-btn" data-career-pid="${opts.rmDsPid}" title="Isolate ${escapeHtml(title)} vs ${opts.careerCount} career best${opts.careerCount === 1 ? '' : 's'} (Shift+click keeps current target)">Career (${opts.careerCount})</button>`
        : '';

      if (state.hudMode === 'compact') {
        return `
          <div class="kpi-card" style="border-left-color:${color}">
            <div class="kpi-head">
              <div class="kpi-name-wrap">
                <span class="kpi-name">${escapeHtml(title)}</span>
                <span class="kpi-sub">${statusSub}${opts.extraSub || ''}</span>
              </div>
              <div class="kpi-actions">${careerPill}${targetPill}${rmBtn}</div>
            </div>
            <div class="kpi-compact-row">
              <span class="kpi-big ${isAhead ? 'ahead' : 'behind'}">${bankTxt}</span>
              <span class="kpi-inline-stats">Avg ${DSDataEngine.fmtPace(s.avgPace)} · Last5 ${DSDataEngine.fmtPace(s.recentPace)}</span>
            </div>
          </div>
        `;
      }

      return `
        <div class="kpi-card" style="border-left-color:${color}">
          <div class="kpi-head">
            <div class="kpi-name-wrap">
              <span class="kpi-name">${escapeHtml(title)}</span>
              <span class="kpi-sub">${statusSub}${opts.extraSub || ''}</span>
            </div>
            <div class="kpi-actions">${careerPill}${targetPill}${rmBtn}</div>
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

    const ed = getActiveEdition();
    const cutoff = getScrubCutoff();
    const refClockS = getReferenceClockS(ed, cutoff);

    if (showActiveCards) {
      kpiStrip.innerHTML = activeWithData
        .slice(0, 4)
        .map((item, idx) => {
          const pid = Number(item.runner.pid);
          const color = DSCharts.LIVE_COLORS[idx % DSCharts.LIVE_COLORS.length];
          const anchorMi = item.customTargetMi ?? state.target24hMi;
          const anchorH = item.customTargetH ?? (state.target100miS / 3600);
          const s = DSDataEngine.computeRunnerSummary(item.points, {
            mode: state.mode,
            anchorMi,
            anchorH,
            referenceClockS: refClockS,
          });
          const tLabel = state.mode === '24h'
            ? `${anchorMi.toFixed(1)}`
            : DSDataEngine.fmtHMS(state.customTargets100mi.get(pid) ?? state.target100miS);
          const careerCount = state.editionYear === '2026' ? (state.entrantHistory[String(pid)]?.items?.length || 0) : 0;
          return renderKpiCard(item.runner.name, color, s, { rmDsPid: pid, targetLabel: tLabel, careerCount });
        })
        .join('');
    } else {
      kpiStrip.innerHTML = benchEntries
        .slice(0, 4)
        .map((b, idx) => {
          const color = DSCharts.REF_COLORS[idx % DSCharts.REF_COLORS.length];
          const pts = DSDataEngine.truncateByHours(DSDataEngine.normalizePoints(b, 400), cutoff);
          if (!pts.length) return '';
          const s = DSDataEngine.computeRunnerSummary(pts, {
            mode: state.mode,
            anchorMi: state.target24hMi,
            anchorH: state.target100miS / 3600,
          });
          return renderKpiCard(b.short_label || `${b.name} '${String(b.year).slice(-2)}`, color, s, { rmBenchId: b.id });
        })
        .join('');
    }
    wireCardAndChipActions(kpiStrip);
  }

  function renderActiveViz() {
    const activeRunners = getActiveRunnerEntries();
    const selectedBenchmarks = getSelectedBenchmarkEntries();
    const cohortEnvelope = state.benchmarks.filter((b) => {
      const band = state.mode === '24h' ? b.band_24h : b.band_100mi;
      return band === 'negative' || band === 'even';
    });

    const xHorizon = computeLiveHorizon(activeRunners);
    const uiRevision = `${state.editionYear}_${state.mode}_${state.yMode}_${xHorizon || 'full'}_${state.paceXAxis}_${state.zoomResetSeq}`;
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
      showLineLabels: state.showLineLabels,
      cinemaMode: state.cinemaMode,
      isMobile: isMobilePlot(),
      xHorizon,
      uiRevision,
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
    const activeTab = document.querySelector(`[role="tab"][data-viz="${vizId}"]`);
    const list = activeTab?.parentElement;
    if (activeTab && list) {
      list.scrollLeft = Math.max(0, activeTab.offsetLeft - (list.clientWidth - activeTab.offsetWidth) / 2);
    }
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

  // --- Broadcast Studio Helpers ---
  function showToast(msg) {
    const el = document.getElementById('broadcastToast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { el.hidden = true; }, 1650);
  }

  function closeAllPopovers(exceptEl = null) {
    ['targetPopover', 'replayPopover', 'chartContextMenu'].forEach((id) => {
      const p = document.getElementById(id);
      if (p && p !== exceptEl && p.matches(':popover-open')) {
        try { p.hidePopover(); } catch {}
      }
    });
  }

  function positionPopover(popEl, target) {
    const rect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = 12;
    let top = 56;
    if (target && typeof target.x === 'number' && typeof target.y === 'number') {
      left = target.x;
      top = target.y;
      if (top + rect.height > vh - 8) top = target.y - rect.height;
      if (left + rect.width > vw - 8) left = target.x - rect.width;
    } else if (target && target.getBoundingClientRect) {
      const br = target.getBoundingClientRect();
      left = br.right - rect.width;
      top = br.bottom + 6;
      if (left < 8) left = br.left;
      if (top + rect.height > vh - 8) top = br.top - rect.height - 6;
    }
    if (window.innerWidth < 600) {
      left = 8;
      top = Math.max(52, Math.min(top, vh - rect.height - 8));
      popEl.style.left = `${Math.round(left)}px`;
      popEl.style.top = `${Math.round(top)}px`;
      return;
    }
    left = Math.max(8, Math.min(left, vw - rect.width - 8));
    top = Math.max(8, Math.min(top, vh - rect.height - 8));
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
  }

  function openAnchoredPopover(popEl, anchorOrPoint) {
    if (!popEl) return;
    closeAllPopovers(popEl);
    if (!popEl.matches(':popover-open')) {
      try { popEl.showPopover(); } catch { return; }
    }
    positionPopover(popEl, anchorOrPoint);
  }

  function toggleAnchoredPopover(popEl, triggerBtn) {
    if (!popEl) return;
    if (popEl.matches(':popover-open')) {
      try { popEl.hidePopover(); } catch {}
    } else {
      openAnchoredPopover(popEl, triggerBtn);
    }
  }

  function openPickerDrawer(focusTarget = 'ds') {
    if (state.sidebarDocked) {
      if (focusTarget === 'bench' && state.pickerTab === 'ds') state.pickerTab = 'bench';
      else if (focusTarget === 'ds' && state.pickerTab === 'bench') state.pickerTab = 'ds';
      syncPickerTabsUI();
      renderDsPickerList();
      renderBenchPickerList();
      setTimeout(() => {
        const inp = document.getElementById(focusTarget === 'bench' ? 'benchSearch' : 'dsSearch');
        if (inp) inp.focus();
      }, 20);
      return;
    }
    closeAllPopovers();
    const dlg = document.getElementById('pickerDrawer');
    if (focusTarget === 'bench' && state.pickerTab === 'ds') state.pickerTab = 'bench';
    else if (focusTarget === 'ds' && state.pickerTab === 'bench') state.pickerTab = 'ds';
    syncPickerTabsUI();
    renderDsPickerList();
    renderBenchPickerList();
    if (!dlg.open) dlg.showModal();
    document.getElementById('btnRunnersTrigger')?.setAttribute('aria-expanded', 'true');
    if (!isMobileViewport()) {
      setTimeout(() => {
        const inp = document.getElementById(focusTarget === 'bench' ? 'benchSearch' : 'dsSearch');
        if (inp) inp.focus();
      }, 30);
    }
  }

  function toggleSidebarDocked() {
    const dlg = document.getElementById('pickerDrawer');
    const content = document.getElementById('pickerContent');
    const docked = document.getElementById('dockedSidebar');
    const ws = document.getElementById('workspace');
    // Close modal dialog BEFORE reparenting content
    if (dlg.open) dlg.close();
    state.sidebarDocked = !state.sidebarDocked;
    if (state.sidebarDocked) {
      docked.appendChild(content);
      docked.hidden = false;
      ws.classList.add('sidebar-docked');
      document.body.classList.add('sidebar-docked');
      renderDsPickerList();
      renderBenchPickerList();
    } else {
      dlg.appendChild(content);
      docked.hidden = true;
      ws.classList.remove('sidebar-docked');
      document.body.classList.remove('sidebar-docked');
    }
    syncControlsUI();
    showToast(state.sidebarDocked ? 'Sidebar docked left' : 'Sidebar floating drawer');
    requestAnimationFrame(() => resizeCharts());
  }

  function stepTarget(delta) {
    state.activePresetId = null;
    if (state.mode === '24h') {
      state.target24hMi = Math.max(50, Math.min(260, Number((state.target24hMi + delta).toFixed(2))));
      renderAll();
      const pace = DSDataEngine.DAY_S / state.target24hMi;
      showToast(`Target → ${state.target24hMi.toFixed(2).replace(/\.00$/, '.0')} mi (${DSDataEngine.fmtPace(pace)}/mi)`);
    } else {
      // In 100mi mode, 1 step = 5 minutes (300s)
      state.target100miS = Math.max(36000, Math.min(86400, Math.round(state.target100miS + delta * 300)));
      renderAll();
      showToast(`Target → ${DSDataEngine.fmtHMS(state.target100miS)} (${DSDataEngine.fmtPace(state.target100miS / 100.0)}/mi)`);
    }
  }

  function stepScrub(deltaH) {
    stopReplay();
    state.scrubHours = Math.max(0.5, Math.min(24.0, Number((state.scrubHours + deltaH).toFixed(2))));
    renderAll();
    showToast(state.scrubHours >= 24.0 ? 'Clock → LIVE / Full' : `Clock → ${state.scrubHours.toFixed(2)}h`);
  }

  function cycleYMode() {
    const order = ['target', 'absolute', 'shape'];
    state.yMode = order[(order.indexOf(state.yMode) + 1) % order.length];
    renderAll();
    showToast(`Y-Axis → ${state.yMode === 'target' ? 'Vs Target (±)' : state.yMode === 'absolute' ? 'Absolute' : 'Shape (Own = 0)'}`);
  }

  function cycleHudMode() {
    const order = ['compact', 'detailed', 'hidden'];
    state.hudMode = order[(order.indexOf(state.hudMode) + 1) % order.length];
    syncControlsUI();
    renderActiveChipsAndKpis();
    requestAnimationFrame(() => resizeCharts());
    showToast(`HUD → ${state.hudMode === 'compact' ? 'Compact' : state.hudMode === 'detailed' ? 'Full' : 'Off'}`);
  }

  function toggleCinemaMode(forceVal) {
    state.cinemaMode = typeof forceVal === 'boolean' ? forceVal : !state.cinemaMode;
    document.body.classList.remove('topbar-peek');
    if (state.cinemaMode && document.getElementById('topbar')?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    syncControlsUI();
    renderActiveViz();
    requestAnimationFrame(() => resizeCharts());
    showToast(state.cinemaMode ? 'Cinema mode ON (move cursor to top edge to peek)' : 'Cinema mode OFF');
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast('Fullscreen blocked by browser');
    }
  }

  function resetActiveChartZoom() {
    const id = state.activeViz === 'foresight' ? 'chartForesight'
      : state.activeViz === 'pace' ? 'chartPace'
      : state.activeViz === 'cushion' ? 'chartCushion'
      : null;
    if (id) {
      state.zoomResetSeq++;
      renderActiveViz();
      if (state.activeViz === 'cushion') {
        try { Plotly.Plots.resize('chartRequired'); } catch {}
      }
      showToast('Zoom reset');
    }
  }

  function runSim(which) {
    closeAllPopovers();
    state.userModifiedSelection = true;
    state.xWindow = 'full';
    if (which === '2025') {
      state.scrubHours = 14.5;
      state.selectedDsPids.clear();
      switchEdition('2025', true);
      showToast('DS 2025 @ 14.5h');
    } else if (which === '2021') {
      state.scrubHours = 16.0;
      state.target24hMi = 173.02;
      state.selectedDsPids.clear();
      switchEdition('2021', true);
      showToast('DS 2021 Coury AR @ 16.0h');
    } else if (which === '2026pbs') {
      applyStoryPreset('intl_masters_watch', false);
      state.benchFilterCat = 'ds2026_entrant_pb';
      document.querySelectorAll('.cat-chip').forEach((c) => {
        c.classList.toggle('active', c.dataset.cat === 'ds2026_entrant_pb');
      });
      renderAll();
      showToast('Loaded 2026 Contenders PBs');
    }
  }

  // --- Command Palette ---
  function openCommandPalette() {
    closeAllPopovers();
    const dlg = document.getElementById('cmdDialog');
    const inp = document.getElementById('cmdInput');
    inp.value = '';
    state.cmdSelectedIdx = 0;
    renderCmdResults('');
    if (!dlg.open) dlg.showModal();
    setTimeout(() => inp.focus(), 20);
  }

  function buildCmdItems(rawQuery) {
    const q = rawQuery.trim();
    const ql = q.toLowerCase();
    const items = [];

    // Direct target distance / time entry
    if (q) {
      const asNum = Number(q);
      if (isFinite(asNum) && asNum >= 50 && asNum <= 260 && !q.includes(':')) {
        items.push({
          title: `Set 24h Target to ${asNum.toFixed(2).replace(/\.00$/, '.0')} mi`,
          sub: `${DSDataEngine.fmtPace(DSDataEngine.DAY_S / asNum)}/mi even pace`,
          tag: 'Target',
          run: () => {
            state.mode = '24h';
            state.target24hMi = asNum;
            state.activePresetId = null;
            renderAll();
            showToast(`Target → ${asNum.toFixed(2).replace(/\.00$/, '.0')} mi`);
          },
        });
      }
      const asTime = q.includes(':') ? DSDataEngine.parseTargetTimeInput(q) : null;
      if (asTime && asTime >= 36000 && asTime <= 86400) {
        items.push({
          title: `Set 100mi Target to ${DSDataEngine.fmtHMS(asTime)}`,
          sub: `${DSDataEngine.fmtPace(asTime / 100.0)}/mi even pace`,
          tag: 'Target',
          run: () => {
            state.mode = '100mi';
            state.target100miS = asTime;
            state.activePresetId = null;
            renderAll();
            showToast(`Target → ${DSDataEngine.fmtHMS(asTime)}`);
          },
        });
      }
    }

    // Story presets
    for (const p of state.presets) {
      if (!ql || `${p.label} ${p.desc}`.toLowerCase().includes(ql)) {
        items.push({
          title: p.label,
          sub: p.desc,
          tag: 'Preset',
          run: () => { applyStoryPreset(p.id, true); showToast(p.label); },
        });
      }
    }

    // Core view commands
    const actions = [
      { title: 'Tab 1: Pacing vs Target', sub: 'Ahead / behind schedule from 0', tag: 'Key 1', run: () => selectTab('foresight') },
      { title: 'Tab 2: Banked Cushion & Required Pace', sub: 'Green Line closing pace', tag: 'Key 2', run: () => selectTab('cushion') },
      { title: 'Tab 3: Rolling Pace & Pit Stops', sub: 'Moving vs elapsed pace', tag: 'Key 3', run: () => selectTab('pace') },
      { title: 'Tab 4: Milestone Splits Table', sub: '50k, 50mi, 100k, 100mi, 24h', tag: 'Key 4', run: () => selectTab('milestones') },
      { title: 'Toggle Cinema Mode', sub: 'Auto-hide top bar for clean stream', tag: 'Key C', run: () => toggleCinemaMode() },
      { title: 'Toggle Fullscreen', sub: 'Expand to full display', tag: 'Key F', run: () => toggleFullscreen() },
      { title: 'Cycle HUD Density', sub: 'Compact / Full / Off', tag: 'Key K', run: () => cycleHudMode() },
      { title: 'Toggle Direct Line Labels', sub: 'On-chart end-of-line callouts', tag: 'Key L', run: () => { state.showLineLabels = !state.showLineLabels; syncControlsUI(); renderActiveViz(); } },
      { title: 'Cycle View: Live → 100 mi → 24h', sub: 'Steps through Live window, Full 100 mi, and Full 24h (when applicable)', tag: 'Key Z', run: () => toggleXWindow() },
      { title: 'Dock / Undock Left Sidebar', sub: 'Toggle pinned panel vs drawer', tag: 'Key D', run: () => toggleSidebarDocked() },
      { title: 'Simulate DS 2025 @ 14.5h', sub: 'Mid-race live replay preview', tag: 'Demo', run: () => runSim('2025') },
    ];
    for (const a of actions) {
      if (!ql || `${a.title} ${a.sub}`.toLowerCase().includes(ql)) items.push(a);
    }

    // DS field athletes (active edition)
    const ed = getActiveEdition();
    for (const r of ed.runners || []) {
      const hay = `${r.name} ${r.bib || ''} ${r.country || ''} ${state.editionYear}`.toLowerCase();
      if (ql && hay.includes(ql)) {
        const pid = Number(r.pid);
        const isOn = state.selectedDsPids.has(pid);
        items.push({
          title: `${isOn ? 'Hide' : 'Plot'} ★ ${r.name} (DS ${state.editionYear})`,
          sub: `#${r.bib || '?'} · ${r.country || ''} ${r.sex || ''}`.trim(),
          tag: 'DS Field',
          run: () => {
            state.userModifiedSelection = true;
            if (isOn) state.selectedDsPids.delete(pid);
            else state.selectedDsPids.add(pid);
            renderAll();
          },
        });
        const histRec = state.editionYear === '2026' ? state.entrantHistory[String(pid)] : null;
        if (histRec && histRec.items?.length) {
          items.push({
            title: `Career: ★ ${r.name} vs ${histRec.items.length} best race${histRec.items.length === 1 ? '' : 's'}`,
            sub: histRec.items.map((it) => it.short_label).join(' · '),
            tag: 'Career',
            run: () => isolateRunnerCareer(pid, false),
          });
        }
      }
    }

    // Historical benchmarks
    for (const b of state.benchmarks) {
      const hay = `${b.name} ${b.year} ${b.series} ${b.country || ''}`.toLowerCase();
      if (ql && hay.includes(ql)) {
        const isOn = state.selectedBenchIds.has(b.id);
        const mark = b.has_24h ? `${b.final_24h_mi.toFixed(2)} mi` : DSDataEngine.fmtHMS(b.t_100mi_s);
        items.push({
          title: `${isOn ? 'Hide' : 'Plot'} ${b.name} (${b.year})`,
          sub: `${b.series} · ${mark}`,
          tag: 'Benchmark',
          run: () => {
            state.userModifiedSelection = true;
            if (isOn) state.selectedBenchIds.delete(b.id);
            else state.selectedBenchIds.add(b.id);
            state.activePresetId = null;
            renderAll();
          },
        });
      }
    }

    // Editions
    for (const yr of Object.keys(state.editions).sort((a, b) => Number(b) - Number(a))) {
      if (ql && (`desert solstice ${yr} edition`.includes(ql) || yr === ql)) {
        items.push({
          title: `Switch to Desert Solstice ${yr}`,
          sub: yr === '2026' ? 'Live edition' : 'Archive replay',
          tag: 'Edition',
          run: () => { state.scrubHours = 24.0; switchEdition(yr, false); showToast(`DS ${yr}`); },
        });
      }
    }

    return items.slice(0, 24);
  }

  function renderCmdResults(query) {
    state.cmdItems = buildCmdItems(query);
    if (state.cmdSelectedIdx >= state.cmdItems.length) state.cmdSelectedIdx = 0;
    const listEl = document.getElementById('cmdResults');
    if (!state.cmdItems.length) {
      listEl.innerHTML = '<div class="empty-msg">No matching commands, targets, or runners.</div>';
      return;
    }
    listEl.innerHTML = state.cmdItems
      .map(
        (it, i) => `
          <button type="button" class="cmd-item${i === state.cmdSelectedIdx ? ' selected' : ''}" data-cmd-idx="${i}" role="option" aria-selected="${i === state.cmdSelectedIdx}">
            <div>
              <div>${escapeHtml(it.title)}</div>
              <div class="cmd-item-sub">${escapeHtml(it.sub || '')}</div>
            </div>
            <span class="cmd-item-tag">${escapeHtml(it.tag || '')}</span>
          </button>
        `
      )
      .join('');
    listEl.querySelectorAll('.cmd-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.cmdIdx);
        const item = state.cmdItems[idx];
        document.getElementById('cmdDialog').close();
        if (item) item.run();
      });
    });
  }

  function setupResizeObserver() {
    let lastIsMobilePlot = isMobilePlot();
    let winTimer = null;
    window.addEventListener('resize', () => {
      if (winTimer) clearTimeout(winTimer);
      winTimer = setTimeout(() => {
        const nowMobile = isMobilePlot();
        if (nowMobile !== lastIsMobilePlot) {
          lastIsMobilePlot = nowMobile;
          renderActiveViz();
        }
      }, 150);
    });

    if (typeof ResizeObserver === 'undefined') return;
    const stage = document.getElementById('stage');
    if (!stage) return;
    let lastWidth = Math.round(stage.getBoundingClientRect().width);
    let lastHeight = Math.round(stage.getBoundingClientRect().height);
    let raf = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const w = Math.round(rect ? rect.width : stage.getBoundingClientRect().width);
      const h = Math.round(rect ? rect.height : stage.getBoundingClientRect().height);
      if (isMobileViewport() && Math.abs(w - lastWidth) < 2) return;
      if (Math.abs(w - lastWidth) < 2 && Math.abs(h - lastHeight) < 2) return;
      lastWidth = w;
      lastHeight = h;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => resizeCharts());
    });
    ro.observe(stage);
  }

  // --- Event Wiring ---
  function wireEvents() {
    // Topbar popover triggers & aria-expanded sync
    const targetPop = document.getElementById('targetPopover');
    const replayPop = document.getElementById('replayPopover');
    const ctxPop = document.getElementById('chartContextMenu');
    const btnTarget = document.getElementById('btnTargetTrigger');
    const btnReplay = document.getElementById('btnReplayTrigger');
    const btnRunners = document.getElementById('btnRunnersTrigger');

    btnTarget.addEventListener('click', () => toggleAnchoredPopover(targetPop, btnTarget));
    btnReplay.addEventListener('click', () => toggleAnchoredPopover(replayPop, btnReplay));
    btnRunners.addEventListener('click', () => openPickerDrawer('ds'));
    document.getElementById('chartTargetBadge').addEventListener('click', (e) => {
      toggleAnchoredPopover(targetPop, e.currentTarget);
    });
    document.getElementById('edgeDrawerTab').addEventListener('click', () => openPickerDrawer('ds'));

    targetPop.addEventListener('toggle', (e) => {
      btnTarget.setAttribute('aria-expanded', String(e.newState === 'open'));
      if (e.newState === 'open' && !isMobileViewport()) {
        setTimeout(() => document.getElementById('targetInput')?.focus(), 10);
      }
    });
    replayPop.addEventListener('toggle', (e) => {
      btnReplay.setAttribute('aria-expanded', String(e.newState === 'open'));
    });
    ctxPop.addEventListener('toggle', (e) => {
      const open = e.newState === 'open';
      document.querySelectorAll('.quick-menu-trigger').forEach((b) => {
        b.setAttribute('aria-expanded', String(open));
      });
      if (open) syncContextMenuUI();
    });

    // Picker Drawer controls
    const pickerDlg = document.getElementById('pickerDrawer');
    document.getElementById('btnCloseDrawer').addEventListener('click', () => pickerDlg.close());
    document.getElementById('btnDockSidebar').addEventListener('click', toggleSidebarDocked);
    pickerDlg.addEventListener('click', (e) => {
      if (e.target === pickerDlg) pickerDlg.close();
    });
    pickerDlg.addEventListener('close', () => {
      btnRunners.setAttribute('aria-expanded', 'false');
    });
    document.querySelectorAll('.picker-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pickerTab = btn.dataset.pickerTab;
        syncPickerTabsUI();
      });
    });

    // Right-click & Quick Menu trigger on stage
    const stage = document.getElementById('stage');
    stage.addEventListener('contextmenu', (e) => {
      if (e.target.closest('input, textarea, select, a')) return;
      e.preventDefault();
    });
    stage.addEventListener('pointerup', (e) => {
      if (!(e.button === 2 || (e.button === 0 && e.ctrlKey))) return;
      if (e.target.closest('input, textarea, select, a')) return;
      openAnchoredPopover(ctxPop, { x: e.clientX, y: e.clientY });
    });
    document.querySelectorAll('.quick-menu-trigger').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAnchoredPopover(ctxPop, btn);
      });
    });

    // Context menu buttons
    const ctxTargetInput = document.getElementById('ctxTargetInput');
    const commitCtxTarget = () => {
      state.activePresetId = null;
      if (state.mode === '24h') {
        const v = Number(ctxTargetInput.value);
        if (isFinite(v) && v >= 50 && v <= 260) {
          state.target24hMi = v;
          renderAll();
        }
      } else {
        const sec = DSDataEngine.parseTargetTimeInput(ctxTargetInput.value);
        if (sec && sec >= 36000 && sec <= 86400) {
          state.target100miS = sec;
          renderAll();
        }
      }
    };
    ctxTargetInput.addEventListener('input', commitCtxTarget);
    ctxTargetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitCtxTarget(); closeAllPopovers(); } });

    ctxPop.querySelectorAll('[data-ctx-viz]').forEach((btn) => {
      btn.addEventListener('click', () => { selectTab(btn.dataset.ctxViz); closeAllPopovers(); });
    });
    ctxPop.querySelectorAll('[data-ctx-mode]').forEach((btn) => {
      btn.addEventListener('click', () => { state.mode = btn.dataset.ctxMode; state.activePresetId = null; renderAll(); });
    });
    ctxPop.querySelectorAll('[data-ctx-ymode]').forEach((btn) => {
      btn.addEventListener('click', () => { state.yMode = btn.dataset.ctxYmode; renderAll(); });
    });
    ctxPop.querySelectorAll('[data-ctx-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        applyViewStep(btn.dataset.ctxView);
        closeAllPopovers();
      });
    });
    document.querySelectorAll('.xwin-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => toggleXWindow());
    });
    ctxPop.querySelectorAll('[data-ctx-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.ctxAction;
        if (act === 'labels') { state.showLineLabels = !state.showLineLabels; syncControlsUI(); renderActiveViz(); }
        else if (act === 'hud') { cycleHudMode(); }
        else if (act === 'corridor') { state.showEnvelope = !state.showEnvelope; syncControlsUI(); renderActiveViz(); }
        else if (act === 'athletes') { closeAllPopovers(); openPickerDrawer('ds'); }
        else if (act === 'benchmarks') { closeAllPopovers(); openPickerDrawer('bench'); }
        else if (act === 'cmd') { closeAllPopovers(); openCommandPalette(); }
        else if (act === 'replay') { closeAllPopovers(); openAnchoredPopover(replayPop, btnReplay); }
        else if (act === 'resetzoom') { resetActiveChartZoom(); closeAllPopovers(); }
        else if (act === 'cinema') { toggleCinemaMode(); closeAllPopovers(); }
        else if (act === 'dock') { closeAllPopovers(); toggleSidebarDocked(); }
        else if (act === 'fullscreen') { closeAllPopovers(); toggleFullscreen(); }
        else if (act === 'settings') {
          closeAllPopovers();
          document.getElementById('corsProxyInput').value = liveClient.corsProxy;
          updateSettingsDebug();
          document.getElementById('settingsDialog').showModal();
        }
      });
    });

    // Step buttons (Target & Replay)
    document.querySelectorAll('.target-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => stepTarget(Number(btn.dataset.step)));
    });
    document.querySelectorAll('.scrub-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => stepScrub(Number(btn.dataset.scrubStep)));
    });

    // Edition & Mode & Y-Mode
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
    document.querySelectorAll('.top-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.mode === btn.dataset.mode) return;
        state.mode = btn.dataset.mode;
        state.activePresetId = null;
        renderAll();
        showToast(`Mode → ${state.mode === '24h' ? '24-Hour' : '100-Mile'}`);
      });
    });
    document.getElementById('yModeTarget').addEventListener('click', () => { state.yMode = 'target'; renderAll(); });
    document.getElementById('yModeAbs').addEventListener('click', () => { state.yMode = 'absolute'; renderAll(); });
    document.getElementById('yModeShape').addEventListener('click', () => { state.yMode = 'shape'; renderAll(); });
    document.querySelectorAll('.ymode-mirror-btn').forEach((btn) => {
      btn.addEventListener('click', () => { state.yMode = btn.dataset.ymode; renderAll(); });
    });

    // On-chart display toggles
    document.getElementById('btnLineLabels').addEventListener('click', () => {
      state.showLineLabels = !state.showLineLabels;
      syncControlsUI();
      renderActiveViz();
      showToast(state.showLineLabels ? 'Line labels ON' : 'Line labels OFF');
    });
    document.getElementById('btnHudMode').addEventListener('click', cycleHudMode);
    document.getElementById('chkCohortEnvelope').addEventListener('change', (e) => {
      state.showEnvelope = e.target.checked;
      syncContextMenuUI();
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
    targetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitTargetInput(); closeAllPopovers(); } });
    targetSlider.addEventListener('input', () => {
      state.activePresetId = null;
      if (state.mode === '24h') {
        state.target24hMi = Number(targetSlider.value);
      } else {
        state.target100miS = Math.round(Number(targetSlider.value) * 3600);
      }
      renderAll({ debounceUrl: true });
    });

    // Scrub slider + Play
    document.getElementById('scrubSlider').addEventListener('input', (e) => {
      state.scrubHours = Number(e.target.value);
      renderAll({ debounceUrl: true });
    });
    document.getElementById('btnSnapLive').addEventListener('click', () => {
      stopReplay();
      state.scrubHours = 24.0;
      renderAll();
      showToast('Clock → LIVE / Full');
    });
    document.getElementById('btnPlayReplay').addEventListener('click', () => {
      if (state.playTimer) {
        stopReplay();
        syncControlsUI();
      } else {
        startReplay();
      }
    });

    // Pre-race quick simulation buttons (banner + replay popover)
    document.getElementById('btnSim2025').addEventListener('click', () => runSim('2025'));
    document.getElementById('btnSim2021').addEventListener('click', () => runSim('2021'));
    document.getElementById('btnShow2026PBs').addEventListener('click', () => runSim('2026pbs'));
    document.getElementById('btnDismissPreRace').addEventListener('click', () => {
      state.preRaceDismissed = true;
      updatePreRaceBanner();
      requestAnimationFrame(() => resizeCharts());
    });
    document.getElementById('btnBannerSync').addEventListener('click', () => {
      if (state.editionYear === '2026') liveClient.refreshSnapshot(true);
    });
    document.querySelectorAll('[data-sim]').forEach((btn) => {
      btn.addEventListener('click', () => runSim(btn.dataset.sim));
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
      state.userModifiedSelection = true;
      state.selectedDsPids.clear();
      selectTopNActive(5);
      renderAll();
    });
    document.getElementById('btnClearDS').addEventListener('click', () => {
      state.userModifiedSelection = true;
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
      state.userModifiedSelection = true;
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
        btn.textContent = '⤢ Fit';
      } else {
        wrap.style.overflowX = '';
        chart.style.width = '';
        Plotly.relayout('chartForesight', { width: null, autosize: true });
        Plotly.Plots.resize('chartForesight');
        btn.textContent = '↔ Wide';
      }
    });

    // Studio chrome buttons
    document.getElementById('btnCmdTrigger').addEventListener('click', openCommandPalette);
    document.getElementById('btnCinema').addEventListener('click', () => toggleCinemaMode());
    document.getElementById('btnFullscreen').addEventListener('click', toggleFullscreen);
    document.getElementById('btnShortcuts').addEventListener('click', () => {
      document.getElementById('shortcutsDialog').showModal();
    });
    document.getElementById('btnRefreshNow').addEventListener('click', () => {
      if (state.editionYear === '2026') {
        liveClient.refreshSnapshot(true);
        showToast('Syncing live snapshot…');
      }
    });

    // Command palette events
    const cmdDlg = document.getElementById('cmdDialog');
    const cmdInp = document.getElementById('cmdInput');
    document.getElementById('btnCloseCmd').addEventListener('click', () => cmdDlg.close());
    cmdDlg.addEventListener('click', (e) => { if (e.target === cmdDlg) cmdDlg.close(); });
    cmdInp.addEventListener('input', () => {
      state.cmdSelectedIdx = 0;
      renderCmdResults(cmdInp.value);
    });
    cmdInp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.cmdSelectedIdx = Math.min(state.cmdItems.length - 1, state.cmdSelectedIdx + 1);
        renderCmdResults(cmdInp.value);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.cmdSelectedIdx = Math.max(0, state.cmdSelectedIdx - 1);
        renderCmdResults(cmdInp.value);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = state.cmdItems[state.cmdSelectedIdx];
        if (item) {
          cmdDlg.close();
          item.run();
        }
      }
    });

    // Shortcuts dialog backdrop close
    const scDlg = document.getElementById('shortcutsDialog');
    scDlg.addEventListener('click', (e) => { if (e.target === scDlg) scDlg.close(); });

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

    // Cinema top-edge peek
    document.addEventListener('mousemove', (e) => {
      if (!state.cinemaMode) return;
      const popOpen = targetPop.matches(':popover-open') || replayPop.matches(':popover-open');
      if (e.clientY <= 16 || popOpen) {
        if (state.peekHideTimer) { clearTimeout(state.peekHideTimer); state.peekHideTimer = null; }
        document.body.classList.add('topbar-peek');
      } else if (e.clientY > 70 && !popOpen && document.body.classList.contains('topbar-peek')) {
        if (!state.peekHideTimer) {
          state.peekHideTimer = setTimeout(() => {
            document.body.classList.remove('topbar-peek');
            state.peekHideTimer = null;
          }, 600);
        }
      }
    });

    document.addEventListener('fullscreenchange', () => {
      requestAnimationFrame(() => resizeCharts());
    });

    // Global keyboard operator shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === '1') selectTab('foresight');
      else if (k === '2') selectTab('cushion');
      else if (k === '3') selectTab('pace');
      else if (k === '4') selectTab('milestones');
      else if (k === 't') { e.preventDefault(); toggleAnchoredPopover(targetPop, btnTarget); }
      else if (k === 'r') { e.preventDefault(); toggleAnchoredPopover(replayPop, btnReplay); }
      else if (k === 'a') { e.preventDefault(); openPickerDrawer('ds'); }
      else if (k === 'b') { e.preventDefault(); openPickerDrawer('bench'); }
      else if (k === '/') { e.preventDefault(); openCommandPalette(); }
      else if (k === '[') stepTarget(e.shiftKey ? -5 : -1);
      else if (k === ']') stepTarget(e.shiftKey ? 5 : 1);
      else if (k === 'm') {
        state.mode = state.mode === '24h' ? '100mi' : '24h';
        state.activePresetId = null;
        renderAll();
        showToast(`Mode → ${state.mode === '24h' ? '24-Hour' : '100-Mile'}`);
      } else if (k === 'y') cycleYMode();
      else if (k === 'l') {
        state.showLineLabels = !state.showLineLabels;
        syncControlsUI();
        renderActiveViz();
        showToast(state.showLineLabels ? 'Line labels ON' : 'Line labels OFF');
      } else if (k === 'z') toggleXWindow();
      else if (k === 'k') cycleHudMode();
      else if (k === 'e') {
        state.showEnvelope = !state.showEnvelope;
        syncControlsUI();
        renderActiveViz();
        showToast(state.showEnvelope ? 'Corridor ON' : 'Corridor OFF');
      } else if (k === 'd') toggleSidebarDocked();
      else if (k === 'c') toggleCinemaMode();
      else if (k === 'f') toggleFullscreen();
      else if (k === '0') resetActiveChartZoom();
      else if (e.key === '?') {
        e.preventDefault();
        document.getElementById('shortcutsDialog').showModal();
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
