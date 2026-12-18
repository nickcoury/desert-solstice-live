// Plotly visualizations and responsive milestone comparison table.
// Depends on window.DSDataEngine and global Plotly.

(function (global) {
  'use strict';

  const LIVE_COLORS = [
    '#38bdf8', '#f472b6', '#4ade80', '#fb923c',
    '#a78bfa', '#2dd4bf', '#f87171', '#facc15',
  ];

  const REF_COLORS = [
    '#2ec4b6', '#e879f9', '#c084fc', '#e08b4c',
    '#60a5fa', '#94a3b8', '#fb7185', '#a3e635',
  ];

  const TARGET_LINE_COLOR = '#fde047';

  const BASE_LAYOUT = {
    paper_bgcolor: '#171d26',
    plot_bgcolor: '#0f1419',
    autosize: true,
    font: {
      color: '#e6edf3',
      size: 12,
      family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    },
    margin: { l: 64, r: 24, t: 36, b: 52 },
    xaxis: { gridcolor: '#263140', zerolinecolor: '#3a4655' },
    yaxis: { gridcolor: '#263140', zerolinecolor: '#3a4655' },
    legend: {
      orientation: 'h',
      yanchor: 'bottom',
      y: 1.02,
      xanchor: 'left',
      x: 0,
      bgcolor: 'rgba(15,20,25,0.65)',
      font: { size: 11 },
    },
    hovermode: 'closest',
  };

  const PLOT_CFG = {
    responsive: true,
    displaylogo: false,
    scrollZoom: true,
    modeBarButtonsToRemove: ['lasso2d', 'select2d'],
  };

  function makeLayout(overrides) {
    const base = structuredClone(BASE_LAYOUT);
    for (const [k, v] of Object.entries(overrides || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
        Object.assign(base[k], v);
      } else {
        base[k] = v;
      }
    }
    return base;
  }

  function makePaceTicks(minSec, maxSec) {
    const lo = Math.max(180, Math.floor(minSec / 30) * 30);
    const hi = Math.min(2400, Math.ceil(maxSec / 30) * 30);
    const span = hi - lo;
    const step = span <= 180 ? 15 : span <= 420 ? 30 : span <= 900 ? 60 : 120;
    const vals = [];
    const text = [];
    for (let v = lo; v <= hi; v += step) {
      vals.push(v);
      text.push(DSDataEngine.fmtPace(v));
    }
    return { tickmode: 'array', tickvals: vals, ticktext: text };
  }

  function makeHourTicks(minH, maxH) {
    const lo = Math.floor(minH * 2) / 2;
    const hi = Math.ceil(maxH * 2) / 2;
    const span = hi - lo;
    const step = span <= 2 ? 0.25 : span <= 5 ? 0.5 : 1.0;
    const vals = [];
    const text = [];
    for (let v = lo; v <= hi + 0.001; v += step) {
      vals.push(Number(v.toFixed(3)));
      const totMin = Math.round(v * 60);
      const h = Math.floor(totMin / 60);
      const m = totMin % 60;
      text.push(`${h}:${String(m).padStart(2, '0')}`);
    }
    return { tickmode: 'array', tickvals: vals, ticktext: text };
  }

  function interpAtX(xs, ys, targetX) {
    if (!xs || !xs.length || targetX < xs[0] || targetX > xs[xs.length - 1]) return null;
    for (let i = 0; i < xs.length; i++) {
      if (Math.abs(xs[i] - targetX) < 1e-6) return ys[i];
      if (xs[i] > targetX && i > 0) {
        const t = (targetX - xs[i - 1]) / (xs[i] - xs[i - 1]);
        return ys[i - 1] + t * (ys[i] - ys[i - 1]);
      }
    }
    return null;
  }

  function renderForesight(containerId, ctx) {
    const {
      mode, yMode: rawYMode, targetMi, targetHours, activeRunners,
      selectedBenchmarks, cohortEnvelope, showEnvelope, scrubHours, wideWidth,
    } = ctx;
    const yMode = rawYMode === 'relative' ? 'target' : (rawYMode || 'target');
    const isAbs = yMode === 'absolute';
    const isShape = yMode === 'shape';
    const isScrubbing = scrubHours != null && scrubHours < 23.99;

    const traces = [];
    const targetVal = mode === '24h' ? targetMi : targetHours;

    // Optional faint background negative/even cohort envelope (always shape-centered on 0 or shifted onto Target)
    if (showEnvelope && Array.isArray(cohortEnvelope) && cohortEnvelope.length) {
      for (const env of cohortEnvelope) {
        if (mode === '24h' && !env.has_24h) continue;
        if (mode === '100mi' && (!env.has_100mi || (targetHours < 14.5 && env.t_100mi_s > 15 * 3600))) continue;
        const pts = DSDataEngine.normalizePoints(env, 400);
        const ser = DSDataEngine.computeForesightSeries(pts, {
          mode,
          yMode: 'shape',
          useOwnAnchor: true,
          final24hMi: env.final_24h_mi,
          t100miS: env.t_100mi_s,
        });
        if (!ser.x.length) continue;
        const envY = isAbs
          ? ser.y.map((v, i) => (
              mode === '24h'
                ? Number((targetMi * (ser.x[i] / 24.0) + v).toFixed(3))
                : Number((targetHours * (ser.x[i] / 100.0) - v / 60.0).toFixed(4))
            ))
          : ser.y;
        traces.push({
          x: ser.x,
          y: envY,
          mode: 'lines',
          type: 'scatter',
          line: {
            color: (mode === '24h' ? env.band_24h : env.band_100mi) === 'negative' ? '#2ec4b6' : TARGET_LINE_COLOR,
            width: 1,
          },
          opacity: 0.16,
          name: `${env.name} (${env.year})`,
          text: ser.hover.map((h) => `<b>${env.name} (${env.year}) · Corridor</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
          showlegend: false,
        });
      }
    }

    // Selected historical benchmark lines (dashed reference curves)
    const allAbsHours = [];
    selectedBenchmarks.forEach((b, idx) => {
      if (mode === '24h' && !b.has_24h) return;
      if (mode === '100mi' && !b.has_100mi) return;
      const pts = DSDataEngine.normalizePoints(b, 400);
      const ser = DSDataEngine.computeForesightSeries(pts, {
        mode,
        yMode,
        useOwnAnchor: isShape,
        final24hMi: b.final_24h_mi,
        t100miS: b.t_100mi_s,
        anchorMi: targetMi,
        anchorH: targetHours,
      });
      if (!ser.x.length) return;
      if (mode === '100mi' && isAbs) {
        ser.y.forEach((v) => allAbsHours.push(v));
      }
      const color = REF_COLORS[idx % REF_COLORS.length];
      const splitTag = mode === '24h'
        ? (b.split_24h_pct != null ? ` · ${b.split_24h_pct > 0 ? '+' : ''}${b.split_24h_pct}%` : '')
        : (b.split_100mi_pct != null ? ` · ${b.split_100mi_pct > 0 ? '+' : ''}${b.split_100mi_pct}%` : '');
      const markTag = mode === '24h'
        ? `${b.final_24h_mi} mi`
        : DSDataEngine.fmtHMS(b.t_100mi_s);
      const label = `${b.name} '${String(b.year).slice(-2)} (${markTag}${splitTag})`;

      traces.push({
        x: ser.x,
        y: ser.y,
        mode: 'lines',
        type: 'scatter',
        line: { color, width: 2, dash: idx % 2 === 0 ? 'dash' : 'dot' },
        opacity: 0.9,
        name: label,
        text: ser.hover.map((h) => `<b>${b.name} — ${b.year} ${b.series}</b><br>${h}`),
        hovertemplate: '%{text}<extra></extra>',
      });

      if (isScrubbing) {
        let dotX = null;
        if (mode === '24h') {
          dotX = scrubHours;
        } else {
          const dm = DSDataEngine.interpolateDistAtTime(pts, scrubHours * 3600);
          if (dm != null) dotX = dm / DSDataEngine.MILE_M;
        }
        const dotY = dotX != null ? interpAtX(ser.x, ser.y, dotX) : null;
        if (dotY != null) {
          const dotGap = interpAtX(ser.x, ser.gap, dotX);
          const dotAct = interpAtX(ser.x, ser.actual, dotX);
          const gapStr = dotGap != null
            ? (mode === '24h'
                ? `${dotGap >= 0 ? '+' : ''}${dotGap.toFixed(2)} mi vs target pace`
                : `${dotGap >= 0 ? '+' : ''}${dotGap.toFixed(1)} min vs target pace`)
            : '—';
          const actStr = dotAct != null
            ? (mode === '24h' ? `${dotAct.toFixed(2)} mi` : `Mile ${dotX.toFixed(2)} in ${DSDataEngine.fmtHoursToHMS(dotAct)}`)
            : (mode === '24h' ? `${dotX.toFixed(2)}h` : `Mile ${dotX.toFixed(2)}`);
          traces.push({
            x: [Number(dotX.toFixed(3))],
            y: [Number(dotY.toFixed(3))],
            mode: 'markers',
            type: 'scatter',
            marker: { color, size: 8, symbol: 'circle', line: { color: '#0f1419', width: 1.5 } },
            showlegend: false,
            text: [`<b>${b.name} @ ${scrubHours.toFixed(2)}h</b><br>${actStr} · <b>${gapStr}</b>`],
            hovertemplate: '%{text}<extra></extra>',
          });
        }
      }
    });

    // Active / live Desert Solstice athletes (solid bold lines + glowing current-point marker)
    activeRunners.forEach((item, idx) => {
      const { runner, points, customTargetMi, customTargetH } = item;
      if (!points.length) return;
      const ownFinalMi = runner.final_m ? runner.final_m / DSDataEngine.MILE_M : points[points.length - 1].d_mi;
      const own100S = runner.t_100mi_s || DSDataEngine.interpolateTimeAtDist(points, DSDataEngine.TARGET_100MI_M);
      const isCompleted = (
        (mode === '24h' && points[points.length - 1].t >= 22.5 * 3600 && ownFinalMi > 100) ||
        (mode === '100mi' && own100S && points[points.length - 1].d_mi >= 99.9)
      );
      const useOwnFinish = isShape && isCompleted;

      const anchorMi = customTargetMi != null ? customTargetMi : targetMi;
      const anchorH = customTargetH != null ? customTargetH : targetHours;

      const ser = DSDataEngine.computeForesightSeries(points, {
        mode,
        yMode,
        useOwnAnchor: useOwnFinish,
        final24hMi: ownFinalMi,
        t100miS: own100S,
        anchorMi,
        anchorH,
      });
      if (!ser.x.length) return;

      if (mode === '100mi' && isAbs) {
        ser.y.forEach((v) => allAbsHours.push(v));
      }

      const color = LIVE_COLORS[idx % LIVE_COLORS.length];
      const lastIdx = ser.x.length - 1;
      const curGap = ser.gap[lastIdx];
      const curStat = mode === '24h'
        ? `${ser.actual[lastIdx].toFixed(1)} mi, ${curGap >= 0 ? '+' : ''}${curGap.toFixed(2)} mi`
        : `${ser.x[lastIdx] >= 99.99 ? DSDataEngine.fmtHoursToHMS(ser.actual[lastIdx]) : ser.x[lastIdx].toFixed(1) + ' mi'}, ${curGap >= 0 ? '+' : ''}${curGap.toFixed(1)} min`;
      const label = `★ ${runner.name} (${curStat})`;

      traces.push({
        x: ser.x,
        y: ser.y,
        mode: 'lines',
        type: 'scatter',
        line: { color, width: 3.4 },
        name: label,
        text: ser.hover.map((h) => `<b>${runner.name} (#${runner.bib || '?'})</b><br>${h}`),
        hovertemplate: '%{text}<extra></extra>',
      });

      traces.push({
        x: [ser.x[lastIdx]],
        y: [ser.y[lastIdx]],
        mode: 'markers',
        type: 'scatter',
        marker: {
          color,
          size: 10,
          line: { color: '#0f1419', width: 2 },
        },
        showlegend: false,
        text: [`<b>${runner.name} (Current)</b><br>${ser.hover[lastIdx]}`],
        hovertemplate: '%{text}<extra></extra>',
      });
    });

    if (mode === '100mi' && isAbs) {
      allAbsHours.push(targetHours);
    }

    const paceTag = mode === '24h'
      ? DSDataEngine.fmtPace(DSDataEngine.DAY_S / targetMi)
      : DSDataEngine.fmtPace((targetHours * 3600) / 100.0);

    const refLabel = isAbs
      ? (mode === '24h'
          ? `target schedule → ${targetMi.toFixed(2)} mi (${paceTag}/mi)`
          : `target schedule → ${DSDataEngine.fmtHoursToHMS(targetHours)} (${paceTag}/mi)`)
      : isShape
        ? (mode === '24h'
            ? '0 = own 24h avg pace (completed) / target pace (active)'
            : '0 = own 100mi avg pace (completed) / target pace (active)')
        : (mode === '24h'
            ? `target pace → ${targetMi.toFixed(2)} mi (${paceTag}/mi · above = ahead)`
            : `target pace → ${DSDataEngine.fmtHoursToHMS(targetHours)} (${paceTag}/mi · above = ahead)`);

    const yAxisCfg = {
      title: isAbs
        ? (mode === '24h' ? 'Cumulative Distance (mi)' : 'Elapsed Time (H:MM, below schedule = faster)')
        : isShape
          ? (mode === '24h' ? 'Miles Ahead / Behind Own 24h Avg Pace (0 at start & finish)' : 'Minutes Ahead / Behind Own 100mi Avg Pace (0 at start & finish)')
          : (mode === '24h' ? 'Miles Ahead / Behind Target Pace (mi, + = ahead)' : 'Minutes Ahead / Behind Target Pace (min, + = ahead)'),
      zeroline: !isAbs,
      zerolinecolor: '#5a6b7d',
    };

    if (mode === '100mi' && isAbs) {
      const maxH = allAbsHours.length ? Math.max(...allAbsHours, targetHours) : targetHours;
      if (isFinite(maxH) && maxH > 0) {
        Object.assign(yAxisCfg, makeHourTicks(0, maxH));
      }
    }

    const endX = mode === '24h' ? 24 : 100;
    const shapes = [
      isAbs
        ? {
            type: 'line',
            xref: 'x',
            yref: 'y',
            x0: 0,
            x1: endX,
            y0: 0,
            y1: targetVal,
            line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 2.0 },
          }
        : {
            type: 'line',
            xref: 'paper',
            x0: 0,
            x1: 1,
            y0: 0,
            y1: 0,
            line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 2.0 },
          },
    ];
    const annotations = [
      isAbs
        ? {
            xref: 'x',
            x: endX,
            y: targetVal,
            yref: 'y',
            xanchor: 'right',
            yanchor: 'bottom',
            text: refLabel,
            showarrow: false,
            font: { color: TARGET_LINE_COLOR, size: 11 },
            bgcolor: 'rgba(15, 20, 25, 0.85)',
          }
        : {
            xref: 'paper',
            x: 0.99,
            y: 0,
            yref: 'y',
            xanchor: 'right',
            yanchor: 'bottom',
            text: refLabel,
            showarrow: false,
            font: { color: TARGET_LINE_COLOR, size: 11 },
            bgcolor: 'rgba(15, 20, 25, 0.85)',
          },
    ];

    if (mode === '24h' && isScrubbing) {
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: scrubHours,
        x1: scrubHours,
        y0: 0,
        y1: 1,
        line: { color: '#22d3ee', dash: 'dash', width: 1.6 },
      });
      annotations.push({
        x: scrubHours,
        xref: 'x',
        y: 0.98,
        yref: 'paper',
        xanchor: scrubHours > 19 ? 'right' : 'left',
        yanchor: 'top',
        text: `Clock: ${scrubHours.toFixed(2)}h`,
        showarrow: false,
        font: { color: '#22d3ee', size: 11 },
        bgcolor: 'rgba(15, 20, 25, 0.85)',
      });
    }

    const layout = makeLayout(Object.assign({
      xaxis: {
        title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
        range: mode === '24h' ? [0, 24.3] : [0, 101.5],
      },
      yaxis: yAxisCfg,
      shapes,
      annotations,
    }, wideWidth ? { width: wideWidth, autosize: false } : { autosize: true }));

    Plotly.react(containerId, traces, layout, PLOT_CFG);
    return traces.length;
  }

  function renderCushionAndRequired(cushionId, reqId, ctx) {
    const { mode, yMode: rawYMode, targetMi, targetHours, activeRunners, selectedBenchmarks, scrubHours, wideWidth } = ctx;
    const isShape = rawYMode === 'shape';
    const isScrubbing = scrubHours != null && scrubHours < 23.99;
    const cushionTraces = [];
    const reqTraces = [];
    const allReqPaces = [];

    const addEntries = (items, isBench) => {
      items.forEach((item, idx) => {
        const runner = isBench ? item : item.runner;
        const points = isBench ? DSDataEngine.normalizePoints(item, 400) : item.points;
        if (!points.length) return;
        if (isBench && mode === '24h' && !item.has_24h) return;
        if (isBench && mode === '100mi' && !item.has_100mi) return;

        const ownFinalMi = isBench
          ? item.final_24h_mi
          : (runner.final_m ? runner.final_m / DSDataEngine.MILE_M : points[points.length - 1].d_mi);
        const own100S = isBench
          ? item.t_100mi_s
          : (runner.t_100mi_s || DSDataEngine.interpolateTimeAtDist(points, DSDataEngine.TARGET_100MI_M));

        const isCompleted = isBench || (
          (mode === '24h' && points[points.length - 1].t >= 22.5 * 3600) ||
          (mode === '100mi' && own100S && points[points.length - 1].d_mi >= 99.9)
        );
        const useOwn = isShape && isCompleted;

        const anchorMi = !isBench && item.customTargetMi != null ? item.customTargetMi : targetMi;
        const anchorH = !isBench && item.customTargetH != null ? item.customTargetH : targetHours;

        const res = DSDataEngine.computeCushionAndRequiredSeries(points, {
          mode,
          useOwnAnchor: useOwn,
          final24hMi: ownFinalMi,
          t100miS: own100S,
          anchorMi,
          anchorH,
        });
        if (!res.x.length) return;

        const color = isBench ? REF_COLORS[idx % REF_COLORS.length] : LIVE_COLORS[idx % LIVE_COLORS.length];
        const prefix = isBench ? `${runner.name} '${String(runner.year).slice(-2)}` : `★ ${runner.name}`;

        cushionTraces.push({
          x: res.x,
          y: res.cushion,
          mode: 'lines',
          type: 'scatter',
          line: { color, width: isBench ? 1.8 : 3.0, dash: isBench ? 'dash' : 'solid' },
          name: prefix,
          text: res.hoverCushion.map((h) => `<b>${prefix}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });

        res.requiredPace.forEach((v) => {
          if (v != null && isFinite(v)) allReqPaces.push(v);
        });

        reqTraces.push({
          x: res.x,
          y: res.requiredPace,
          mode: 'lines',
          type: 'scatter',
          connectgaps: false,
          line: { color, width: isBench ? 1.8 : 3.0, dash: isBench ? 'dash' : 'solid' },
          name: prefix,
          text: res.hoverReq.map((h) => `<b>${prefix}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });
      });
    };

    addEntries(selectedBenchmarks, true);
    addEntries(activeRunners, false);

    const targetPaceSec = mode === '24h'
      ? DSDataEngine.DAY_S / targetMi
      : (targetHours * 3600) / 100.0;
    allReqPaces.push(targetPaceSec);

    const cushionShapes = [{
      type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 0, y1: 0,
      line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 1.6 },
    }];
    const reqShapes = [{
      type: 'line', xref: 'paper', x0: 0, x1: 1, y0: targetPaceSec, y1: targetPaceSec,
      line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 1.6 },
    }];
    if (mode === '24h' && isScrubbing) {
      const clockShape = {
        type: 'line', xref: 'x', yref: 'paper', x0: scrubHours, x1: scrubHours, y0: 0, y1: 1,
        line: { color: '#22d3ee', dash: 'dash', width: 1.5 },
      };
      cushionShapes.push(clockShape);
      reqShapes.push(Object.assign({}, clockShape));
    }

    const sizeOverride = wideWidth ? { width: wideWidth, autosize: false } : { autosize: true };

    Plotly.react(
      cushionId,
      cushionTraces,
      makeLayout(Object.assign({
        xaxis: {
          title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
          range: mode === '24h' ? [0, 24.3] : [0, 101.5],
        },
        yaxis: {
          title: mode === '24h'
            ? 'Distance Banked vs Even-Split Schedule (mi)'
            : 'Minutes Banked vs Even-Split Schedule (min)',
          zeroline: true,
          zerolinecolor: TARGET_LINE_COLOR,
        },
        shapes: cushionShapes,
      }, sizeOverride)),
      PLOT_CFG
    );

    const rawMinReq = allReqPaces.length ? Math.min(...allReqPaces) : 360;
    const rawMaxReq = allReqPaces.length ? Math.max(...allReqPaces) : 720;
    const minReqDisp = Math.max(200, Math.floor(rawMinReq - 20));
    const maxReqDisp = Math.min(1360, Math.ceil(rawMaxReq + 25));
    const yReqCfg = Object.assign({
      title: 'Required Closing Pace to Hit Target (min/mi, up = faster)',
      range: [maxReqDisp, minReqDisp],
    }, makePaceTicks(minReqDisp, maxReqDisp));

    Plotly.react(
      reqId,
      reqTraces,
      makeLayout(Object.assign({
        xaxis: {
          title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
          range: mode === '24h' ? [0, 24.3] : [0, 101.5],
        },
        yaxis: yReqCfg,
        shapes: reqShapes,
        annotations: [{
          xref: 'paper', x: 0.99, y: targetPaceSec, yref: 'y',
          xanchor: 'right', yanchor: 'bottom',
          text: `even target pace → ${DSDataEngine.fmtPace(targetPaceSec)}/mi`,
          showarrow: false,
          font: { color: TARGET_LINE_COLOR, size: 11 },
          bgcolor: 'rgba(15,20,25,0.85)',
        }],
      }, sizeOverride)),
      PLOT_CFG
    );
  }

  function renderRollingPace(containerId, ctx) {
    const {
      mode, targetMi, targetHours, activeRunners,
      selectedBenchmarks, paceWindow, paceXAxis, wideWidth,
    } = ctx;

    const traces = [];
    const movingPaces = [];
    const pendingStopTraces = [];
    const stopSummary = [];
    const singleMode = activeRunners.length + selectedBenchmarks.length === 1;

    const addPace = (item, idx, isBench) => {
      const runner = isBench ? item : item.runner;
      let points = isBench ? DSDataEngine.normalizePoints(item, 400) : item.points;
      if (mode === '100mi') {
        points = DSDataEngine.sliceTo100Miles(points);
      }
      if (points.length < 2) return;

      const res = DSDataEngine.computeRollingPaceAndStops(points, paceWindow, paceXAxis);
      if (!res.x.length) return;

      const color = isBench ? REF_COLORS[idx % REF_COLORS.length] : LIVE_COLORS[idx % LIVE_COLORS.length];
      const name = isBench ? `${runner.name} '${String(runner.year).slice(-2)}` : `★ ${runner.name}`;
      res.movingPaceSec.forEach((v) => { if (v > 180 && v < 1500) movingPaces.push(v); });
      if (!res.isHighRes || singleMode) {
        res.paceSec.forEach((v) => { if (v > 180 && v < 1320) movingPaces.push(v); });
      }

      if (singleMode && res.isHighRes) {
        traces.push({
          x: res.x,
          y: res.paceSec,
          mode: 'lines',
          type: 'scatter',
          line: { color: '#38bdf8', width: 1.8 },
          opacity: 0.55,
          name: `${name} (Elapsed)`,
          text: res.hover.map((h) => `<b>${name}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });
        traces.push({
          x: res.x,
          y: res.movingPaceSec,
          mode: 'lines',
          type: 'scatter',
          line: { color: '#4ade80', width: 2.8 },
          name: `${name} (Moving)`,
          text: res.hover.map((h) => `<b>${name}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });
      } else {
        traces.push({
          x: res.x,
          y: res.movingPaceSec,
          mode: 'lines',
          type: 'scatter',
          line: { color, width: isBench ? 1.8 : 2.8, dash: isBench ? 'dash' : 'solid' },
          name: `${name} (${res.isHighRes ? 'moving' : 'blocks'})`,
          text: res.hover.map((h) => `<b>${name}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });
      }

      if (res.stopPts.x.length && paceWindow <= 3) {
        pendingStopTraces.push({
          x: res.stopPts.x,
          rawY: res.stopPts.y,
          name: `${name} stops (${res.stopCount})`,
          text: res.stopPts.hover.map((h) => `<b>${name}</b><br>${h}`),
        });
      }

      if (res.isHighRes) {
        stopSummary.push({
          name,
          stopCount: res.stopCount,
          stopTimeSec: res.stopTimeSec,
        });
      }
    };

    selectedBenchmarks.forEach((b, i) => addPace(b, i, true));
    activeRunners.forEach((r, i) => addPace(r, i, false));

    const targetPaceSec = mode === '24h'
      ? DSDataEngine.DAY_S / targetMi
      : (targetHours * 3600) / 100.0;
    movingPaces.push(targetPaceSec);

    const minP = movingPaces.length ? Math.min(...movingPaces) : 360;
    const maxP = movingPaces.length ? Math.max(...movingPaces) : 720;
    const minDisp = Math.max(220, Math.floor(minP - 20));
    const maxDisp = Math.min(1320, Math.ceil(Math.max(maxP + 25, targetPaceSec + 45)));

    for (const st of pendingStopTraces) {
      traces.push({
        x: st.x,
        y: st.rawY.map((v) => Math.min(v, maxDisp - 8)),
        mode: 'markers',
        type: 'scatter',
        marker: { color: '#ef4444', size: 7, symbol: 'diamond' },
        name: st.name,
        text: st.text,
        hovertemplate: '%{text}<extra></extra>',
      });
    }

    const yCfg = Object.assign(
      { title: 'Pace (min/mi, up = faster)', range: [maxDisp, minDisp] },
      makePaceTicks(minDisp, maxDisp)
    );

    Plotly.react(
      containerId,
      traces,
      makeLayout(Object.assign({
        xaxis: { title: paceXAxis === 'hours' ? 'Elapsed Hours' : 'Miles Covered' },
        yaxis: yCfg,
        shapes: [{
          type: 'line', xref: 'paper', x0: 0, x1: 1, y0: targetPaceSec, y1: targetPaceSec,
          line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 1.6 },
        }],
      }, wideWidth ? { width: wideWidth, autosize: false } : { autosize: true })),
      PLOT_CFG
    );

    return stopSummary;
  }

  function renderMilestoneTable(containerEl, ctx) {
    const { activeRunners, selectedBenchmarks, scrubHours } = ctx;
    const isTruncated = scrubHours != null && scrubHours < 23.99;
    const rows = [];

    for (const item of activeRunners) {
      if (!item.points.length) continue;
      rows.push({
        label: `★ ${item.runner.name} (${ctx.editionYear})`,
        meta: `#${item.runner.bib || '?'} · ${item.runner.country || ''} ${item.runner.sex || ''}`.trim(),
        ms: DSDataEngine.computeMilestones(item.points, item.runner, isTruncated),
        isLive: true,
      });
    }
    for (const b of selectedBenchmarks) {
      const pts = DSDataEngine.normalizePoints(b, 400);
      if (!pts.length) continue;
      rows.push({
        label: `${b.name} (${b.year})`,
        meta: b.series,
        ms: DSDataEngine.computeMilestones(pts, b),
        isLive: false,
      });
    }

    if (!rows.length) {
      containerEl.innerHTML = '<div class="empty-msg">Select an athlete or historical benchmark to inspect milestone splits.</div>';
      return;
    }

    const fmtSplitPct = (pct) => {
      if (pct == null || !isFinite(pct)) return '—';
      const cls = pct < 0 ? 'neg' : pct <= 1.0 ? 'even' : 'pos';
      return `<span class="pill ${cls}">${pct > 0 ? '+' : ''}${pct.toFixed(2)}%</span>`;
    };

    const cols = [
      'Athlete / Edition', '50 km', '50 mi', '6h', '100 km', '12h',
      '100 mi', '18h', '200 km', '24h', '24h Split', '100mi Split', 'Stops',
    ];

    let html = `<div tabindex="0" role="region" aria-labelledby="milestone-table-caption" class="table-wrapper">`;
    html += `<table class="milestone-table" style="${cols.map((c, i) => `--label-${i + 1}:'${c}'`).join(';')}">`;
    html += `<caption id="milestone-table-caption" class="sr-only">Head-to-head milestone splits comparison</caption>`;
    html += `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`;

    for (const r of rows) {
      const m = r.ms;
      const stopTxt = m.stopCount > 0 ? `${m.stopCount} (${DSDataEngine.fmtHMS(m.stopTimeSec)})` : '0';
      html += `<tr class="${r.isLive ? 'row-live' : ''}">`;
      html += `<th><div class="tbl-name">${escapeHtml(r.label)}</div><div class="tbl-sub">${escapeHtml(r.meta)}</div></th>`;
      html += `<td>${m.t50k ? DSDataEngine.fmtHMS(m.t50k) : '—'}</td>`;
      html += `<td>${m.t50mi ? DSDataEngine.fmtHMS(m.t50mi) : '—'}</td>`;
      html += `<td>${m.d6h_mi ? m.d6h_mi.toFixed(2) + ' mi' : '—'}</td>`;
      html += `<td>${m.t100k ? DSDataEngine.fmtHMS(m.t100k) : '—'}</td>`;
      html += `<td>${m.d12h_mi ? m.d12h_mi.toFixed(2) + ' mi' : '—'}</td>`;
      html += `<td>${m.t100mi ? DSDataEngine.fmtHMS(m.t100mi) : '—'}</td>`;
      html += `<td>${m.d18h_mi ? m.d18h_mi.toFixed(2) + ' mi' : '—'}</td>`;
      html += `<td>${m.t200k ? DSDataEngine.fmtHMS(m.t200k) : '—'}</td>`;
      html += `<td>${m.d24h_mi ? m.d24h_mi.toFixed(2) + ' mi' : '—'}</td>`;
      html += `<td>${fmtSplitPct(m.split24)}</td>`;
      html += `<td>${fmtSplitPct(m.split100)}</td>`;
      html += `<td>${stopTxt}</td>`;
      html += `</tr>`;
    }
    html += `</tbody></table></div>`;
    containerEl.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  global.DSCharts = {
    LIVE_COLORS,
    REF_COLORS,
    renderForesight,
    renderCushionAndRequired,
    renderRollingPace,
    renderMilestoneTable,
  };
})(window);
