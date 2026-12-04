import React, { useEffect, useRef, useState } from 'react';
import {
  FileCode2,
  PhoneCall,
  Radio,
  Send,
  ShieldCheck,
  Slash
} from 'lucide-react';
import type { RailDispatchState } from '../../shared/protocol.js';

interface VoiceConsoleProps {
  state: RailDispatchState;
  twimlXml: string;
  presetPrompt: string;
  followUpPrompt: string;
  onSendPrompt: (text: string) => void;
  onInterrupt: () => void;
}

type InspectorTab = 'wire' | 'handoff' | 'twiml';

function formatTierLabel(tier: RailDispatchState['tier']): { label: string; tone: string } {
  switch (tier) {
    case 'P0_HAZMAT_LEAK_PTC_STOP':
      return { label: 'P0 Hazmat leak', tone: 'red' };
    case 'P1_STALLED_VEHICLE_ON_TRACKS':
      return { label: 'P1 Stalled vehicle', tone: 'orange' };
    case 'P2_SIGNAL_GATE_MALFUNCTION':
      return { label: 'P2 Gate fault', tone: 'amber' };
    default:
      return { label: 'P3 Track debris', tone: 'neutral' };
  }
}

function formatStatusLabel(status: RailDispatchState['status']): { label: string; tone: string } {
  switch (status) {
    case 'STREAMING':
      return { label: 'Streaming TTS', tone: 'blue' };
    case 'INTERRUPTED':
      return { label: 'Barge-in halted', tone: 'orange' };
    case 'TRANSFERRED':
      return { label: 'Transferred', tone: 'emerald' };
    case 'CONNECTED':
      return { label: 'Connected', tone: 'emerald' };
    default:
      return { label: 'Standby', tone: 'neutral' };
  }
}

