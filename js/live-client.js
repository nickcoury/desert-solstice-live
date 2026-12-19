// Live Aravaipa sync client:
// 1. Polls full Hour-0-to-present snapshots from the orphan `live-data` GitHub branch
//    (updated by GitHub Actions every 5m or local `--watch --push`).
// 2. Connects directly to wss://live.aravaiparunning.com/cable (ActionCable v1 JSON)
//    for sub-second live lap-mat crossing updates without CORS issues.

(function (global) {
  'use strict';

  const GITHUB_OWNER = 'nickcoury';
  const GITHUB_REPO = 'desert-solstice-live';
  const LIVE_BRANCH = 'live-data';
  const CABLE_URL = 'wss://live.aravaiparunning.com/cable';

  class AravaipaLiveClient {
    constructor(opts = {}) {
      this.onUpdate = opts.onUpdate || (() => {});
      this.onStatus = opts.onStatus || (() => {});
      this.snapshot = null;
      this.ws = null;
      this.wsStatus = 'idle'; // idle | connecting | connected | disconnected
      this.snapshotStatus = 'bundled';
      this.lastSyncAt = null;
      this.lastWsCrossingAt = null;
      this.wsMessageCount = 0;
      this.subscribedPids = new Set();
      this.pollTimer = null;
      this.reconnectTimer = null;
      this.reconnectDelayMs = 3000;
      this.active = false;
      this._didInitialSnapshotEmit = false;
      this._pollCount = 0;
      this._lastGapRefreshMs = 0;
      this._gapRefreshTimer = null;
      this.corsProxy = this._loadCorsProxy();
    }

    _loadCorsProxy() {
      try {
        return localStorage.getItem('ds_live_cors_proxy') || '';
      } catch {
        return '';
      }
    }

    setCorsProxy(url) {
      this.corsProxy = (url || '').trim();
      try {
        if (this.corsProxy) {
          localStorage.setItem('ds_live_cors_proxy', this.corsProxy);
        } else {
          localStorage.removeItem('ds_live_cors_proxy');
        }
      } catch {}
    }

    start(initialSnapshot) {
      this.stop();
      if (!initialSnapshot) return;
      this.snapshot = structuredClone(initialSnapshot);
      this.active = true;
      this._didInitialSnapshotEmit = false;
      this._pollCount = 0;
      this._emitStatus();

      // Hit zero-cache GitHub Contents API on initial load (with raw CDN fallback),
      // then poll every 60s (using zero-cache API every 3rd poll to stay well under rate limits).
      this.refreshSnapshot(true);
      this.pollTimer = setInterval(() => {
        if (this.active && document.visibilityState !== 'hidden') {
          const preferApi = (this._pollCount++ % 3) === 2;
          this.refreshSnapshot(preferApi);
        }
      }, 60000);

      // Connect ActionCable WebSocket
      this._connectWs();
    }

    stop() {
      this.active = false;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      if (this._gapRefreshTimer) {
        clearTimeout(this._gapRefreshTimer);
        this._gapRefreshTimer = null;
      }
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        try {
          this.ws.onclose = null;
          this.ws.close();
        } catch {}
        this.ws = null;
      }
      this.subscribedPids.clear();
      this.wsStatus = 'idle';
      this._emitStatus();
    }

    async refreshSnapshot(preferZeroCacheApi = true) {
      if (!this.snapshot) return;
      const slug = this.snapshot.slug || 'desert_solstice-2026';
      const eventId = this.snapshot.event_id;

      // 1. Optional custom CORS proxy -> direct Aravaipa API if configured
      if (this.corsProxy && eventId) {
        try {
          const snap = await this._fetchViaCorsProxy(eventId, slug);
          if (snap) {
            const changed = this._mergeSnapshot(snap);
            this.snapshotStatus = 'proxy';
            this.lastSyncAt = new Date().toISOString();
            this._emitStatus();
            if (changed || !this._didInitialSnapshotEmit || preferZeroCacheApi) {
              this._didInitialSnapshotEmit = true;
              this.onUpdate(this.snapshot, { source: 'proxy' });
            }
            return;
          }
        } catch (err) {
          console.warn('CORS proxy fetch failed, falling back to live-data branch:', err);
        }
      }

      // 2. GitHub live-data branch (API contents for 0s CDN cache on manual refresh, or raw CDN)
      const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${LIVE_BRANCH}/live/${slug}.json?t=${Math.floor(Date.now() / 30000)}`;
      const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/live/${slug}.json?ref=${LIVE_BRANCH}`;

      const urls = preferZeroCacheApi
        ? [
            { url: apiUrl, headers: { Accept: 'application/vnd.github.raw' }, tag: 'github-api' },
            { url: rawUrl, headers: {}, tag: 'github-raw' },
          ]
        : [
            { url: rawUrl, headers: {}, tag: 'github-raw' },
            { url: apiUrl, headers: { Accept: 'application/vnd.github.raw' }, tag: 'github-api' },
          ];

      for (const attempt of urls) {
        try {
          const resp = await fetch(attempt.url, { headers: attempt.headers, cache: 'no-store' });
          if (!resp.ok) continue;
          const data = await resp.json();
          if (data && Array.isArray(data.runners)) {
            const changed = this._mergeSnapshot(data);
            this.snapshotStatus = attempt.tag;
            this.lastSyncAt = data.fetched_at || new Date().toISOString();
            this._emitStatus();
            if (changed || !this._didInitialSnapshotEmit || preferZeroCacheApi) {
              this._didInitialSnapshotEmit = true;
              this.onUpdate(this.snapshot, { source: attempt.tag });
            }
            return;
          }
        } catch (err) {
          console.debug('Snapshot poll error:', attempt.tag, err);
        }
      }
      this._emitStatus();
    }

    async _fetchViaCorsProxy(eventId, slug) {
      const base = this.corsProxy;
      const wrap = (targetUrl) =>
        base.includes('{url}')
          ? base.replace('{url}', encodeURIComponent(targetUrl))
          : `${base}${encodeURIComponent(targetUrl)}`;

      const evUrl = `https://live.aravaiparunning.com/api/v1/race_events/${eventId}?live`;
      const evResp = await fetch(wrap(evUrl), { headers: { Accept: 'application/json' } });
      if (!evResp.ok) return null;
      const ev = await evResp.json();
      const races = ev.races || [];
      const race = races.find((r) => r.isTimed && (r.name || '').includes('24')) || races.find((r) => r.isTimed) || races[0];
      if (!race) return null;

      const gunStr = race.startTime;
      const gunMs = Date.parse(gunStr);
      const lapSplits = (race.splits || []).filter((s) => s.id != null && Number(s.distance || 0) > 100);
      const maxDist = Math.max(...lapSplits.map((s) => Number(s.distance)));
      const lapSplitIds = new Set(lapSplits.filter((s) => Math.abs(Number(s.distance) - maxDist) < 1.0).map((s) => Number(s.id)));

      const participants = (ev.participants || []).filter((p) => p.raceId === race.id);
      const runners = await Promise.all(
        participants.map(async (p) => {
          const pid = Number(p.id);
          const cUrl = `https://live.aravaiparunning.com/api/v1/race_events/${eventId}/participants/${pid}/crossings?live`;
          let crossings = [];
          try {
            const cr = await fetch(wrap(cUrl), { headers: { Accept: 'application/json' } });
            if (cr.ok) {
              const cj = await cr.json();
              crossings = Array.isArray(cj) ? cj : (cj.crossings || []);
            }
          } catch {}
          const byLoop = new Map();
          for (const c of crossings) {
            if (!c.validCrossing || !lapSplitIds.has(Number(c.splitId))) continue;
            if (c.loopId == null || Number(c.loopId) < 0) continue;
            const lid = Number(c.loopId);
            const tSec = (Date.parse(c.timestamp) - gunMs) / 1000;
            if (!isFinite(tSec) || tSec <= 0) continue;
            if (!byLoop.has(lid) || tSec < byLoop.get(lid)) {
              byLoop.set(lid, tSec);
            }
          }
          const laps = Array.from(byLoop.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([lid, tSec]) => [lid + 1, Number(tSec.toFixed(2))]);
          return {
            pid,
            bib: String(p.bib || '').trim(),
            name: `${(p.firstName || '').trim()} ${(p.lastName || '').trim()}`.trim(),
            sex: p.gender || null,
            age: p.age,
            ag: p.ag || null,
            country: p.country || null,
            place: p.overallPlace,
            status: p.status,
            last_seen_at: p.lastSeenAt,
            laps,
          };
        })
      );

      return {
        format: 'aravaipa-ds-live-2',
        event_id: eventId,
        slug,
        race_id: race.id,
        gun: gunStr,
        cutoff: race.cutoff,
        loop_m: maxDist,
        lap_split_ids: Array.from(lapSplitIds),
        fetched_at: new Date().toISOString(),
        runners,
      };
    }

    _mergeSnapshot(incoming) {
      if (!this.snapshot) {
        this.snapshot = structuredClone(incoming);
        return true;
      }
      let changed = false;
      if (incoming.gun) this.snapshot.gun = incoming.gun;
      if (incoming.cutoff) this.snapshot.cutoff = incoming.cutoff;
      if (incoming.loop_m) this.snapshot.loop_m = incoming.loop_m;
      if (incoming.lap_split_ids) this.snapshot.lap_split_ids = incoming.lap_split_ids;
      if (incoming.fetched_at) this.snapshot.fetched_at = incoming.fetched_at;

      const byPid = new Map();
      for (const r of this.snapshot.runners || []) {
        byPid.set(Number(r.pid), r);
      }

      for (const inc of incoming.runners || []) {
        const pid = Number(inc.pid);
        const existing = byPid.get(pid);
        if (!existing) {
          this.snapshot.runners.push(structuredClone(inc));
          changed = true;
          continue;
        }
        // Preserve WS-received newer laps while taking full snapshot history
        const byLap = new Map();
        for (const [lap, t] of existing.laps || []) {
          byLap.set(Number(lap), Number(t));
        }
        for (const [lap, t] of inc.laps || []) {
          const ln = Number(lap);
          const ts = Number(t);
          if (!byLap.has(ln)) {
            byLap.set(ln, ts);
            changed = true;
          } else if (ts < byLap.get(ln) - 0.01) {
            byLap.set(ln, ts);
            changed = true;
          }
        }
        existing.laps = Array.from(byLap.entries()).sort((a, b) => a[0] - b[0]);
        if (inc.place != null && existing.place !== inc.place) {
          existing.place = inc.place;
          changed = true;
        }
        if (inc.status != null && existing.status !== inc.status) {
          existing.status = inc.status;
          changed = true;
        }
        if (inc.last_seen_at) existing.last_seen_at = inc.last_seen_at;
        if (inc.final_m != null && existing.final_m !== inc.final_m) {
          existing.final_m = inc.final_m;
          changed = true;
        }
      }
      if (changed) this._sortRunners();
      return changed;
    }

    _sortRunners() {
      const runners = this.snapshot?.runners || [];
      const hasAnyLaps = runners.some((r) => (r.laps || []).length > 0);
      if (!hasAnyLaps) {
        runners.sort((a, b) => {
          const ba = Number(a.bib) || 9999;
          const bb = Number(b.bib) || 9999;
          return ba - bb || a.name.localeCompare(b.name);
        });
        return;
      }
      runners.sort((a, b) => {
        const la = a.laps && a.laps.length ? a.laps[a.laps.length - 1][0] : 0;
        const lb = b.laps && b.laps.length ? b.laps[b.laps.length - 1][0] : 0;
        if (lb !== la) return lb - la;
        const ta = a.laps && a.laps.length ? a.laps[a.laps.length - 1][1] : 1e12;
        const tb = b.laps && b.laps.length ? b.laps[b.laps.length - 1][1] : 1e12;
        if (ta !== tb) return ta - tb;
        return (Number(a.bib) || 9999) - (Number(b.bib) || 9999);
      });
    }

    _connectWs() {
      if (!this.active || !this.snapshot || !this.snapshot.event_id) return;
      if (this.ws) {
        try { this.ws.close(); } catch {}
      }
      this.wsStatus = 'connecting';
      this.subscribedPids.clear();
      this._emitStatus();

      let ws;
      try {
        ws = new WebSocket(CABLE_URL, ['actioncable-v1-json']);
      } catch (err) {
        console.warn('WebSocket construction failed:', err);
        this.wsStatus = 'disconnected';
        this._emitStatus();
        this._scheduleReconnect();
        return;
      }
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectDelayMs = 3000;
      };

      ws.onmessage = (evt) => {
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }
        if (msg.type === 'ping') return;
        if (msg.type === 'welcome') {
          this.wsStatus = 'connected';
          this._subscribeAll(ws);
          this._emitStatus();
          return;
        }
        if (msg.type === 'confirm_subscription' || msg.type === 'reject_subscription') {
          return;
        }
        if (msg.type === 'disconnect') {
          this.wsStatus = 'disconnected';
          this._emitStatus();
          return;
        }
        if (msg.message) {
          this._handleCableMessage(msg.message);
        }
      };

      ws.onerror = () => {
        this.wsStatus = 'disconnected';
        this._emitStatus();
      };

      ws.onclose = () => {
        this.wsStatus = 'disconnected';
        this._emitStatus();
        if (this.active) {
          this._scheduleReconnect();
        }
      };
    }

    _subscribeAll(ws) {
      if (!this.snapshot || ws.readyState !== WebSocket.OPEN) return;
      const eid = Number(this.snapshot.event_id);
      ws.send(JSON.stringify({
        command: 'subscribe',
        identifier: JSON.stringify({ channel: 'LiveChannel', race_event_id: eid }),
      }));
      for (const r of this.snapshot.runners || []) {
        const pid = Number(r.pid);
        if (!pid || this.subscribedPids.has(pid)) continue;
        this.subscribedPids.add(pid);
        ws.send(JSON.stringify({
          command: 'subscribe',
          identifier: JSON.stringify({ channel: 'ParticipantsChannel', id: pid }),
        }));
      }
    }

    _scheduleReconnect() {
      if (this.reconnectTimer || !this.active) return;
      const wait = this.reconnectDelayMs;
      this.reconnectDelayMs = Math.min(30000, Math.round(this.reconnectDelayMs * 1.6));
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.active) this._connectWs();
      }, wait);
    }

    _extractEntities(obj) {
      if (!obj) return [];
      if (Array.isArray(obj)) return obj;
      if (typeof obj === 'object') {
        if (obj.id != null || obj.participantId != null || obj.splitId != null) return [obj];
        return Object.values(obj);
      }
      return [];
    }

    _handleCableMessage(message) {
      const chunks = [message.create, message.update].filter(Boolean);
      if (!chunks.length) return;

      const gunMs = this.snapshot?.gun ? Date.parse(this.snapshot.gun) : NaN;
      const lapSplitIds = new Set((this.snapshot?.lap_split_ids || []).map(Number));
      const byPid = new Map((this.snapshot?.runners || []).map((r) => [Number(r.pid), r]));
      let dirty = false;

      for (const chunk of chunks) {
        const crossings = this._extractEntities(chunk.crossings);
        for (const c of crossings) {
          if (!c || !c.validCrossing) continue;
          const sid = Number(c.splitId);
          if (lapSplitIds.size > 0 && !lapSplitIds.has(sid)) continue;
          if (c.loopId == null || Number(c.loopId) < 0) continue;
          const pid = Number(c.participantId || c.pid);
          const runner = byPid.get(pid);
          if (!runner) continue;
          const tMs = Date.parse(c.timestamp);
          if (!isFinite(gunMs) || !isFinite(tMs)) continue;
          const elapsedS = Number(((tMs - gunMs) / 1000).toFixed(2));
          if (elapsedS <= 0) continue;
          const lapNum = Number(c.loopId) + 1;

          if (!Array.isArray(runner.laps)) runner.laps = [];
          const prevMaxLap = runner.laps.length ? Number(runner.laps[runner.laps.length - 1][0]) : 0;
          const idx = runner.laps.findIndex((pair) => Number(pair[0]) === lapNum);
          if (idx === -1) {
            runner.laps.push([lapNum, elapsedS]);
            runner.laps.sort((a, b) => a[0] - b[0]);
            dirty = true;
            if (lapNum - prevMaxLap > 1) {
              this._scheduleGapBackfill();
            }
          } else if (elapsedS < runner.laps[idx][1]) {
            runner.laps[idx][1] = elapsedS;
            dirty = true;
          }
          runner.last_seen_at = c.timestamp;
          this.lastWsCrossingAt = new Date().toISOString();
          this.wsMessageCount++;
        }

        const participants = this._extractEntities(chunk.participants);
        for (const p of participants) {
          const pid = Number(p.id);
          const runner = byPid.get(pid);
          if (!runner) continue;
          if (p.overallPlace != null && runner.place !== p.overallPlace) {
            runner.place = p.overallPlace;
            dirty = true;
          }
          if (p.status != null && runner.status !== p.status) {
            runner.status = p.status;
            dirty = true;
          }
          if (p.lastSeenAt) {
            runner.last_seen_at = p.lastSeenAt;
          }
        }
      }

      if (dirty) {
        this._sortRunners();
        this._emitStatus();
        this.onUpdate(this.snapshot, { source: 'websocket' });
      }
    }

    _scheduleGapBackfill() {
      if (!this.active || this._gapRefreshTimer) return;
      if (Date.now() - this._lastGapRefreshMs <= 30000) return;
      this._lastGapRefreshMs = Date.now();
      this._gapRefreshTimer = setTimeout(() => {
        this._gapRefreshTimer = null;
        if (this.active) this.refreshSnapshot(true);
      }, 1500);
    }

    importManualJson(data) {
      if (!data || !Array.isArray(data.runners)) {
        throw new Error('JSON must contain a "runners" array.');
      }
      this._mergeSnapshot(data);
      this.snapshotStatus = 'manual';
      this.lastSyncAt = new Date().toISOString();
      this._emitStatus();
      this.onUpdate(this.snapshot, { source: 'manual' });
    }

    _emitStatus() {
      this.onStatus({
        wsStatus: this.wsStatus,
        snapshotStatus: this.snapshotStatus,
        lastSyncAt: this.lastSyncAt,
        lastWsCrossingAt: this.lastWsCrossingAt,
        wsMessageCount: this.wsMessageCount,
      });
    }
  }

  global.AravaipaLiveClient = AravaipaLiveClient;
})(window);
