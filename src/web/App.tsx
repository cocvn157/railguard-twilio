import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  PhoneForwarded,
  RotateCcw,
  Slash,
  Truck,
  Wind
} from 'lucide-react';
import type { DtmfDigit, RailDispatchState, RailLocale } from '../shared/protocol.js';
import { createInitialDispatchState } from '../shared/railEngine.js';
import { RAIL_SCENARIOS, getScenarioPreset } from '../shared/railScenarios.js';
import { RailGuardRelayClient, type TransportMode } from './lib/relayClient.js';
import { SubdivisionSchematic } from './components/SubdivisionSchematic.js';
import { VoiceConsole } from './components/VoiceConsole.js';

function formatPtcAspect(aspect: RailDispatchState['ptcAspect']): { label: string; tone: string } {
  switch (aspect) {
    case 'EMERGENCY_RED_LOCKOUT':
      return { label: 'PTC red lockout', tone: 'red' };
    case 'RESTRICTING_15MPH':
      return { label: 'Restricting 15 mph', tone: 'amber' };
    default:
      return { label: 'Clear signal', tone: 'emerald' };
  }
}

export const App: React.FC = () => {
  const [scenarioId, setScenarioId] = useState<string>(RAIL_SCENARIOS[0].id);
  const [locale, setLocale] = useState<RailLocale>(RAIL_SCENARIOS[0].defaultLocale);
  const [mode, setMode] = useState<TransportMode>('simulator');
  const [twimlXml, setTwimlXml] = useState<string>('');
  const [state, setState] = useState<RailDispatchState>(() =>
    createInitialDispatchState('CA_INIT_0001', RAIL_SCENARIOS[0].id)
  );

  const clientRef = useRef<RailGuardRelayClient | null>(null);

  useEffect(() => {
    const client = new RailGuardRelayClient(
      {
        onStateChange: (next) => setState(next),
        onModeChange: (nextMode) => setMode(nextMode),
        onTwimlUpdate: (xml) => setTwimlXml(xml)
      },
      RAIL_SCENARIOS[0].id
    );
    clientRef.current = client;
    void client.init(RAIL_SCENARIOS[0].id, RAIL_SCENARIOS[0].defaultLocale);

    return () => {
      client.destroy();
      clientRef.current = null;
    };
  }, []);

  // Global keyboard shortcuts for CTC DTMF 1/2/3/9 and Escape barge-in
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        clientRef.current?.sendInterrupt();
      } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '9') {
        e.preventDefault();
        clientRef.current?.sendDtmf(e.key as DtmfDigit);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const currentPreset = useMemo(() => getScenarioPreset(scenarioId), [scenarioId]);
  const aspectInfo = formatPtcAspect(state.ptcAspect);

  const handleScenarioSelect = (nextId: string) => {
    const preset = getScenarioPreset(nextId);
    setScenarioId(preset.id);
    setLocale(preset.defaultLocale);
    void clientRef.current?.resetSession(preset.id, preset.defaultLocale);
  };

  const handleLocaleChange = (nextLocale: RailLocale) => {
    setLocale(nextLocale);
    void clientRef.current?.resetSession(scenarioId, nextLocale);
  };

  const handleReset = () => {
    void clientRef.current?.resetSession(scenarioId, locale);
  };

  const handleDtmf = (digit: DtmfDigit) => {
    clientRef.current?.sendDtmf(digit);
  };

  const handleInterrupt = () => {
    clientRef.current?.sendInterrupt();
  };

  const handleSendPrompt = (text: string) => {
    clientRef.current?.sendPrompt(text, locale);
  };

  const clearanceTone =
    state.braking.outcome === 'IMPACT_RISK'
      ? 'red'
      : state.braking.outcome === 'HOLDING_STOPPED'
        ? 'emerald'
        : '';

  return (
    <div className="app-shell">
      {/* Quiet CTC Control Bar */}
      <header className="ctc-header">
        <div className="ctc-header-inner">
          <div className="brand-group">
            <div className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <rect x="6" y="1.5" width="6" height="15" rx="3" fill="#FFFFFF" />
                <circle cx="9" cy="5" r="1.5" fill="#DC2626" />
                <circle cx="9" cy="9" r="1.5" fill="#F59E0B" />
                <circle cx="9" cy="13" r="1.5" fill="#047857" />
              </svg>
            </div>
            <div className="brand-text">
              <span className="brand-name">RailGuard Voice</span>
              <span className="brand-sub">Freight rail crossing &amp; hazmat CTC dispatcher</span>
            </div>
          </div>

          <div className="header-controls">
            <nav className="segmented" aria-label="Rail emergency scenarios">
              {RAIL_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  className={`seg-btn ${scenarioId === sc.id ? 'active' : ''}`}
                  data-testid={`scenario-${sc.id}`}
                  onClick={() => handleScenarioSelect(sc.id)}
                >
                  {sc.shortLabel}
                </button>
              ))}
            </nav>

            <select
              className="locale-select"
              aria-label="ConversationRelay language"
              value={locale}
              onChange={(e) => handleLocaleChange(e.target.value as RailLocale)}
            >
              <option value="en-US">en-US</option>
              <option value="vi-VN">vi-VN</option>
              <option value="es-US">es-US</option>
            </select>

            <button
              type="button"
              className="btn"
              style={{ height: 34, padding: '0 10px' }}
              onClick={handleReset}
              aria-label="Reset scenario call"
            >
              <RotateCcw size={16} strokeWidth={1.5} />
              <span>Reset</span>
            </button>

            <div className="mode-indicator" data-testid="transport-mode">
              <span className={`status-dot ${mode === 'live-ws' ? 'live' : 'sim'}`} />
              <span>{mode === 'live-ws' ? 'Live Twilio WS' : 'Offline simulator'}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Asymmetric CTC Workspace */}
      <main className="workspace">
        {/* Left Column: Hero Schematic + Telemetry + DTMF Interlocks */}
        <div className="column-stack">
          <section className="sheet" aria-label="Subdivision track schematic and braking telemetry">
            <div className="sheet-header">
              <div className="sheet-title-wrap">
                <h1 className="sheet-title">{currentPreset.title}</h1>
                <p className="sheet-subtitle">
                  {state.crossing.streetName} · {state.crossing.countyState} · Milepost{' '}
                  <span className="mono">{state.crossing.milepost.toFixed(1)}</span>
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div className="ens-plate" title="FRA Emergency Notification System Crossing ID">
                  <span className="ens-plate-label">FRA ENS</span>
                  <span className="ens-plate-id">{state.crossing.dotCrossingId}</span>
                </div>
                <span className={`status-tag ${aspectInfo.tone}`} data-testid="ptc-aspect-badge">
                  {aspectInfo.label}
                </span>
              </div>
            </div>

            <div className="sheet-body">
              <SubdivisionSchematic state={state} />

              <div className="schematic-legend">
                <div className="legend-items">
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ backgroundColor: '#111827' }} />
                    <span>Freight consist ({state.train.trainId})</span>
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ backgroundColor: '#1D4ED8' }} />
                    <span>Braking envelope (v²/2a)</span>
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ backgroundColor: '#C2410C' }} />
                    <span>ERG downwind plume</span>
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ backgroundColor: '#047857' }} />
                    <span>PTC locked / Crew dispatched</span>
                  </span>
                </div>
              </div>

              {/* 4-Figure Telemetry Row */}
              <div className="telemetry-row">
                <div className="telemetry-cell">
                  <span className="telemetry-label">Stopping distance</span>
                  <span className="telemetry-value" data-testid="metric-stopping-ft">
                    {state.braking.totalStoppingDistanceFt.toLocaleString()} ft
                  </span>
                  <span className="telemetry-meta">
                    a = {state.braking.effectiveDecelFps2.toFixed(2)} ft/s² ·{' '}
                    {state.train.speedMph} mph
                  </span>
                </div>

                <div className="telemetry-cell">
                  <span className="telemetry-label">Crossing clearance</span>
                  <span
                    className={`telemetry-value ${clearanceTone}`}
                    data-testid="metric-clearance-ft"
                  >
                    {state.braking.stoppingMarginFt >= 0 ? '+' : ''}
                    {state.braking.stoppingMarginFt.toLocaleString()} ft
                  </span>
                  <span className="telemetry-meta">
                    {state.braking.outcome === 'HOLDING_STOPPED'
                      ? 'Held short of crossing'
                      : state.braking.outcome === 'IMPACT_RISK'
                        ? 'Exceeds distance to crossing'
                        : `${state.braking.distanceToCrossingFt.toLocaleString()} ft to crossing`}
                  </span>
                </div>

                <div className="telemetry-cell">
                  <span className="telemetry-label">ERG downwind zone</span>
                  <span
                    className={`telemetry-value ${state.plume.active ? 'orange' : ''}`}
                    data-testid="metric-erg-ft"
                  >
                    {state.plume.downwindDistanceFt > 0
                      ? `${state.plume.downwindDistanceFt.toLocaleString()} ft`
                      : 'None'}
                  </span>
                  <span className="telemetry-meta">
                    {state.plume.unNumber
                      ? `${state.plume.unNumber} · Guide ${state.plume.guideNumber} · ${state.plume.windDirectionLabel}`
                      : 'No hazmat placard'}
                  </span>
                </div>

                <div className="telemetry-cell">
                  <span className="telemetry-label">Voice barge-in</span>
                  <span className="telemetry-value" data-testid="metric-bargein">
                    {state.lastBargeInLatencyMs !== null
                      ? `${state.lastBargeInLatencyMs} ms`
                      : 'Ready'}
                  </span>
                  <span className="telemetry-meta">
                    {state.bargeInCount} interrupt{state.bargeInCount === 1 ? '' : 's'} ·{' '}
                    {state.wireFrames.length} frames
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* CTC Safety Interlock Strip (DTMF 1 / 2 / 3 / 9 + Esc) */}
          <section className="sheet" aria-label="DTMF rail safety interlocks">
            <div className="sheet-header">
              <div className="sheet-title-wrap">
                <h2 className="sheet-title">CTC DTMF safety interlocks</h2>
                <p className="sheet-subtitle">
                  Press keypad digits 1, 2, 3, 9 or Esc to execute live ConversationRelay commands
                </p>
              </div>
            </div>
            <div className="sheet-body">
              <div className="interlock-grid">
                <button
                  type="button"
                  className={`dtmf-btn ${state.ptcLockoutIssued ? 'armed-red' : ''}`}
                  data-testid="dtmf-1"
                  onClick={() => handleDtmf('1')}
                >
                  <div className="dtmf-top">
                    <span className="keycap">1</span>
                    <AlertOctagon size={16} strokeWidth={1.5} color="#6B7280" />
                  </div>
                  <span className="dtmf-label">PTC emergency stop</span>
                  <span className="dtmf-sub">
                    {state.ptcLockoutIssued ? 'All trains locked' : 'Stop approaching consist'}
                  </span>
                </button>

                <button
                  type="button"
                  className={`dtmf-btn ${state.plume.active ? 'armed-orange' : ''}`}
                  data-testid="dtmf-2"
                  onClick={() => handleDtmf('2')}
                >
                  <div className="dtmf-top">
                    <span className="keycap">2</span>
                    <Wind size={16} strokeWidth={1.5} color="#6B7280" />
                  </div>
                  <span className="dtmf-label">ERG evac perimeter</span>
                  <span className="dtmf-sub">
                    {state.plume.active
                      ? `${state.plume.downwindDistanceFt.toLocaleString()} ft ${state.plume.windDirectionLabel} live`
                      : 'Compute downwind cone'}
                  </span>
                </button>

                <button
                  type="button"
                  className={`dtmf-btn ${state.crewDispatched ? 'armed-emerald' : ''}`}
                  data-testid="dtmf-3"
                  onClick={() => handleDtmf('3')}
                >
                  <div className="dtmf-top">
                    <span className="keycap">3</span>
                    <Truck size={16} strokeWidth={1.5} color="#6B7280" />
                  </div>
                  <span className="dtmf-label">Dispatch hazmat crew</span>
                  <span className="dtmf-sub">
                    {state.crewDispatched
                      ? `${state.crewUnitId} · ETA ${state.crewEtaMin}m`
                      : 'Hazmat & track inspector'}
                  </span>
                </button>

                <button
                  type="button"
                  className={`dtmf-btn ${state.handoff ? 'armed-blue' : ''}`}
                  data-testid="dtmf-9"
                  onClick={() => handleDtmf('9')}
                >
                  <div className="dtmf-top">
                    <span className="keycap">9</span>
                    <PhoneForwarded size={16} strokeWidth={1.5} color="#6B7280" />
                  </div>
                  <span className="dtmf-label">Chief rail handoff</span>
                  <span className="dtmf-sub">
                    {state.handoff
                      ? `Hash ${state.handoff.redactionHash.slice(0, 8)}`
                      : 'Redacted FRA transfer'}
                  </span>
                </button>

                <button
                  type="button"
                  className="dtmf-btn"
                  data-testid="dtmf-esc"
                  disabled={state.status !== 'STREAMING'}
                  onClick={handleInterrupt}
                >
                  <div className="dtmf-top">
                    <span className="keycap">Esc</span>
                    <Slash size={16} strokeWidth={1.5} color="#6B7280" />
                  </div>
                  <span className="dtmf-label">Barge-in interrupt</span>
                  <span className="dtmf-sub">Abort live TTS stream</span>
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Voice Stream Console & Protocol / Handoff Drawer */}
        <VoiceConsole
          state={state}
          twimlXml={twimlXml}
          presetPrompt={currentPreset.callerPrompts[locale]}
          followUpPrompt={currentPreset.followUpInterruptPrompt[locale]}
          onSendPrompt={handleSendPrompt}
          onInterrupt={handleInterrupt}
        />
      </main>
    </div>
  );
};
