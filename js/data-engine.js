// Core pacing, projection, cushion, rolling-pace, stop-detection, and milestone math.
// Exposed as window.DSDataEngine for vanilla ES/script usage with zero build steps.

(function (global) {
  'use strict';

  const MILE_M = 1609.344;
  const DAY_S = 86400;
  const TARGET_100MI_M = 100 * MILE_M;

  function fmtHMS(totalSec) {
    if (totalSec == null || !isFinite(totalSec) || totalSec < 0) return '—';
    const s = Math.round(totalSec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function fmtHoursToHMS(hours) {
    if (hours == null || !isFinite(hours) || hours < 0) return '—';
    return fmtHMS(hours * 3600);
  }

  function fmtPace(secPerMi) {
    if (secPerMi == null || !isFinite(secPerMi) || secPerMi <= 0) return '—';
    const s = Math.round(secPerMi);
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function parseTargetTimeInput(raw) {
    if (typeof raw === 'number' && isFinite(raw)) return raw;
    const str = String(raw || '').trim();
    if (!str) return null;
    if (str.includes(':')) {
      const parts = str.split(':').map(Number);
      if (parts.some((n) => !isFinite(n) || n < 0)) return null;
      if (parts.length === 2) return parts[0] * 3600 + parts[1] * 60;
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      return null;
    }
    const hrs = Number(str);
    if (!isFinite(hrs) || hrs <= 0) return null;
    return hrs * 3600;
  }

  function normalizePoints(runner, loopM = 400) {
    const out = [];
    if (Array.isArray(runner.laps) && runner.laps.length > 0) {
      let lastT = -1;
      let lastLap = -1;
      for (const pair of runner.laps) {
        const lap = Number(pair[0]);
        const t = Number(pair[1]);
        if (!isFinite(lap) || !isFinite(t) || lap <= 0 || t <= 0) continue;
        if (t > lastT && lap > lastLap) {
          const d_m = lap * loopM;
          out.push({ t, d_m, d_mi: d_m / MILE_M, lap });
          lastT = t;
          lastLap = lap;
        }
      }
      // If official partial-lap final distance exists and race reached ~24h (when not scrubbed)
      if (
        runner.final_m &&
        out.length > 0 &&
        runner.final_m > out[out.length - 1].d_m &&
        out[out.length - 1].t >= 23 * 3600 &&
        out[out.length - 1].t < DAY_S
      ) {
        out.push({
          t: DAY_S,
          d_m: runner.final_m,
          d_mi: runner.final_m / MILE_M,
          lap: null,
        });
      }
      return out;
    }

    if (Array.isArray(runner.pts) && runner.pts.length > 0) {
      let lastT = -1;
      let lastD = -1;
      for (const pair of runner.pts) {
        const t = Number(pair[0]);
        const d_m = Number(pair[1]);
        if (!isFinite(t) || !isFinite(d_m) || t <= 0 || d_m <= 0) continue;
        if (t > lastT && d_m >= lastD) {
          out.push({ t, d_m, d_mi: d_m / MILE_M, lap: null });
          lastT = t;
          lastD = d_m;
        }
      }
      return out;
    }
    return out;
  }

  function truncateByHours(points, cutoffHours) {
    if (cutoffHours == null || !isFinite(cutoffHours) || cutoffHours >= 24.0) {
      return points;
    }
    const maxS = cutoffHours * 3600;
    return points.filter((p) => p.t <= maxS);
  }

  function sliceTo100Miles(points) {
    if (!points || !points.length) return [];
    const out = [];
    let prev = { t: 0, d_m: 0, d_mi: 0 };
    for (const p of points) {
      if (p.d_m >= TARGET_100MI_M) {
        if (p.d_m > prev.d_m) {
          const frac = (TARGET_100MI_M - prev.d_m) / (p.d_m - prev.d_m);
          const t100 = prev.t + frac * (p.t - prev.t);
          out.push({ t: t100, d_m: TARGET_100MI_M, d_mi: 100.0, lap: p.lap });
        } else {
          out.push({ t: p.t, d_m: TARGET_100MI_M, d_mi: 100.0, lap: p.lap });
        }
        return out;
      }
      out.push(p);
      prev = p;
    }
    // Edge case: stopped right before 100.0 mi (e.g., 402 laps = 160,800m)
    const last = points[points.length - 1];
    if (last && last.d_m >= 160750 && last.d_m < TARGET_100MI_M) {
      const t100 = last.t * (TARGET_100MI_M / last.d_m);
      out.push({ t: t100, d_m: TARGET_100MI_M, d_mi: 100.0, lap: null });
    }
    return out;
  }

  function interpolateTimeAtDist(points, distM) {
    if (!points || !points.length) return null;
    let prev = { t: 0, d_m: 0 };
    for (const p of points) {
      if (p.d_m >= distM) {
        if (p.d_m === prev.d_m) return p.t;
        const frac = (distM - prev.d_m) / (p.d_m - prev.d_m);
        return prev.t + frac * (p.t - prev.t);
      }
      prev = p;
    }
    return null;
  }

  function interpolateDistAtTime(points, targetS) {
    if (!points || !points.length) return null;
    if (targetS > points[points.length - 1].t + 120) return null;
    let prev = { t: 0, d_m: 0 };
    for (const p of points) {
      if (p.t >= targetS) {
        if (p.t === prev.t) return p.d_m;
        const frac = (targetS - prev.t) / (p.t - prev.t);
        return prev.d_m + frac * (p.d_m - prev.d_m);
      }
      prev = p;
    }
    // Within 120s of target time (e.g. final crossing at 23:58:36)
    return points[points.length - 1].d_m;
  }

  function computeForesightSeries(points, opts) {
    const mode = opts.mode || '24h';
    const yMode = opts.yMode || 'target';
    const useOwnAnchor = opts.useOwnAnchor != null ? !!opts.useOwnAnchor : !!opts.isHistorical;

    if (!points || !points.length) {
      return { x: [], y: [], gap: [], actual: [], hover: [] };
    }

    if (mode === '24h') {
      const anchorMi = useOwnAnchor ? Number(opts.final24hMi) : Number(opts.anchorMi);
      if (!anchorMi || !isFinite(anchorMi)) {
        return { x: [], y: [], gap: [], actual: [], hover: [] };
      }
      const evenPaceSec = DAY_S / anchorMi;
      const x = [];
      const y = [];
      const gap = [];
      const actual = [];
      const hover = [];
      if (points[0].t > 0) {
        x.push(0);
        y.push(0);
        gap.push(0);
        actual.push(0);
        hover.push(
          `0.00h (0:00:00)<br>` +
          `Start · Even target pace: <b>${fmtPace(evenPaceSec)}/mi</b> (${anchorMi.toFixed(2)} mi / 24h)`
        );
      }
      for (const p of points) {
        if (p.t <= 0 || p.d_mi < 0) continue;
        const th = p.t / 3600;
        const schedMi = anchorMi * (p.t / DAY_S);
        const gapMi = p.d_mi - schedMi;
        const valY = yMode === 'absolute' ? p.d_mi : gapMi;
        const avgPace = p.d_mi > 0 ? p.t / p.d_mi : evenPaceSec;
        x.push(Number(th.toFixed(4)));
        y.push(Number(valY.toFixed(3)));
        gap.push(Number(gapMi.toFixed(3)));
        actual.push(Number(p.d_mi.toFixed(3)));
        hover.push(
          `${th.toFixed(2)}h (${fmtHMS(p.t)})<br>` +
          `Distance: <b>${p.d_mi.toFixed(2)} mi</b> (${(p.d_m / 1000).toFixed(2)} km)<br>` +
          `Target pace @ ${th.toFixed(2)}h: ${schedMi.toFixed(2)} mi (${fmtPace(evenPaceSec)}/mi)<br>` +
          `Ahead / Behind: <b>${gapMi >= 0 ? '+' : ''}${gapMi.toFixed(2)} mi</b> vs ${anchorMi.toFixed(2)}${useOwnAnchor ? ' own avg' : ' target'}<br>` +
          `Avg pace so far: ${fmtPace(avgPace)}/mi`
        );
      }
      return { x, y, gap, actual, hover };
    }

    // 100-mile mode
    const pts100 = sliceTo100Miles(points);
    if (!pts100.length) return { x: [], y: [], gap: [], actual: [], hover: [] };
    const anchorH = useOwnAnchor
      ? Number(opts.t100miS) / 3600
      : Number(opts.anchorH);
    if (!anchorH || !isFinite(anchorH)) {
      return { x: [], y: [], gap: [], actual: [], hover: [] };
    }
    const evenPaceSec = (anchorH * 3600) / 100.0;
    const x = [];
    const y = [];
    const gap = [];
    const actual = [];
    const hover = [];
    if (pts100[0].d_mi > 0) {
      x.push(0);
      y.push(0);
      gap.push(0);
      actual.push(0);
      hover.push(
        `Mile <b>0.00</b> · 0:00:00<br>` +
        `Start · Even target pace: <b>${fmtPace(evenPaceSec)}/mi</b> (${fmtHoursToHMS(anchorH)} / 100mi)`
      );
    }
    for (const p of pts100) {
      if (p.d_mi <= 0 || p.t <= 0) continue;
      const th = p.t / 3600;
      const schedH = anchorH * (p.d_mi / 100.0);
      const gapMin = (schedH - th) * 60.0;
      const valY = yMode === 'absolute' ? th : gapMin;
      const avgPace = p.t / p.d_mi;
      x.push(Number(p.d_mi.toFixed(3)));
      y.push(Number(valY.toFixed(3)));
      gap.push(Number(gapMin.toFixed(3)));
      actual.push(Number(th.toFixed(4)));
      hover.push(
        `Mile <b>${p.d_mi.toFixed(2)}</b> · ${fmtHMS(p.t)}<br>` +
        `Target schedule @ ${p.d_mi.toFixed(1)} mi: ${fmtHoursToHMS(schedH)} (${fmtPace(evenPaceSec)}/mi)<br>` +
        `Ahead / Behind: <b>${gapMin >= 0 ? '+' : ''}${gapMin.toFixed(1)} min</b> vs ${fmtHoursToHMS(anchorH)}${useOwnAnchor ? ' own avg' : ' target'}<br>` +
        `Avg pace so far: ${fmtPace(avgPace)}/mi`
      );
    }
    return { x, y, gap, actual, hover };
  }

  function computeCushionAndRequiredSeries(points, opts) {
    const mode = opts.mode || '24h';
    const useOwnAnchor = opts.useOwnAnchor != null ? !!opts.useOwnAnchor : !!opts.isHistorical;
    if (!points || !points.length) {
      return { x: [], cushion: [], requiredPace: [], hoverCushion: [], hoverReq: [] };
    }

    if (mode === '24h') {
      const anchorMi = useOwnAnchor ? Number(opts.final24hMi) : Number(opts.anchorMi);
      if (!anchorMi || !isFinite(anchorMi)) {
        return { x: [], cushion: [], requiredPace: [], hoverCushion: [], hoverReq: [] };
      }
      const evenTargetPace = DAY_S / anchorMi;
      const maxReqDisplay = Math.min(1320, Math.max(960, evenTargetPace * 1.75));
      const x = [];
      const cushion = [];
      const requiredPace = [];
      const hoverCushion = [];
      const hoverReq = [];
      if (points[0].t > 0) {
        x.push(0);
        cushion.push(0);
        requiredPace.push(evenTargetPace >= 220 && evenTargetPace <= maxReqDisplay ? Number(evenTargetPace.toFixed(1)) : null);
        hoverCushion.push(
          `0.00h · 0.00 mi<br>` +
          `Start · Even-split target: 0.00 mi<br>` +
          `Banked cushion: <b>+0.00 mi</b>`
        );
        hoverReq.push(
          `0.00h · Need <b>${fmtPace(evenTargetPace)}/mi</b> over ${anchorMi.toFixed(1)} mi (24.0h left)`
        );
      }
      for (const p of points) {
        if (p.t <= 0) continue;
        const th = p.t / 3600;
        const schedMi = anchorMi * (th / 24.0);
        const bankMi = p.d_mi - schedMi;
        const remH = 24.0 - th;
        const remMi = anchorMi - p.d_mi;
        let reqSec = null;
        let reqPlot = null;
        if (th >= 0.25 && remH > 0.08 && remMi > 0.1) {
          reqSec = (remH * 3600) / remMi;
          if (reqSec >= 220 && reqSec <= maxReqDisplay) {
            reqPlot = Number(reqSec.toFixed(1));
          }
        }
        x.push(Number(th.toFixed(4)));
        cushion.push(Number(bankMi.toFixed(3)));
        requiredPace.push(reqPlot);
        hoverCushion.push(
          `${th.toFixed(2)}h · ${p.d_mi.toFixed(2)} mi<br>` +
          `Even-split target @ ${th.toFixed(1)}h: ${schedMi.toFixed(2)} mi<br>` +
          `Banked cushion: <b>${bankMi >= 0 ? '+' : ''}${bankMi.toFixed(2)} mi</b>`
        );
        let reqNote;
        if (reqPlot != null) {
          reqNote = `${th.toFixed(2)}h · Need <b>${fmtPace(reqSec)}/mi</b> over final ${remMi.toFixed(1)} mi (${remH.toFixed(1)}h left)`;
        } else if (reqSec != null && reqSec > maxReqDisplay) {
          reqNote = `${th.toFixed(2)}h · Target locked (walkable): need ${fmtPace(reqSec)}/mi over final ${remMi.toFixed(1)} mi (${remH.toFixed(1)}h left)`;
        } else {
          reqNote = `${th.toFixed(2)}h · Target ${anchorMi.toFixed(2)} mi already secured or race complete`;
        }
        hoverReq.push(reqNote);
      }
      return { x, cushion, requiredPace, hoverCushion, hoverReq };
    }

    // 100-mile mode
    const pts100 = sliceTo100Miles(points);
    const anchorH = useOwnAnchor ? Number(opts.t100miS) / 3600 : Number(opts.anchorH);
    if (!anchorH || !isFinite(anchorH)) {
      return { x: [], cushion: [], requiredPace: [], hoverCushion: [], hoverReq: [] };
    }
    const evenTargetPace = (anchorH * 3600) / 100.0;
    const maxReqDisplay = Math.min(1320, Math.max(960, evenTargetPace * 1.75));
    const x = [];
    const cushion = [];
    const requiredPace = [];
    const hoverCushion = [];
    const hoverReq = [];
    if (pts100.length && pts100[0].d_mi > 0) {
      x.push(0);
      cushion.push(0);
      requiredPace.push(evenTargetPace >= 220 && evenTargetPace <= maxReqDisplay ? Number(evenTargetPace.toFixed(1)) : null);
      hoverCushion.push(
        `Mile 0.00 · 0:00:00<br>` +
        `Start · Even-split schedule: 0:00:00<br>` +
        `Time banked: <b>+0.0 min</b>`
      );
      hoverReq.push(
        `Mile 0.0 · Need <b>${fmtPace(evenTargetPace)}/mi</b> over 100.0 mi (${fmtHoursToHMS(anchorH)} left)`
      );
    }
    for (const p of pts100) {
      if (p.d_mi <= 0 || p.t <= 0) continue;
      const th = p.t / 3600;
      const schedH = anchorH * (p.d_mi / 100.0);
      const bankMin = (schedH - th) * 60.0;
      const remMi = 100.0 - p.d_mi;
      const remH = anchorH - th;
      let reqSec = null;
      let reqPlot = null;
      if (p.d_mi >= 1.0 && remMi > 0.2 && remH > 0.02) {
        reqSec = (remH * 3600) / remMi;
        if (reqSec >= 220 && reqSec <= maxReqDisplay) {
          reqPlot = Number(reqSec.toFixed(1));
        }
      }
      x.push(Number(p.d_mi.toFixed(3)));
      cushion.push(Number(bankMin.toFixed(2)));
      requiredPace.push(reqPlot);
      hoverCushion.push(
        `Mile ${p.d_mi.toFixed(2)} · ${fmtHMS(p.t)}<br>` +
        `Even-split schedule: ${fmtHoursToHMS(schedH)}<br>` +
        `Time banked: <b>${bankMin >= 0 ? '+' : ''}${bankMin.toFixed(1)} min</b>`
      );
      let reqNote;
      if (reqPlot != null) {
        reqNote = `Mile ${p.d_mi.toFixed(1)} · Need <b>${fmtPace(reqSec)}/mi</b> over final ${remMi.toFixed(1)} mi (${fmtHoursToHMS(remH)} left)`;
      } else if (reqSec != null && reqSec > maxReqDisplay) {
        reqNote = `Mile ${p.d_mi.toFixed(1)} · Target locked (walkable): need ${fmtPace(reqSec)}/mi over final ${remMi.toFixed(1)} mi`;
      } else {
        reqNote = `Mile ${p.d_mi.toFixed(1)} · ${remH <= 0 ? 'Behind target clock' : 'Finish line'}`;
      }
      hoverReq.push(reqNote);
    }
    return { x, cushion, requiredPace, hoverCushion, hoverReq };
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function computeRollingPaceAndStops(points, windowMiles = 3, xAxis = 'miles') {
    if (!points || points.length < 2) {
      return {
        x: [], paceSec: [], movingPaceSec: [], hover: [],
        stopPts: { x: [], y: [], hover: [] },
        stopCount: 0, stopTimeSec: 0, isHighRes: false,
      };
    }

    // Build segments
    const segs = [];
    let prev = { t: 0, d_m: 0, d_mi: 0 };
    for (const p of points) {
      const dt = p.t - prev.t;
      const ddM = p.d_m - prev.d_m;
      const ddMi = ddM / MILE_M;
      if (dt > 0 && ddMi > 0.01) {
        const pace = dt / ddMi;
        // Filter blatant sensor glitch > 45:00/mi only if it's a sub-minute tiny jump, keep stops
        segs.push({
          tMid: (prev.t + p.t) / 2,
          tEnd: p.t,
          dMiMid: (prev.d_mi + p.d_mi) / 2,
          dMiEnd: p.d_mi,
          dt,
          ddMi,
          pace,
          isStop: false,
          stopSec: 0,
        });
      }
      prev = p;
    }
    if (!segs.length) {
      return {
        x: [], paceSec: [], movingPaceSec: [], hover: [],
        stopPts: { x: [], y: [], hover: [] },
        stopCount: 0, stopTimeSec: 0, isHighRes: false,
      };
    }

    const medSegMi = median(segs.map((s) => s.ddMi));
    const isHighRes = medSegMi <= 0.6;
    let stopCount = 0;
    let stopTimeSec = 0;

    if (isHighRes) {
      for (let i = 0; i < segs.length; i++) {
        const lo = Math.max(0, i - 10);
        const hi = Math.min(segs.length, i + 11);
        const winPaces = segs.slice(lo, hi).map((s) => s.pace);
        const localMedPace = median(winPaces);
        const expectedDt = localMedPace * segs[i].ddMi;
        const extraDt = segs[i].dt - expectedDt;
        if (extraDt >= Math.max(20, expectedDt * 0.35) && segs[i].ddMi <= 1.2) {
          segs[i].isStop = true;
          segs[i].stopSec = extraDt;
          stopCount++;
          stopTimeSec += extraDt;
        }
      }
    }

    // Build rolling or mile-binned series
    const x = [];
    const paceSec = [];
    const movingPaceSec = [];
    const hover = [];

    if (windowMiles <= 0) {
      // Raw segments
      for (const s of segs) {
        const xv = xAxis === 'hours' ? s.tEnd / 3600 : s.dMiEnd;
        const mv = s.ddMi > 0 ? (s.dt - s.stopSec) / s.ddMi : s.pace;
        x.push(Number(xv.toFixed(3)));
        paceSec.push(Number(s.pace.toFixed(1)));
        movingPaceSec.push(Number(mv.toFixed(1)));
        hover.push(
          `${xAxis === 'hours' ? (s.tEnd / 3600).toFixed(2) + 'h' : 'Mile ' + s.dMiEnd.toFixed(2)}<br>` +
          `Elapsed pace: <b>${fmtPace(s.pace)}/mi</b>` +
          (s.isStop ? `<br>Stop detected: <b>+${Math.round(s.stopSec)}s</b> (moving ${fmtPace(mv)}/mi)` : '')
        );
      }
    } else {
      // Resample into 1-mile buckets first if high-res, then rolling window of windowMiles
      const maxMi = Math.floor(segs[segs.length - 1].dMiEnd);
      if (maxMi >= 1 && isHighRes) {
        const mileBins = [];
        for (let m = 1; m <= maxMi; m++) {
          const tStart = interpolateTimeAtDist(points, (m - 1) * MILE_M) || 0;
          const tEnd = interpolateTimeAtDist(points, m * MILE_M);
          if (tEnd == null) break;
          const dt = tEnd - tStart;
          let st = 0;
          for (const s of segs) {
            if (s.isStop && s.dMiEnd > m - 1 && s.dMiEnd <= m) {
              st += s.stopSec;
            }
          }
          mileBins.push({
            mile: m,
            tEnd,
            dt,
            stopSec: Math.min(st, Math.max(0, dt - 180)),
          });
        }
        const w = Math.max(1, windowMiles);
        for (let i = 0; i < mileBins.length; i++) {
          const lo = Math.max(0, i - w + 1);
          const slice = mileBins.slice(lo, i + 1);
          const sumDt = slice.reduce((a, b) => a + b.dt, 0);
          const sumStop = slice.reduce((a, b) => a + b.stopSec, 0);
          const avgEl = sumDt / slice.length;
          const avgMv = (sumDt - sumStop) / slice.length;
          const xv = xAxis === 'hours' ? mileBins[i].tEnd / 3600 : mileBins[i].mile;
          x.push(Number(xv.toFixed(3)));
          paceSec.push(Number(avgEl.toFixed(1)));
          movingPaceSec.push(Number(avgMv.toFixed(1)));
          hover.push(
            `Mile ${mileBins[i].mile} (${fmtHMS(mileBins[i].tEnd)})<br>` +
            `${w}-mi elapsed avg: <b>${fmtPace(avgEl)}/mi</b><br>` +
            `Moving avg: <b>${fmtPace(avgMv)}/mi</b>` +
            (mileBins[i].stopSec >= 15 ? `<br>Stop in mile: <b>${Math.round(mileBins[i].stopSec)}s</b>` : '')
          );
        }
      } else {
        // Checkpoint-level data (e.g., hourly splits): plot segment paces directly
        for (const s of segs) {
          const xv = xAxis === 'hours' ? s.tEnd / 3600 : s.dMiEnd;
          x.push(Number(xv.toFixed(3)));
          paceSec.push(Number(s.pace.toFixed(1)));
          movingPaceSec.push(Number(s.pace.toFixed(1)));
          hover.push(
            `${xAxis === 'hours' ? (s.tEnd / 3600).toFixed(2) + 'h' : 'Mile ' + s.dMiEnd.toFixed(1)}<br>` +
            `Segment pace: <b>${fmtPace(s.pace)}/mi</b> (${s.ddMi.toFixed(1)} mi block)`
          );
        }
      }
    }

    const stopPts = { x: [], y: [], hover: [] };
    for (const s of segs) {
      if (!s.isStop) continue;
      stopPts.x.push(Number((xAxis === 'hours' ? s.tEnd / 3600 : s.dMiEnd).toFixed(3)));
      stopPts.y.push(Number(s.pace.toFixed(1)));
      stopPts.hover.push(
        `Pit Stop @ Mile ${s.dMiEnd.toFixed(2)} (${fmtHMS(s.tEnd)})<br>` +
        `Lap duration: <b>${fmtHMS(s.dt)}</b> (~<b>${Math.round(s.stopSec)}s</b> stationary)`
      );
    }

    return {
      x,
      paceSec,
      movingPaceSec,
      hover,
      stopPts,
      stopCount,
      stopTimeSec: Math.round(stopTimeSec),
      isHighRes,
    };
  }

  function computeSplitHalves(points, mode, officialFinalM = null) {
    if (!points || points.length < 2) return null;
    if (mode === '100mi') {
      const t100 = interpolateTimeAtDist(points, TARGET_100MI_M);
      const t50 = interpolateTimeAtDist(points, 50 * MILE_M);
      if (!t100 || !t50 || t50 <= 0 || t100 <= t50) return null;
      const t2 = t100 - t50;
      return ((t2 - t50) / t100) * 100.0;
    }
    // 24h halves: (first12h_d - second12h_d) / total_d * 100 (negative = farther in 2nd half)
    const last = points[points.length - 1];
    if (last.t < 22.5 * 3600) return null;
    const d12 = interpolateDistAtTime(points, 12 * 3600);
    const d24 = officialFinalM || interpolateDistAtTime(points, DAY_S) || last.d_m;
    if (!d12 || !d24 || d12 <= 0 || d24 <= d12) return null;
    const dSecond = d24 - d12;
    return ((d12 - dSecond) / d24) * 100.0;
  }

  function computeMilestones(points, runner, isTruncated = false) {
    if (!points || !points.length) return {};
    const last = points[points.length - 1];
    const t50k = interpolateTimeAtDist(points, 50000);
    const t50mi = interpolateTimeAtDist(points, 50 * MILE_M);
    const t100k = interpolateTimeAtDist(points, 100000);
    const t100mi = interpolateTimeAtDist(points, TARGET_100MI_M);
    const t200k = interpolateTimeAtDist(points, 200000);
    const d6h = interpolateDistAtTime(points, 6 * 3600);
    const d12h = interpolateDistAtTime(points, 12 * 3600);
    const d18h = interpolateDistAtTime(points, 18 * 3600);
    const d24h = isTruncated
      ? (last.t >= DAY_S - 60 ? last.d_m : null)
      : (runner.final_24h_m || runner.final_m || interpolateDistAtTime(points, DAY_S));
    const split24 = isTruncated
      ? computeSplitHalves(points, '24h', d24h)
      : (runner.split_24h_pct != null ? runner.split_24h_pct : computeSplitHalves(points, '24h', d24h));
    const split100 = isTruncated
      ? computeSplitHalves(points, '100mi')
      : (runner.split_100mi_pct != null ? runner.split_100mi_pct : computeSplitHalves(points, '100mi'));
    const stops = computeRollingPaceAndStops(points, 3, 'miles');

    return {
      t50k, t50mi, t100k, t100mi, t200k,
      d6h_mi: d6h ? d6h / MILE_M : null,
      d12h_mi: d12h ? d12h / MILE_M : null,
      d18h_mi: d18h ? d18h / MILE_M : null,
      d24h_mi: d24h ? d24h / MILE_M : null,
      split24,
      split100,
      stopCount: stops.stopCount,
      stopTimeSec: stops.stopTimeSec,
    };
  }

  function computeRunnerSummary(points, opts) {
    if (!points || !points.length) {
      return { hasData: false };
    }
    const mode = opts.mode || '24h';
    const last = points[points.length - 1];
    const avgPace = last.d_mi > 0 ? last.t / last.d_mi : null;

    // Recent 5-mile (or last 12-lap) pace
    let recentPace = null;
    const targetBackMi = Math.min(5.0, last.d_mi * 0.5);
    if (last.d_mi > 0.5) {
      const refD = Math.max(0, last.d_mi - targetBackMi);
      let refPt = { t: 0, d_mi: 0 };
      for (const p of points) {
        if (p.d_mi >= refD) {
          refPt = p;
          break;
        }
      }
      const dd = last.d_mi - refPt.d_mi;
      const dt = last.t - refPt.t;
      if (dd > 0.1 && dt > 0) recentPace = dt / dd;
    }

    const lastSeg = points.length >= 2
      ? (last.t - points[points.length - 2].t) / Math.max(0.01, last.d_mi - points[points.length - 2].d_mi)
      : avgPace;

    const referenceClockS = opts.referenceClockS != null ? Number(opts.referenceClockS) : null;

    if (mode === '24h') {
      const anchorMi = Number(opts.anchorMi) || 160;
      const projMi = last.d_mi * (DAY_S / last.t);
      const deltaMi = projMi - anchorMi;
      const th = last.t / 3600;
      const schedMi = anchorMi * (th / 24.0);
      const bankMi = last.d_mi - schedMi;
      const remH = Math.max(0, 24.0 - th);
      const remMi = anchorMi - last.d_mi;
      const reqPace = remH > 0.05 && remMi > 0.05 ? (remH * 3600) / remMi : null;
      const stoppedEarly = referenceClockS != null && (referenceClockS - last.t) > 1800;
      return {
        hasData: true,
        elapsedS: last.t,
        distMi: last.d_mi,
        laps: last.lap || points.length,
        avgPace,
        recentPace,
        lastSegPace: lastSeg,
        projMi,
        deltaMi,
        schedMi,
        bankMi,
        reqPace,
        stoppedEarly,
        stoppedAtH: stoppedEarly ? last.t / 3600 : null,
      };
    }

    // 100mi mode
    const pts100 = sliceTo100Miles(points);
    const cur = pts100[pts100.length - 1];
    // Recent pace measured over the final 5 mi leading INTO the current 100mi-capped point
    if (cur.d_mi > 0.5) {
      const backMi = Math.min(5.0, cur.d_mi * 0.5);
      const refD = Math.max(0, cur.d_mi - backMi);
      let refPt = { t: 0, d_mi: 0 };
      for (const p of pts100) {
        if (p.d_mi >= refD) { refPt = p; break; }
      }
      const dd = cur.d_mi - refPt.d_mi;
      const dt = cur.t - refPt.t;
      recentPace = dd > 0.1 && dt > 0 ? dt / dd : recentPace;
    }
    const anchorH = Number(opts.anchorH) || 12.0;
    const th = cur.t / 3600;
    const projH = th * (100.0 / cur.d_mi);
    const deltaMin = (anchorH - projH) * 60.0;
    const schedH = anchorH * (cur.d_mi / 100.0);
    const bankMin = (schedH - th) * 60.0;
    const remMi = Math.max(0, 100.0 - cur.d_mi);
    const remH = anchorH - th;
    const reqPace = remMi > 0.1 && remH > 0.01 ? (remH * 3600) / remMi : null;
    const finished100 = cur.d_mi >= 99.99;
    const stoppedEarly = !finished100 && referenceClockS != null && (referenceClockS - cur.t) > 1800;

    return {
      hasData: true,
      elapsedS: cur.t,
      distMi: cur.d_mi,
      laps: cur.lap || pts100.length,
      avgPace: cur.t / cur.d_mi,
      recentPace,
      lastSegPace: lastSeg,
      projH,
      deltaMin,
      schedH,
      bankMin,
      reqPace,
      finished100,
      stoppedEarly,
      stoppedAtH: stoppedEarly ? cur.t / 3600 : null,
    };
  }

  global.DSDataEngine = {
    MILE_M,
    DAY_S,
    TARGET_100MI_M,
    fmtHMS,
    fmtHoursToHMS,
    fmtPace,
    parseTargetTimeInput,
    normalizePoints,
    truncateByHours,
    sliceTo100Miles,
    interpolateTimeAtDist,
    interpolateDistAtTime,
    computeForesightSeries,
    computeCushionAndRequiredSeries,
    computeRollingPaceAndStops,
    computeSplitHalves,
    computeMilestones,
    computeRunnerSummary,
  };
})(window);