export const VoiceConsole: React.FC<VoiceConsoleProps> = ({
  state,
  twimlXml,
  presetPrompt,
  followUpPrompt,
  onSendPrompt,
  onInterrupt
}) => {
  const [draft, setDraft] = useState('');
  const [activeTab, setActiveTab] = useState<InspectorTab>('wire');
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [state.transcript]);

  useEffect(() => {
    if (state.handoff) {
      setActiveTab('handoff');
    }
  }, [state.handoff]);

  const tierInfo = formatTierLabel(state.tier);
  const statusInfo = formatStatusLabel(state.status);
  const hasCallerPrompt = state.transcript.some((t) => t.role === 'caller');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSendPrompt(draft.trim());
    setDraft('');
  };

  return (
    <div className="column-stack">
      {/* ConversationRelay Voice Stream Console */}
      <section className="sheet" aria-label="ConversationRelay voice stream">
        <div className="sheet-header">
          <div className="sheet-title-wrap">
            <h2 className="sheet-title">ConversationRelay voice stream</h2>
            <p className="sheet-subtitle mono">
              {state.callSid} · {state.locale}
            </p>
          </div>
          <div className="console-actions">
            <span className={`status-tag ${tierInfo.tone}`}>{tierInfo.label}</span>
            <span className={`status-tag ${statusInfo.tone}`}>{statusInfo.label}</span>
          </div>
        </div>

        <div className="sheet-body">
          <div className="console-actions" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="send-preset-report"
              onClick={() => onSendPrompt(hasCallerPrompt ? followUpPrompt : presetPrompt)}
            >
              <PhoneCall size={16} strokeWidth={1.5} />
              <span>{hasCallerPrompt ? 'Send urgent follow-up' : 'Send emergency report'}</span>
            </button>

            <button
              type="button"
              className="btn btn-danger"
              data-testid="btn-barge-in"
              disabled={state.status !== 'STREAMING'}
              onClick={onInterrupt}
            >
              <Slash size={16} strokeWidth={1.5} />
              <span>Barge-in</span>
              <span className="keycap" style={{ height: 20, minWidth: 28, fontSize: 11 }}>
                Esc
              </span>
            </button>
          </div>

          <div className="transcript-box" ref={transcriptRef} data-testid="transcript-feed">
            {state.transcript.length === 0 ? (
              <div className="transcript-empty">
                Voice channel connected. Send an emergency report or trigger a CTC safety interlock.
              </div>
            ) : (
              state.transcript.map((entry) => (
                <div key={entry.id} className={`msg-row ${entry.role}`}>
                  <div className="msg-meta">
                    <span className="msg-role">
                      {entry.role === 'caller'
                        ? 'Field caller'
                        : entry.role === 'dispatcher'
                          ? 'RailGuard AI'
                          : 'CTC interlock'}
                    </span>
                    <span className="mono">
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour12: false,
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit'
                      })}
                    </span>
                  </div>
                  <div className="msg-text">{entry.text || '...'}</div>
                  {entry.interrupted && (
                    <div className="interrupt-note" data-testid="interrupt-badge">
                      Interrupted at token {entry.interruptedAtToken ?? 0} ·{' '}
                      {entry.bargeInLatencyMs ?? 1} ms AbortController cancel
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <form className="prompt-form" onSubmit={handleSubmit}>
            <input
              type="text"
              className="prompt-input"
              aria-label="Caller voice transcript input"
              placeholder="Speak or type DOT crossing report, UN placard, or waybill"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="btn" aria-label="Send caller prompt">
              <Send size={16} strokeWidth={1.5} />
              <span>Send</span>
            </button>
          </form>
        </div>
      </section>

      {/* Protocol Wire Frames / Redacted FRA Handoff / TwiML Inspector */}
      <section className="sheet" aria-label="Protocol and FRA handoff inspector">
        <div className="tab-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'wire'}
            className={`tab-btn ${activeTab === 'wire' ? 'active' : ''}`}
            data-testid="tab-wire"
            onClick={() => setActiveTab('wire')}
          >
            <Radio size={16} strokeWidth={1.5} />
            <span>Wire frames</span>
            <span className="tab-count">{state.wireFrames.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'handoff'}
            className={`tab-btn ${activeTab === 'handoff' ? 'active' : ''}`}
            data-testid="tab-handoff"
            onClick={() => setActiveTab('handoff')}
          >
            <ShieldCheck size={16} strokeWidth={1.5} />
            <span>Redacted handoff</span>
            {state.handoff && <span className="tab-count">{state.handoff.redactionCount}</span>}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'twiml'}
            className={`tab-btn ${activeTab === 'twiml' ? 'active' : ''}`}
            data-testid="tab-twiml"
            onClick={() => setActiveTab('twiml')}
          >
            <FileCode2 size={16} strokeWidth={1.5} />
            <span>TwiML</span>
          </button>
        </div>

        <div className="inspector-body">
          {activeTab === 'wire' && (
            <div className="wire-list" data-testid="wire-frame-list">
              {state.wireFrames.length === 0 ? (
                <div className="transcript-empty">Waiting for ConversationRelay frames.</div>
              ) : (
                [...state.wireFrames].reverse().map((frame) => (
                  <div key={frame.id} className="wire-item">
                    <div className="wire-top">
                      <span
                        className={`wire-dir ${frame.direction === 'inbound' ? 'in' : 'out'}`}
                      >
                        {frame.direction === 'inbound' ? 'IN' : 'OUT'} · {frame.type}
                      </span>
                      <span style={{ color: '#6B7280' }}>
                        {new Date(frame.timestamp).toLocaleTimeString([], {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit'
                        })}
                      </span>
                    </div>
                    <div className="wire-payload">{JSON.stringify(frame.payload)}</div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'handoff' && (
            <div data-testid="handoff-panel">
              {state.handoff ? (
                <>
                  <div className="handoff-summary-grid">
                    <div className="handoff-kv">
                      <span className="handoff-k">SHA-256 redaction hash</span>
                      <span className="handoff-v" data-testid="redaction-hash">
                        {state.handoff.redactionHash}
                      </span>
                    </div>
                    <div className="handoff-kv">
                      <span className="handoff-k">Redacted fields ({state.handoff.redactionCount})</span>
                      <span className="handoff-v">
                        {state.handoff.redactionCategories
                          .map((c) => c.replace('_REPORTING_MARK', '').replace('_ID', ''))
                          .join(', ') || 'None'}
                      </span>
                    </div>
                    <div className="handoff-kv">
                      <span className="handoff-k">PTC &amp; ERG status</span>
                      <span className="handoff-v">
                        {state.handoff.ptcLockoutIssued ? 'PTC red lockout' : state.handoff.ptcAspect} ·{' '}
                        {state.handoff.downwindEvacFt.toLocaleString()} ft
                      </span>
                    </div>
                    <div className="handoff-kv">
                      <span className="handoff-k">FRA crossing / Crew</span>
                      <span className="handoff-v">
                        {state.handoff.dotCrossingId} · {state.handoff.crewUnitId ?? 'Pending'}
                      </span>
                    </div>
                  </div>
                  <div className="redacted-box" data-testid="redacted-transcript">
                    {state.handoff.redactedTranscript}
                  </div>
                </>
              ) : (
                <div className="wire-list">
                  <div className="transcript-empty">
                    Press DTMF 9 to end ConversationRelay and generate a PII, waybill, and conductor-ID redacted FRA chief dispatcher packet.
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'twiml' && (
            <pre className="code-block" data-testid="twiml-preview">
              {twimlXml}
            </pre>
          )}
        </div>
      </section>
    </div>
  );
};
