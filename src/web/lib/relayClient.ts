import type {
  DtmfDigit,
  RailDispatchState,
  RailLocale,
  WireFrameRecord
} from '../../shared/protocol.js';
import {
  applyDtmfSafetyControl,
  buildDispatcherSpeech,
  buildGreetingSpeech,
  calculateBrakingPhysics,
  classifyRailIncident,
  computePlumeGeometry,
  createInitialDispatchState,
  tokenizeSpeechForRelay
} from '../../shared/railEngine.js';
import { SUBDIVISION_CROSSINGS } from '../../shared/railScenarios.js';

export type TransportMode = 'live-ws' | 'simulator';

export interface RelayClientCallbacks {
  onStateChange: (state: RailDispatchState) => void;
  onModeChange: (mode: TransportMode) => void;
  onTwimlUpdate: (xml: string) => void;
}

function makeCallSid(): string {
  const hex = Array.from({ length: 12 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `CA${hex}`;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function buildFallbackTwiml(scenarioId: string, crossingId: string, locale: RailLocale): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect action="https://railguard-voice-twilio.onrender.com/handoff">',
    `    <ConversationRelay url="wss://railguard-voice-twilio.onrender.com/ws/conversation-relay" welcomeGreeting="RailGuard emergency rail dispatch connected. State your DOT blue sign crossing number, track obstruction, or UN hazmat placard, or press 1 for immediate PTC train stop." dtmfDetection="true" interruptible="true" transcriptionProvider="Deepgram" ttsProvider="ElevenLabs" voice="UgBBYS2sOqTuMpoF3BR0" language="${locale}">`,
    '      <Language code="en-US" ttsProvider="ElevenLabs" voice="UgBBYS2sOqTuMpoF3BR0" />',
    '      <Language code="vi-VN" ttsProvider="Google" voice="vi-VN-Wavenet-A" />',
    '      <Language code="es-US" ttsProvider="Google" voice="es-US-Wavenet-A" />',
    `      <Parameter name="crossingId" value="${crossingId}" />`,
    `      <Parameter name="scenarioId" value="${scenarioId}" />`,
    '    </ConversationRelay>',
    '  </Connect>',
    '</Response>'
  ].join('\n');
}

function abortableWait(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class RailGuardRelayClient {
  private mode: TransportMode = 'simulator';
  private callbacks: RelayClientCallbacks;
  private opsWs: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private simState: RailDispatchState;
  private simAbort: AbortController | null = null;
  private simActiveTranscriptId: string | null = null;
  private destroyed = false;

  constructor(callbacks: RelayClientCallbacks, initialScenario = 'hazmat-ammonia-p0') {
    this.callbacks = callbacks;
    this.simState = createInitialDispatchState(makeCallSid(), initialScenario);
  }

  public async init(scenarioId: string, locale: RailLocale): Promise<void> {
    const canProbeLocal =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname.endsWith('.onrender.com');

    if (canProbeLocal) {
      try {
        const healthResp = await fetch('/health', { signal: AbortSignal.timeout(1500) });
        if (healthResp.ok) {
          this.mode = 'live-ws';
          this.callbacks.onModeChange('live-ws');
          await this.fetchTwiml(scenarioId, this.simState.crossing.dotCrossingId, locale);
          await this.connectLiveSession(scenarioId, locale);
          return;
        }
      } catch {
        // Fall through cleanly to zero-error simulator mode
      }
    }

    this.mode = 'simulator';
    this.callbacks.onModeChange('simulator');
    this.startSimulatorSession(scenarioId, locale);
  }

  private async fetchTwiml(scenarioId: string, crossingId: string, locale: RailLocale): Promise<void> {
    if (this.mode !== 'live-ws') {
      this.callbacks.onTwimlUpdate(buildFallbackTwiml(scenarioId, crossingId, locale));
      return;
    }
    try {
      const url = `/twiml?scenario=${encodeURIComponent(scenarioId)}&crossing=${encodeURIComponent(crossingId)}&locale=${encodeURIComponent(locale)}`;
      const res = await fetch(url);
      if (res.ok) {
        this.callbacks.onTwimlUpdate(await res.text());
        return;
      }
    } catch {
      // fallback below
    }
    this.callbacks.onTwimlUpdate(buildFallbackTwiml(scenarioId, crossingId, locale));
  }

  public async resetSession(scenarioId: string, locale: RailLocale): Promise<void> {
    this.simAbort?.abort('reset');
    this.simAbort = null;
    this.simState = createInitialDispatchState(makeCallSid(), scenarioId, locale);
    await this.fetchTwiml(scenarioId, this.simState.crossing.dotCrossingId, locale);

    if (this.mode === 'live-ws') {
      await this.connectLiveSession(scenarioId, locale);
    } else {
      this.startSimulatorSession(scenarioId, locale);
    }
  }

  private async connectLiveSession(scenarioId: string, locale: RailLocale): Promise<void> {
    this.closeSockets();
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsHost = window.location.host;

    this.opsWs = new WebSocket(`${wsProto}//${wsHost}/ws/ops-feed`);
    this.opsWs.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as { event: string; state?: RailDispatchState };
        if (msg.event === 'state_snapshot' && msg.state) {
          this.simState = msg.state;
          this.callbacks.onStateChange(msg.state);
        }
      } catch {
        // ignore malformed frames
      }
    };

    const callSid = makeCallSid();
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`${wsProto}//${wsHost}/ws/conversation-relay`);
      this.relayWs = ws;
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'setup',
            callSid,
            customParameters: { scenarioId, locale }
          })
        );
        resolve();
      };
      ws.onerror = () => {
        if (!this.destroyed) {
          this.mode = 'simulator';
          this.callbacks.onModeChange('simulator');
          this.startSimulatorSession(scenarioId, locale);
        }
        resolve();
      };
    });
  }

  private startSimulatorSession(scenarioId: string, locale: RailLocale): void {
    const callSid = makeCallSid();
    this.simState = createInitialDispatchState(callSid, scenarioId, locale);
    this.simState.status = 'CONNECTED';
    this.callbacks.onTwimlUpdate(
      buildFallbackTwiml(scenarioId, this.simState.crossing.dotCrossingId, locale)
    );
    this.pushSimWire('inbound', 'setup', {
      type: 'setup',
      callSid,
      customParameters: { scenarioId, locale }
    });
    this.emitSimState();
    const greeting = buildGreetingSpeech(locale, this.simState.crossing);
    void this.streamSimSpeech(greeting, true);
  }

  public sendPrompt(voicePrompt: string, locale: RailLocale): void {
    const cleaned = voicePrompt.trim();
    if (!cleaned) return;

    if (this.mode === 'live-ws' && this.relayWs?.readyState === WebSocket.OPEN) {
      this.relayWs.send(
        JSON.stringify({
          type: 'prompt',
          voicePrompt: cleaned,
          lang: locale,
          last: true
        })
      );
      return;
    }

    this.simState.locale = locale;
    this.pushSimWire('inbound', 'prompt', { type: 'prompt', voicePrompt: cleaned, lang: locale });
    this.simState.transcript = [
      ...this.simState.transcript,
      {
        id: makeId('tr'),
        role: 'caller',
        text: cleaned,
        timestamp: new Date().toISOString(),
        locale
      }
    ];

    const classification = classifyRailIncident(
      cleaned,
      this.simState.crossing.dotCrossingId,
      this.simState.plume.windBearingDeg,
      this.simState.plume.windSpeedMph
    );

    this.simState.tier = classification.tier;
    if (classification.dotCrossingId && SUBDIVISION_CROSSINGS[classification.dotCrossingId]) {
      this.simState.crossing = { ...SUBDIVISION_CROSSINGS[classification.dotCrossingId] };
    }
    if (!this.simState.ptcLockoutIssued && classification.tier === 'P2_SIGNAL_GATE_MALFUNCTION') {
      this.simState.ptcAspect = 'RESTRICTING_15MPH';
    }
    this.simState.braking = calculateBrakingPhysics(
      this.simState.train,
      this.simState.crossing.milepost
    );
    if (classification.unNumber) {
      this.simState.plume = computePlumeGeometry({
        active: this.simState.plume.active,
        unNumber: classification.unNumber,
        windBearingDeg: classification.windBearingDeg,
        windSpeedMph: classification.windSpeedMph,
        isNight: this.simState.plume.isNight,
        crossing: this.simState.crossing
      });
    }

    this.emitSimState();
    const reply = buildDispatcherSpeech(this.simState);
    void this.streamSimSpeech(reply, true);
  }

  public sendInterrupt(): void {
    const partial = this.simState.activeSpeechText.trim();
    if (this.mode === 'live-ws' && this.relayWs?.readyState === WebSocket.OPEN) {
      this.relayWs.send(
        JSON.stringify({
          type: 'interrupt',
          utteranceUntilInterrupt: partial || 'Dispatcher stream interrupted by caller',
          durationUntilInterruptMs: 820
        })
      );
      return;
    }

    this.pushSimWire('inbound', 'interrupt', {
      type: 'interrupt',
      utteranceUntilInterrupt: partial || 'Dispatcher stream interrupted by caller'
    });
    this.cancelSimSpeech(true, partial);
  }

  public sendDtmf(digit: DtmfDigit): void {
    if (this.mode === 'live-ws' && this.relayWs?.readyState === WebSocket.OPEN) {
      this.relayWs.send(JSON.stringify({ type: 'dtmf', digit }));
      return;
    }

    this.pushSimWire('inbound', 'dtmf', { type: 'dtmf', digit });
    this.cancelSimSpeech(false);
    const outcome = applyDtmfSafetyControl(this.simState, digit);
    this.simState = outcome.state;
    this.simState.transcript = [
      ...this.simState.transcript,
      {
        id: makeId('tr'),
        role: 'system',
        text: `DTMF ${digit} interlock acknowledged`,
        timestamp: new Date().toISOString(),
        locale: this.simState.locale,
        dtmfDigit: digit
      }
    ];
    this.emitSimState();

    void this.streamSimSpeech(outcome.speech, !outcome.shouldEndSession).then(() => {
      if (outcome.shouldEndSession && outcome.handoffPacket) {
        this.simState.status = 'TRANSFERRED';
        this.pushSimWire('outbound', 'end', {
          type: 'end',
          handoffData: JSON.stringify(outcome.handoffPacket)
        });
        this.emitSimState();
      }
    });
  }

  private cancelSimSpeech(recordAsBargeIn: boolean, utteranceUntilInterrupt?: string): void {
    if (!this.simAbort || this.simAbort.signal.aborted) return;
    const t0 = performance.now();
    this.simAbort.abort('barge-in');
    this.simAbort = null;
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));

    if (recordAsBargeIn) {
      this.simState.bargeInCount += 1;
      this.simState.lastBargeInLatencyMs = latencyMs;
      this.simState.status = 'INTERRUPTED';

      const targetId = this.simActiveTranscriptId;
      const idx = targetId ? this.simState.transcript.findIndex((t) => t.id === targetId) : -1;
      if (idx >= 0) {
        this.simState.transcript[idx] = {
          ...this.simState.transcript[idx],
          text: utteranceUntilInterrupt || this.simState.activeSpeechText.trim() || '[Halted]',
          interrupted: true,
          interruptedAtToken: this.simState.activeSpeechTokens,
          bargeInLatencyMs: latencyMs
        };
      }
      this.simActiveTranscriptId = null;
      this.simState.activeSpeechText = '';
      this.emitSimState();
    }
  }

  private async streamSimSpeech(fullText: string, interruptible: boolean): Promise<void> {
    this.cancelSimSpeech(false);
    const controller = new AbortController();
    this.simAbort = controller;

    const trId = makeId('tr');
    this.simActiveTranscriptId = trId;
    this.simState.status = 'STREAMING';
    this.simState.activeSpeechText = '';
    this.simState.activeSpeechTokens = 0;
    this.simState.transcript = [
      ...this.simState.transcript,
      {
        id: trId,
        role: 'dispatcher',
        text: '',
        timestamp: new Date().toISOString(),
        locale: this.simState.locale
      }
    ];
    this.emitSimState();

    const tokens = tokenizeSpeechForRelay(fullText);
    for (let i = 0; i < tokens.length; i++) {
      if (controller.signal.aborted) return;
      const token = tokens[i];
      const isLast = i === tokens.length - 1;
      this.pushSimWire('outbound', 'text', {
        type: 'text',
        token,
        last: isLast,
        interruptible,
        lang: this.simState.locale
      });

      this.simState.activeSpeechText += token;
      this.simState.activeSpeechTokens = i + 1;
      const idx = this.simState.transcript.findIndex((t) => t.id === trId);
      if (idx >= 0) {
        this.simState.transcript[idx] = {
          ...this.simState.transcript[idx],
          text: this.simState.activeSpeechText.trim()
        };
      }
      this.emitSimState();

      if (!isLast) {
        const ok = await abortableWait(58, controller.signal);
        if (!ok || controller.signal.aborted) return;
      }
    }

    if (this.simAbort === controller) {
      this.simAbort = null;
      this.simActiveTranscriptId = null;
      this.simState.activeSpeechText = '';
      if (this.simState.status === 'STREAMING') {
        this.simState.status = 'CONNECTED';
      }
      this.emitSimState();
    }
  }

  private pushSimWire(
    direction: 'inbound' | 'outbound',
    type: string,
    payload: Record<string, unknown>
  ): void {
    const rec: WireFrameRecord = {
      id: makeId('wf'),
      direction,
      channel: 'conversation-relay',
      type,
      timestamp: new Date().toISOString(),
      payload
    };
    this.simState.wireFrames = [...this.simState.wireFrames.slice(-79), rec];
  }

  private emitSimState(): void {
    this.simState.updatedAt = new Date().toISOString();
    this.callbacks.onStateChange({
      ...this.simState,
      crossing: { ...this.simState.crossing },
      train: { ...this.simState.train },
      braking: { ...this.simState.braking },
      plume: { ...this.simState.plume },
      transcript: [...this.simState.transcript],
      wireFrames: [...this.simState.wireFrames]
    });
  }

  private closeSockets(): void {
    if (this.relayWs) {
      this.relayWs.onclose = null;
      this.relayWs.onerror = null;
      this.relayWs.close();
      this.relayWs = null;
    }
    if (this.opsWs) {
      this.opsWs.onclose = null;
      this.opsWs.onerror = null;
      this.opsWs.close();
      this.opsWs = null;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.simAbort?.abort('unmount');
    this.closeSockets();
  }
}
