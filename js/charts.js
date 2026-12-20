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
    paper_bgcolor: '#141a23',
    plot_bgcolor: '#0b0f15',
    autosize: true,
    font: {
      color: '#e6edf3',
      size: 13.5,
      family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    },
    margin: { l: 68, r: 24, t: 38, b: 52 },
    xaxis: {
      gridcolor: '#1d2735',
      zerolinecolor: '#3a4655',
      tickfont: { size: 12.5, color: '#cbd5e1' },
      title: { font: { size: 13.5, color: '#cbd5e1' } },
    },
    yaxis: {
      gridcolor: '#1d2735',
      zerolinecolor: '#3a4655',
      tickfont: { size: 12.5, color: '#cbd5e1' },
      title: { font: { size: 13.5, color: '#cbd5e1' } },
    },
    legend: {
      orientation: 'h',
      yanchor: 'bottom',
      y: 1.02,
      xanchor: 'left',
      x: 0,
      bgcolor: 'rgba(11,15,21,0.72)',
      font: { size: 12, color: '#e6edf3' },
    },
    hovermode: 'closest',
  };

  const PLOT_CFG = {
    responsive: true,
    displaylogo: false,
    scrollZoom: true,
    modeBarButtonsToRemove: ['lasso2d', 'select2d'],
  };

  const PLOT_CFG_MOBILE = {
    responsive: true,
    displaylogo: false,
    scrollZoom: false,
    displayModeBar: false,
  };

  function getPlotConfig(isMobile) {
    return isMobile ? PLOT_CFG_MOBILE : PLOT_CFG;
  }

  function normalizeAxisTitle(val, size) {
    if (typeof val === 'string') {
      return { text: val, font: { size, color: '#cbd5e1' } };
    }
    return val;
  }

  function makeLayout(overrides, opts = {}) {
    const o = typeof opts === 'boolean' ? { cinemaMode: opts } : (opts || {});
    const cinemaMode = !!o.cinemaMode;
    const isMobile = !!o.isMobile;
    const base = structuredClone(BASE_LAYOUT);
    const titleSize = isMobile ? 11.5 : (cinemaMode ? 15 : 13.5);
    const tickSize = isMobile ? 11 : (cinemaMode ? 14 : 12.5);
    base.font.size = isMobile ? 11.5 : (cinemaMode ? 15 : 13.5);
    base.legend.font.size = isMobile ? 10.5 : (cinemaMode ? 13 : 12);
    base.xaxis.tickfont.size = tickSize;
    base.yaxis.tickfont.size = tickSize;
    base.xaxis.title.font.size = titleSize;
    base.yaxis.title.font.size = titleSize;
    base.uirevision = o.uiRevision || 'ds-live';
    if (isMobile) {
      base.showlegend = false;
      base.dragmode = false;
      base.margin = { l: 44, r: 10, t: 10, b: 36 };
    }

    for (const [k, v] of Object.entries(overrides || {})) {
      if ((k === 'xaxis' || k === 'yaxis') && v && typeof v === 'object') {
        const copy = Object.assign({}, v);
        if (copy.title !== undefined) copy.title = normalizeAxisTitle(copy.title, titleSize);
        Object.assign(base[k], copy);
      } else if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
        Object.assign(base[k], v);
      } else {
        base[k] = v;
      }
    }
    return base;
  }

  function makeHorizonTicks(mode, endX) {
    const vals = [];
    const text = [];
    if (mode === '24h') {
      const step = endX <= 3 ? 0.5 : endX <= 8 ? 1 : endX <= 16 ? 2 : 4;
      for (let v = 0; v <= endX + 1e-6; v += step) {
        const clean = Number(v.toFixed(2));
        vals.push(clean);
        if (Math.abs(clean - Math.round(clean)) < 1e-4) {
          text.push(`${Math.round(clean)}h`);
        } else {
          const h = Math.floor(clean);
          const m = Math.round((clean - h) * 60);
          text.push(`${h}:${String(m).padStart(2, '0')}`);
        }
      }
    } else {
      const step = endX <= 20 ? 5 : endX <= 50 ? 10 : 20;
      for (let v = 0; v <= endX + 1e-6; v += step) {
        const clean = Number(v.toFixed(1));
        vals.push(clean);
        text.push(clean === endX && endX >= 100 ? `${clean} mi` : `${clean}`);
      }
    }
    return { tickmode: 'array', tickvals: vals, ticktext: text };
  }

  function sliceSeriesToHorizon(ser, maxX) {
    if (maxX == null || !ser || !ser.x || !ser.x.length) return ser;
    if (ser.x[ser.x.length - 1] <= maxX) return ser;
    const x = [];
    const y = [];
    const gap = [];
    const actual = [];
    const hover = [];
    let lastIdx = -1;
    for (let i = 0; i < ser.x.length; i++) {
      if (ser.x[i] <= maxX) {
        x.push(ser.x[i]);
        if (ser.y) y.push(ser.y[i]);
        if (ser.gap) gap.push(ser.gap[i]);
        if (ser.actual) actual.push(ser.actual[i]);
        if (ser.hover) hover.push(ser.hover[i]);
        lastIdx = i;
      } else {
        break;
      }
    }
    if (lastIdx >= 0 && ser.x[lastIdx] < maxX - 1e-4 && lastIdx + 1 < ser.x.length) {
      x.push(Number(maxX.toFixed(4)));
      if (ser.y) y.push(Number(interpAtX(ser.x, ser.y, maxX).toFixed(3)));
      if (ser.gap) gap.push(Number(interpAtX(ser.x, ser.gap, maxX).toFixed(3)));
      if (ser.actual) actual.push(Number(interpAtX(ser.x, ser.actual, maxX).toFixed(4)));
      if (ser.hover) hover.push(ser.hover[lastIdx]);
    }
    return Object.assign({}, ser, { x, y, gap, actual, hover });
  }

  function sliceParallelSeries(xs, arrays, maxX) {
    if (maxX == null || !xs || !xs.length || xs[xs.length - 1] <= maxX) {
      return Object.assign({ x: xs }, arrays);
    }
    const outX = [];
    const outArrays = {};
    const keys = Object.keys(arrays);
    for (const k of keys) outArrays[k] = [];
    let lastIdx = -1;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] <= maxX) {
        outX.push(xs[i]);
        for (const k of keys) outArrays[k].push(arrays[k][i]);
        lastIdx = i;
      } else {
        break;
      }
    }
    if (lastIdx >= 0 && xs[lastIdx] < maxX - 1e-4 && lastIdx + 1 < xs.length) {
      const t = (maxX - xs[lastIdx]) / (xs[lastIdx + 1] - xs[lastIdx]);
      outX.push(Number(maxX.toFixed(4)));
      for (const k of keys) {
        const a = arrays[k][lastIdx];
        const b = arrays[k][lastIdx + 1];
        if (typeof a === 'number' && typeof b === 'number' && isFinite(a) && isFinite(b)) {
          outArrays[k].push(Number((a + t * (b - a)).toFixed(3)));
        } else {
          outArrays[k].push(a);
        }
      }
    }
    return Object.assign({ x: outX }, outArrays);
  }

  function shortRunnerName(fullName, year, isLive, isMobile = false) {
    const parts = String(fullName || '').trim().split(/\s+/);
    const last = parts.length > 1 ? parts[parts.length - 1] : parts[0];
    if (isLive) return isMobile ? `★ ${last.slice(0, 10)}` : `★ ${last}`;
    return isMobile ? `${last.slice(0, 9)} '${String(year || '').slice(-2)}` : `${last} '${String(year || '').slice(-2)}`;
  }

  function buildDirectLineLabels(labelItems, yVals, opts) {
    if (!labelItems.length) return [];
    const cinemaMode = !!opts.cinemaMode;
    const isMobile = !!opts.isMobile;
    const finiteY = yVals.filter((v) => isFinite(v));
    let yMin = finiteY.length ? Math.min(...finiteY) : -10;
    let yMax = finiteY.length ? Math.max(...finiteY) : 10;
    if (opts.includeZero && yMin > 0) yMin = 0;
    if (opts.includeZero && yMax < 0) yMax = 0;
    const span = Math.max(yMax - yMin, 1);
    const minGap = span * (isMobile ? 0.082 : (cinemaMode ? 0.068 : 0.056));

    const sorted = labelItems
      .filter((it) => isFinite(it.y) && isFinite(it.x))
      .map((it) => Object.assign({}, it, { adjY: it.y }))
      .sort((a, b) => a.adjY - b.adjY);

    if (!opts.peakMode) {
      // Two-pass vertical relaxation so adjacent endpoint pills never collide
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].adjY - sorted[i - 1].adjY < minGap) {
          sorted[i].adjY = sorted[i - 1].adjY + minGap;
        }
      }
      const totalPush = sorted.length
        ? Math.max(0, sorted[sorted.length - 1].adjY - Math.max(yMax, sorted[sorted.length - 1].y))
        : 0;
      if (totalPush > 0) {
        for (const it of sorted) it.adjY -= totalPush * 0.5;
      }
      for (let i = sorted.length - 2; i >= 0; i--) {
        if (sorted[i + 1].adjY - sorted[i].adjY < minGap) {
          sorted[i].adjY = sorted[i + 1].adjY - minGap;
        }
      }
    }

    return sorted.map((it) => ({
      x: it.x,
      y: it.adjY,
      xref: 'x',
      yref: 'y',
      xanchor: it.xanchor || 'left',
      yanchor: it.yanchor || 'middle',
      xshift: it.xshift != null ? it.xshift : (isMobile ? 5 : 7),
      yshift: it.yshift || 0,
      text: `<b>${it.text}</b>`,
      showarrow: false,
      font: {
        color: it.isLive ? '#ffffff' : it.color,
        size: isMobile ? 10 : (cinemaMode ? 12.5 : 11.2),
      },
      bgcolor: 'rgba(11, 15, 21, 0.90)',
      bordercolor: it.color,
      borderwidth: it.isLive ? (isMobile ? 1.5 : 2) : (isMobile ? 1 : 1.3),
      borderpad: isMobile ? 2 : 3,
    }));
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
      showLineLabels: rawShowLabels, cinemaMode: rawCinema,
      isMobile: rawMobile, xHorizon: rawHorizon, uiRevision,
    } = ctx;
    const showLineLabels = rawShowLabels !== false;
    const cinemaMode = !!rawCinema;
    const isMobile = !!rawMobile;
    const xHorizon = rawHorizon != null && isFinite(rawHorizon) ? Number(rawHorizon) : null;
    const yMode = rawYMode === 'relative' ? 'target' : (rawYMode || 'target');
    const isAbs = yMode === 'absolute';
    const isShape = yMode === 'shape';
    const isScrubbing = scrubHours != null && scrubHours < 23.99;

    const traces = [];
    const labelItems = [];
    const allYVals = [];
    const endX = xHorizon || (mode === '24h' ? 24 : 100);
    const targetVal = mode === '24h' ? targetMi * (endX / 24.0) : targetHours * (endX / 100.0);

    // Optional faint background negative/even cohort envelope (always shape-centered on 0 or shifted onto Target)
    if (showEnvelope && Array.isArray(cohortEnvelope) && cohortEnvelope.length) {
      for (const env of cohortEnvelope) {
        if (mode === '24h' && !env.has_24h) continue;
        if (mode === '100mi' && (!env.has_100mi || (targetHours < 14.5 && env.t_100mi_s > 15 * 3600))) continue;
        const pts = DSDataEngine.normalizePoints(env, 400);
        const fullSer = DSDataEngine.computeForesightSeries(pts, {
          mode,
          yMode: 'shape',
          useOwnAnchor: true,
          final24hMi: env.final_24h_mi,
          t100miS: env.t_100mi_s,
        });
        const ser = sliceSeriesToHorizon(fullSer, xHorizon);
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
      const pts = DSDataEngine.normalizePoints(b, 400);
      if (!pts.length) return;
      const t100Val = b.t_100mi_s || DSDataEngine.interpolateTimeAtDist(pts, DSDataEngine.TARGET_100MI_M);
      if (mode === '100mi' && !b.has_100mi && !t100Val) return;
      const canUseOwn = mode === '24h' ? !!(b.has_24h && b.final_24h_mi) : !!t100Val;
      const fullSer = DSDataEngine.computeForesightSeries(pts, {
        mode,
        yMode,
        useOwnAnchor: isShape && canUseOwn,
        final24hMi: b.final_24h_mi,
        t100miS: t100Val,
        anchorMi: targetMi,
        anchorH: targetHours,
      });
      const ser = sliceSeriesToHorizon(fullSer, xHorizon);
      if (!ser.x.length) return;
      if (mode === '100mi' && isAbs) {
        ser.y.forEach((v) => allAbsHours.push(v));
      }
      const color = REF_COLORS[idx % REF_COLORS.length];
      const splitTag = mode === '24h'
        ? (b.has_24h && b.split_24h_pct != null ? ` · ${b.split_24h_pct > 0 ? '+' : ''}${b.split_24h_pct}%` : '')
        : (b.split_100mi_pct != null ? ` · ${b.split_100mi_pct > 0 ? '+' : ''}${b.split_100mi_pct}%` : '');
      const markTag = mode === '24h'
        ? (b.has_24h && b.final_24h_mi != null
            ? `${b.final_24h_mi} mi`
            : (t100Val ? `100mi · ${DSDataEngine.fmtHMS(t100Val)}` : `${pts[pts.length - 1].d_mi.toFixed(1)} mi`))
        : DSDataEngine.fmtHMS(t100Val);
      const baseName = b.short_label || `${b.name} '${String(b.year).slice(-2)}`;
      const label = `${baseName} (${markTag}${splitTag})`;

      traces.push({
        x: ser.x,
        y: ser.y,
        mode: 'lines',
        type: 'scatter',
        line: { color, width: isMobile ? 2.1 : 2.6, dash: idx % 2 === 0 ? 'dash' : 'dot' },
        opacity: 0.92,
        name: label,
        text: ser.hover.map((h) => `<b>${b.name} — ${b.year} ${b.series}</b><br>${h}`),
        hovertemplate: '%{text}<extra></extra>',
      });

      ser.y.forEach((v) => { if (isFinite(v)) allYVals.push(v); });
      if (showLineLabels && ser.x.length) {
        const lastIdx = ser.x.length - 1;
        const shortName = b.short_label || shortRunnerName(b.name, b.year, false, isMobile);
        const unit = isMobile ? '' : (mode === '24h' ? ' mi' : ' min');
        if (isShape && ser.x.length > 2) {
          let peakIdx = 1;
          for (let i = 1; i < ser.y.length - 1; i++) {
            if (Math.abs(ser.y[i]) > Math.abs(ser.y[peakIdx])) peakIdx = i;
          }
          const py = Math.abs(ser.y[peakIdx]) < 0.05 ? 0 : ser.y[peakIdx];
          labelItems.push({
            x: ser.x[peakIdx],
            y: py,
            xanchor: 'center',
            yanchor: py >= 0 ? 'bottom' : 'top',
            xshift: 0,
            yshift: py >= 0 ? 5 : -5,
            text: `${shortName} ${py >= 0 ? '+' : ''}${py.toFixed(1)}${unit}`,
            color,
            isLive: false,
          });
        } else {
          const g = Math.abs(ser.gap[lastIdx]) < 0.05 ? 0 : ser.gap[lastIdx];
          const valStr = isAbs
            ? (mode === '24h' ? `${ser.actual[lastIdx].toFixed(1)}${isMobile ? '' : ' mi'}` : DSDataEngine.fmtHoursToHMS(ser.actual[lastIdx]))
            : `${g >= 0 ? '+' : ''}${g.toFixed(1)}${unit}`;
          labelItems.push({
            x: ser.x[lastIdx],
            y: ser.y[lastIdx],
            text: `${shortName} ${valStr}`,
            color,
            isLive: false,
          });
        }
      }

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

      const fullSer = DSDataEngine.computeForesightSeries(points, {
        mode,
        yMode,
        useOwnAnchor: useOwnFinish,
        final24hMi: ownFinalMi,
        t100miS: own100S,
        anchorMi,
        anchorH,
      });
      const ser = sliceSeriesToHorizon(fullSer, xHorizon);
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
        line: { color, width: isMobile ? 3.2 : 4.0 },
        name: label,
        text: ser.hover.map((h) => `<b>${runner.name} (#${runner.bib || '?'})</b><br>${h}`),
        hovertemplate: '%{text}<extra></extra>',
      });

      ser.y.forEach((v) => { if (isFinite(v)) allYVals.push(v); });
      if (showLineLabels && ser.x.length) {
        const shortName = shortRunnerName(runner.name, ctx.editionYear, true, isMobile);
        const unit = isMobile ? '' : (mode === '24h' ? ' mi' : ' min');
        if (isShape && ser.x.length > 2) {
          let peakIdx = 1;
          for (let i = 1; i < ser.y.length - 1; i++) {
            if (Math.abs(ser.y[i]) > Math.abs(ser.y[peakIdx])) peakIdx = i;
          }
          const py = Math.abs(ser.y[peakIdx]) < 0.05 ? 0 : ser.y[peakIdx];
          labelItems.push({
            x: ser.x[peakIdx],
            y: py,
            xanchor: 'center',
            yanchor: py >= 0 ? 'bottom' : 'top',
            xshift: 0,
            yshift: py >= 0 ? 6 : -6,
            text: `${shortName} ${py >= 0 ? '+' : ''}${py.toFixed(1)}${unit}`,
            color,
            isLive: true,
          });
        } else {
          const g = Math.abs(ser.gap[lastIdx]) < 0.05 ? 0 : ser.gap[lastIdx];
          const valStr = isAbs
            ? (mode === '24h' ? `${ser.actual[lastIdx].toFixed(1)}${isMobile ? '' : ' mi'}` : DSDataEngine.fmtHoursToHMS(ser.actual[lastIdx]))
            : `${g >= 0 ? '+' : ''}${g.toFixed(1)}${unit}`;
          labelItems.push({
            x: ser.x[lastIdx],
            y: ser.y[lastIdx],
            text: `${shortName} ${valStr}`,
            color,
            isLive: true,
          });
        }
      }

      traces.push({
        x: [ser.x[lastIdx]],
        y: [ser.y[lastIdx]],
        mode: 'markers',
        type: 'scatter',
        marker: {
          color,
          size: isMobile ? 8 : 11,
          line: { color: '#0b0f15', width: isMobile ? 1.5 : 2 },
        },
        showlegend: false,
        text: [`<b>${runner.name} (Current)</b><br>${ser.hover[lastIdx]}`],
        hovertemplate: '%{text}<extra></extra>',
      });
    });

    if (mode === '100mi' && isAbs) {
      allAbsHours.push(targetVal);
    }

    const paceTag = mode === '24h'
      ? DSDataEngine.fmtPace(DSDataEngine.DAY_S / targetMi)
      : DSDataEngine.fmtPace((targetHours * 3600) / 100.0);

    const refLabel = isMobile
      ? `Target ${mode === '24h' ? targetMi.toFixed(1) + ' mi' : DSDataEngine.fmtHoursToHMS(targetHours)} · ${paceTag}/mi`
      : isAbs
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
      title: isMobile
        ? (isAbs
            ? (mode === '24h' ? 'Distance (mi)' : 'Elapsed (H:MM)')
            : isShape
              ? (mode === '24h' ? 'Vs Own Avg (mi)' : 'Vs Own Avg (min)')
              : (mode === '24h' ? 'Ahead / Behind (mi)' : 'Ahead / Behind (min)'))
        : (isAbs
            ? (mode === '24h' ? 'Cumulative Distance (mi)' : 'Elapsed Time (H:MM, below schedule = faster)')
            : isShape
              ? (mode === '24h' ? 'Miles Ahead / Behind Own 24h Avg Pace (0 at start & finish)' : 'Minutes Ahead / Behind Own 100mi Avg Pace (0 at start & finish)')
              : (mode === '24h' ? 'Miles Ahead / Behind Target Pace (mi, + = ahead)' : 'Minutes Ahead / Behind Target Pace (min, + = ahead)')),
      zeroline: !isAbs,
      zerolinecolor: '#5a6b7d',
    };

    if (mode === '100mi' && isAbs) {
      const maxH = allAbsHours.length ? Math.max(...allAbsHours, targetVal) : targetVal;
      if (isFinite(maxH) && maxH > 0) {
        Object.assign(yAxisCfg, makeHourTicks(0, maxH));
      }
    }

    const padRightForLabels = showLineLabels && !isShape;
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
            line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 2.2 },
          }
        : {
            type: 'line',
            xref: 'paper',
            x0: 0,
            x1: 1,
            y0: 0,
            y1: 0,
            line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 2.2 },
          },
    ];
    const annotations = [
      isAbs
        ? {
            xref: isMobile ? 'paper' : 'x',
            x: isMobile ? 0.01 : endX,
            y: isMobile ? 0.98 : targetVal,
            yref: isMobile ? 'paper' : 'y',
            xanchor: isMobile ? 'left' : 'right',
            yanchor: isMobile ? 'top' : 'bottom',
            text: refLabel,
            showarrow: false,
            font: { color: TARGET_LINE_COLOR, size: isMobile ? 10 : (cinemaMode ? 12.5 : 11.5) },
            bgcolor: 'rgba(11, 15, 21, 0.88)',
          }
        : isMobile
          ? {
              xref: 'paper',
              x: 0.01,
              y: 0,
              yref: 'y',
              xanchor: 'left',
              yanchor: 'top',
              yshift: -3,
              text: refLabel,
              showarrow: false,
              font: { color: TARGET_LINE_COLOR, size: 10 },
              bgcolor: 'rgba(11, 15, 21, 0.88)',
            }
          : padRightForLabels
            ? {
                xref: 'x',
                x: endX * 0.99,
                y: 0,
                yref: 'y',
                xanchor: 'right',
                yanchor: 'bottom',
                text: refLabel,
                showarrow: false,
                font: { color: TARGET_LINE_COLOR, size: cinemaMode ? 12.5 : 11.5 },
                bgcolor: 'rgba(11, 15, 21, 0.88)',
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
                font: { color: TARGET_LINE_COLOR, size: cinemaMode ? 12.5 : 11.5 },
                bgcolor: 'rgba(11, 15, 21, 0.88)',
              },
    ];

    if (showLineLabels && labelItems.length) {
      allYVals.push(isAbs ? targetVal : 0);
      annotations.push(
        ...buildDirectLineLabels(labelItems, allYVals, {
          cinemaMode,
          isMobile,
          peakMode: isShape,
          includeZero: !isAbs,
        })
      );
    }

    if (mode === '24h' && isScrubbing) {
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: scrubHours,
        x1: scrubHours,
        y0: 0,
        y1: 1,
        line: { color: '#22d3ee', dash: 'dash', width: 1.8 },
      });
      annotations.push({
        x: scrubHours,
        xref: 'x',
        y: 0.98,
        yref: 'paper',
        xanchor: scrubHours > endX * 0.78 ? 'right' : 'left',
        yanchor: 'top',
        text: `Clock: ${scrubHours.toFixed(2)}h`,
        showarrow: false,
        font: { color: '#22d3ee', size: isMobile ? 10 : (cinemaMode ? 13 : 11.5) },
        bgcolor: 'rgba(11, 15, 21, 0.9)',
      });
    }

    const padFactor = isMobile ? 1.5 : 1.185;
    const xRangeMax = padRightForLabels ? Number((endX * padFactor).toFixed(2)) : Number((endX * 1.02).toFixed(2));
    const tickCfg = padRightForLabels ? makeHorizonTicks(mode, endX) : (xHorizon ? makeHorizonTicks(mode, endX) : {});

    const layout = makeLayout(Object.assign({
      margin: isMobile ? { l: 44, r: 10, t: 10, b: 36 } : { l: 68, r: padRightForLabels ? 18 : 24, t: 38, b: 52 },
      xaxis: Object.assign({
        title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
        range: [0, xRangeMax],
      }, tickCfg),
      yaxis: yAxisCfg,
      shapes,
      annotations,
    }, wideWidth ? { width: wideWidth, autosize: false } : { autosize: true }), { cinemaMode, isMobile, uiRevision });

    Plotly.react(containerId, traces, layout, getPlotConfig(isMobile));
    return traces.length;
  }

  function renderCushionAndRequired(cushionId, reqId, ctx) {
    const {
      mode, yMode: rawYMode, targetMi, targetHours, activeRunners,
      selectedBenchmarks, scrubHours, wideWidth, cinemaMode: rawCinema,
      isMobile: rawMobile, xHorizon: rawHorizon, uiRevision,
    } = ctx;
    const cinemaMode = !!rawCinema;
    const isMobile = !!rawMobile;
    const xHorizon = rawHorizon != null && isFinite(rawHorizon) ? Number(rawHorizon) : null;
    const endX = xHorizon || (mode === '24h' ? 24 : 100);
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

        const ownFinalMi = isBench
          ? item.final_24h_mi
          : (runner.final_m ? runner.final_m / DSDataEngine.MILE_M : points[points.length - 1].d_mi);
        const own100S = isBench
          ? (item.t_100mi_s || DSDataEngine.interpolateTimeAtDist(points, DSDataEngine.TARGET_100MI_M))
          : (runner.t_100mi_s || DSDataEngine.interpolateTimeAtDist(points, DSDataEngine.TARGET_100MI_M));
        if (isBench && mode === '100mi' && !item.has_100mi && !own100S) return;

        const isCompleted = isBench
          ? (mode === '24h' ? !!(item.has_24h && item.final_24h_mi) : !!own100S)
          : (
              (mode === '24h' && points[points.length - 1].t >= 22.5 * 3600) ||
              (mode === '100mi' && own100S && points[points.length - 1].d_mi >= 99.9)
            );
        const useOwn = isShape && isCompleted;

        const anchorMi = !isBench && item.customTargetMi != null ? item.customTargetMi : targetMi;
        const anchorH = !isBench && item.customTargetH != null ? item.customTargetH : targetHours;

        const fullRes = DSDataEngine.computeCushionAndRequiredSeries(points, {
          mode,
          useOwnAnchor: useOwn,
          final24hMi: ownFinalMi,
          t100miS: own100S,
          anchorMi,
          anchorH,
        });
        const res = sliceParallelSeries(fullRes.x, {
          cushion: fullRes.cushion,
          requiredPace: fullRes.requiredPace,
          hoverCushion: fullRes.hoverCushion,
          hoverReq: fullRes.hoverReq,
        }, xHorizon);
        if (!res.x.length) return;

        const color = isBench ? REF_COLORS[idx % REF_COLORS.length] : LIVE_COLORS[idx % LIVE_COLORS.length];
        const prefix = isBench ? (runner.short_label || `${runner.name} '${String(runner.year).slice(-2)}`) : `★ ${runner.name}`;

        cushionTraces.push({
          x: res.x,
          y: res.cushion,
          mode: 'lines',
          type: 'scatter',
          line: { color, width: isBench ? (isMobile ? 2 : 2.3) : (isMobile ? 3 : 3.6), dash: isBench ? 'dash' : 'solid' },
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
          line: { color, width: isBench ? (isMobile ? 2 : 2.3) : (isMobile ? 3 : 3.6), dash: isBench ? 'dash' : 'solid' },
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
    const layoutOpts = { cinemaMode, isMobile, uiRevision };
    const xRangeMax = Number((endX * 1.02).toFixed(2));
    const tickCfg = xHorizon ? makeHorizonTicks(mode, endX) : {};

    Plotly.react(
      cushionId,
      cushionTraces,
      makeLayout(Object.assign({
        xaxis: Object.assign({
          title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
          range: [0, xRangeMax],
        }, tickCfg),
        yaxis: {
          title: isMobile
            ? (mode === '24h' ? 'Banked (mi)' : 'Banked (min)')
            : (mode === '24h'
                ? 'Distance Banked vs Even-Split Schedule (mi)'
                : 'Minutes Banked vs Even-Split Schedule (min)'),
          zeroline: true,
          zerolinecolor: TARGET_LINE_COLOR,
        },
        shapes: cushionShapes,
      }, sizeOverride), layoutOpts),
      getPlotConfig(isMobile)
    );

    const rawMinReq = allReqPaces.length ? Math.min(...allReqPaces) : 360;
    const rawMaxReq = allReqPaces.length ? Math.max(...allReqPaces) : 720;
    const minReqDisp = Math.max(200, Math.floor(rawMinReq - 20));
    const maxReqDisp = Math.min(1360, Math.ceil(rawMaxReq + 25), Math.ceil(targetPaceSec * 1.4 + 30));
    const yReqCfg = Object.assign({
      title: isMobile ? 'Req Pace (/mi)' : 'Required Pace to Hit Target (/mi, up = faster)',
      range: [maxReqDisp, minReqDisp],
    }, makePaceTicks(minReqDisp, maxReqDisp));

    Plotly.react(
      reqId,
      reqTraces,
      makeLayout(Object.assign({
        xaxis: Object.assign({
          title: mode === '24h' ? 'Elapsed Hours' : 'Miles Covered',
          range: [0, xRangeMax],
        }, tickCfg),
        yaxis: yReqCfg,
        shapes: reqShapes,
        annotations: [{
          xref: 'paper', x: isMobile ? 0.02 : 0.99, y: targetPaceSec, yref: 'y',
          xanchor: isMobile ? 'left' : 'right', yanchor: 'bottom',
          text: isMobile ? `target ${DSDataEngine.fmtPace(targetPaceSec)}/mi` : `even target pace → ${DSDataEngine.fmtPace(targetPaceSec)}/mi`,
          showarrow: false,
          font: { color: TARGET_LINE_COLOR, size: isMobile ? 10 : (cinemaMode ? 12.5 : 11.5) },
          bgcolor: 'rgba(11,15,21,0.88)',
        }],
      }, sizeOverride), layoutOpts),
      getPlotConfig(isMobile)
    );
  }

  function renderRollingPace(containerId, ctx) {
    const {
      mode, targetMi, targetHours, activeRunners,
      selectedBenchmarks, paceWindow, paceXAxis, wideWidth,
      showLineLabels: rawShowLabels, cinemaMode: rawCinema,
      isMobile: rawMobile, xHorizon: rawHorizon, uiRevision,
    } = ctx;
    const showLineLabels = rawShowLabels !== false;
    const cinemaMode = !!rawCinema;
    const isMobile = !!rawMobile;
    const xHorizon = rawHorizon != null && isFinite(rawHorizon) ? Number(rawHorizon) : null;
    let paceHorizon = null;
    if (xHorizon != null) {
      if (mode === '24h') {
        paceHorizon = paceXAxis === 'hours' ? xHorizon : Math.max(10, Math.ceil((xHorizon * (targetMi / 24)) / 5) * 5);
      } else {
        paceHorizon = paceXAxis === 'miles' ? xHorizon : Math.max(1.5, Math.ceil(((xHorizon / 100) * targetHours) * 2) / 2);
      }
    }

    const traces = [];
    const movingPaces = [];
    const labelItems = [];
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

      const fullRes = DSDataEngine.computeRollingPaceAndStops(points, paceWindow, paceXAxis);
      if (!fullRes.x.length) return;
      const sliced = sliceParallelSeries(fullRes.x, {
        paceSec: fullRes.paceSec,
        movingPaceSec: fullRes.movingPaceSec,
        hover: fullRes.hover,
      }, paceHorizon);
      const res = Object.assign({}, fullRes, sliced);

      const color = isBench ? REF_COLORS[idx % REF_COLORS.length] : LIVE_COLORS[idx % LIVE_COLORS.length];
      const name = isBench ? (runner.short_label || `${runner.name} '${String(runner.year).slice(-2)}`) : `★ ${runner.name}`;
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
          line: { color, width: isBench ? (isMobile ? 2 : 2.3) : (isMobile ? 3 : 3.6), dash: isBench ? 'dash' : 'solid' },
          name: `${name} (${res.isHighRes ? 'moving' : 'blocks'})`,
          text: res.hover.map((h) => `<b>${name}</b><br>${h}`),
          hovertemplate: '%{text}<extra></extra>',
        });
      }

      if (showLineLabels && res.x.length && !singleMode) {
        const lastIdx = res.x.length - 1;
        const py = res.movingPaceSec[lastIdx];
        if (py != null && isFinite(py)) {
          labelItems.push({
            x: res.x[lastIdx],
            y: py,
            text: `${(isBench && runner.short_label) || shortRunnerName(runner.name, isBench ? runner.year : ctx.editionYear, !isBench, isMobile)} ${DSDataEngine.fmtPace(py)}`,
            color,
            isLive: !isBench,
          });
        }
      }

      if (res.stopPts.x.length && paceWindow <= 3) {
        const stX = [];
        const stY = [];
        const stH = [];
        for (let i = 0; i < res.stopPts.x.length; i++) {
          if (paceHorizon == null || res.stopPts.x[i] <= paceHorizon) {
            stX.push(res.stopPts.x[i]);
            stY.push(res.stopPts.y[i]);
            stH.push(res.stopPts.hover[i]);
          }
        }
        if (stX.length) {
          pendingStopTraces.push({
            x: stX,
            rawY: stY,
            name: `${name} stops (${stX.length})`,
            text: stH.map((h) => `<b>${name}</b><br>${h}`),
          });
        }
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
        marker: { color: '#ef4444', size: isMobile ? 5.5 : 7, symbol: 'diamond' },
        name: st.name,
        text: st.text,
        hovertemplate: '%{text}<extra></extra>',
      });
    }

    const yCfg = Object.assign(
      { title: isMobile ? 'Pace (/mi)' : 'Pace (min/mi, up = faster)', range: [maxDisp, minDisp] },
      makePaceTicks(minDisp, maxDisp)
    );

    const paceAnnotations = [];
    let xMaxPace = paceHorizon;
    if (showLineLabels && labelItems.length) {
      const xs = labelItems.map((it) => it.x);
      const baseMax = paceHorizon != null ? paceHorizon : Math.max(...xs);
      xMaxPace = Number((baseMax * (isMobile ? 1.45 : 1.15)).toFixed(2));
      paceAnnotations.push(
        ...buildDirectLineLabels(labelItems, [minDisp, maxDisp], {
          cinemaMode,
          isMobile,
          peakMode: false,
        })
      );
    }

    Plotly.react(
      containerId,
      traces,
      makeLayout(Object.assign({
        xaxis: Object.assign(
          { title: paceXAxis === 'hours' ? 'Elapsed Hours' : 'Miles Covered' },
          xMaxPace ? { range: [0, xMaxPace] } : {}
        ),
        yaxis: yCfg,
        shapes: [{
          type: 'line', xref: 'paper', x0: 0, x1: 1, y0: targetPaceSec, y1: targetPaceSec,
          line: { color: TARGET_LINE_COLOR, dash: 'longdashdot', width: 2.0 },
        }],
        annotations: paceAnnotations,
      }, wideWidth ? { width: wideWidth, autosize: false } : { autosize: true }), { cinemaMode, isMobile, uiRevision }),
      getPlotConfig(isMobile)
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
    const prevWrap = containerEl.querySelector('.table-wrapper');
    const prevTop = prevWrap ? prevWrap.scrollTop : 0;
    const prevLeft = prevWrap ? prevWrap.scrollLeft : 0;
    containerEl.innerHTML = html;
    const newWrap = containerEl.querySelector('.table-wrapper');
    if (newWrap) {
      newWrap.scrollTop = prevTop;
      newWrap.scrollLeft = prevLeft;
    }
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
