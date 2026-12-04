import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  DtmfDigit,
  InboundRelayMessage,
  OutboundRelayMessage,
  RailDispatchState,
  RailLocale,
  RedactedHandoffPacket,
  WireFrameRecord
} from '../shared/protocol.js';
import {
  applyDtmfSafetyControl,
  buildDispatcherSpeech,
  buildGreetingSpeech,
  buildRedactedHandoffPacket,
  calculateBrakingPhysics,
  classifyRailIncident,
  computePlumeGeometry,
  createInitialDispatchState,
  tokenizeSpeechForRelay
} from '../shared/railEngine.js';
import { SUBDIVISION_CROSSINGS } from '../shared/railScenarios.js';
import {
  buildConversationRelayTwiml,
  buildHandoffDialTwiml,
  validateTwilioSignature
} from './twiml.js';

export interface RailGuardServerConfig {
  port?: number;
  host?: string;
  publicBaseUrl?: string;
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioPhoneNumber?: string;
  chiefDispatcherPhone?: string;
  enforceTwilioSignature?: boolean;
  tokenDelayMs?: number;
  staticDir?: string;
}

interface ActiveCallSession {
  state: RailDispatchState;
  relaySocket: WebSocket | null;
  activeAbortController: AbortController | null;
  activeSpeechStartedAt: number | null;
  activeTranscriptId: string | null;
}

export interface RailGuardServerInstance {
  app: express.Express;
  server: http.Server;
  relayWss: WebSocketServer;
  opsWss: WebSocketServer;
  start: () => Promise<{ port: number; baseUrl: string; wsRelayUrl: string; wsOpsUrl: string }>;
  close: () => Promise<void>;
  getState: (callSid: string) => RailDispatchState | undefined;
  getHandoff: (callSid: string) => RedactedHandoffPacket | undefined;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeBaseUrl(req: Request, configuredBaseUrl?: string): string {
  if (configuredBaseUrl && configuredBaseUrl.trim().length > 0) {
    return configuredBaseUrl.trim().replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || '127.0.0.1:8794';
  return `${proto}://${host}`;
}

function toWsUrl(baseUrl: string, pathname: string): string {
  const wsBase = baseUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  return `${wsBase}${pathname}`;
}

export function createRailGuardServer(config: RailGuardServerConfig = {}): RailGuardServerInstance {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  const startedAt = Date.now();
  const tokenDelayMs = config.tokenDelayMs ?? 55;
  const enforceSignature =
    config.enforceTwilioSignature ?? process.env.ENFORCE_TWILIO_SIGNATURE === 'true';
  const authToken = config.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN ?? '';
  const accountSid = config.twilioAccountSid ?? process.env.TWILIO_ACCOUNT_SID ?? '';
  const twilioPhone = config.twilioPhoneNumber ?? process.env.TWILIO_PHONE_NUMBER ?? '';
  const chiefPhone = config.chiefDispatcherPhone ?? process.env.CHIEF_DISPATCHER_PHONE ?? '';
  const publicBaseUrl = config.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '';

  const sessions = new Map<string, ActiveCallSession>();
  const handoffs = new Map<string, RedactedHandoffPacket>();
  const opsClients = new Set<WebSocket>();
  let latestCallSid: string | null = null;

  function broadcastOps(event: string, payload: Record<string, unknown>): void {
    const serialized = JSON.stringify({ event, timestamp: new Date().toISOString(), ...payload });
    for (const client of opsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  function recordWireFrame(
    session: ActiveCallSession,
    direction: 'inbound' | 'outbound',
    type: string,
    payload: Record<string, unknown>
  ): WireFrameRecord {
    const frame: WireFrameRecord = {
      id: makeId('wf'),
      direction,
      channel: 'conversation-relay',
      type,
      timestamp: new Date().toISOString(),
      payload
    };
    session.state.wireFrames = [...session.state.wireFrames.slice(-79), frame];
    broadcastOps('wire_frame', { callSid: session.state.callSid, frame });
    return frame;
  }

  function sendRelayMessage(session: ActiveCallSession, msg: OutboundRelayMessage): void {
    recordWireFrame(
      session,
      'outbound',
      msg.type,
      msg as unknown as Record<string, unknown>
    );
    if (session.relaySocket && session.relaySocket.readyState === WebSocket.OPEN) {
      session.relaySocket.send(JSON.stringify(msg));
    }
  }

  function pushStateSnapshot(session: ActiveCallSession): void {
    session.state.updatedAt = new Date().toISOString();
    broadcastOps('state_snapshot', { callSid: session.state.callSid, state: session.state });
  }

  function cancelActiveSpeech(
    session: ActiveCallSession,
    reason: string,
    recordAsBargeIn: boolean,
    utteranceUntilInterrupt?: string
  ): number | null {
    const controller = session.activeAbortController;
    if (!controller || controller.signal.aborted) {
      return null;
    }

    const t0 = performance.now();
    controller.abort(reason);
    session.activeAbortController = null;
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));

    if (recordAsBargeIn) {
      session.state.bargeInCount += 1;
      session.state.lastBargeInLatencyMs = latencyMs;
      session.state.status = 'INTERRUPTED';

      const partialText =
        (utteranceUntilInterrupt && utteranceUntilInterrupt.trim().length > 0
          ? utteranceUntilInterrupt.trim()
          : session.state.activeSpeechText.trim()) || '[Speech stream halted]';

      const targetId = session.activeTranscriptId;
      const existingIdx = targetId
        ? session.state.transcript.findIndex((t) => t.id === targetId)
        : -1;

      if (existingIdx >= 0) {
        session.state.transcript[existingIdx] = {
          ...session.state.transcript[existingIdx],
          text: partialText,
          interrupted: true,
          interruptedAtToken: session.state.activeSpeechTokens,
          bargeInLatencyMs: latencyMs
        };
      } else {
        session.state.transcript.push({
          id: makeId('tr'),
          role: 'dispatcher',
          text: partialText,
          timestamp: new Date().toISOString(),
          locale: session.state.locale,
          interrupted: true,
          interruptedAtToken: session.state.activeSpeechTokens,
          bargeInLatencyMs: latencyMs
        });
      }

      session.activeTranscriptId = null;
      session.state.activeSpeechText = '';
      broadcastOps('barge_in', {
        callSid: session.state.callSid,
        bargeInLatencyMs: latencyMs,
        bargeInCount: session.state.bargeInCount,
        interruptedAtToken: session.state.activeSpeechTokens
      });
      pushStateSnapshot(session);
    }

    return latencyMs;
  }

  async function streamDispatcherSpeech(
    session: ActiveCallSession,
    fullText: string,
    interruptible = true
  ): Promise<boolean> {
    cancelActiveSpeech(session, 'superseded', false);

    const controller = new AbortController();
    session.activeAbortController = controller;
    session.activeSpeechStartedAt = Date.now();

    const transcriptId = makeId('tr');
    session.activeTranscriptId = transcriptId;
    session.state.status = 'STREAMING';
    session.state.activeSpeechText = '';
    session.state.activeSpeechTokens = 0;

    session.state.transcript = [
      ...session.state.transcript,
      {
        id: transcriptId,
        role: 'dispatcher',
        text: '',
        timestamp: new Date().toISOString(),
        locale: session.state.locale
      }
    ];
    pushStateSnapshot(session);

    const tokens = tokenizeSpeechForRelay(fullText);

    for (let idx = 0; idx < tokens.length; idx++) {
      if (controller.signal.aborted) {
        return false;
      }

      const token = tokens[idx];
      const isLast = idx === tokens.length - 1;

      sendRelayMessage(session, {
        type: 'text',
        token,
        last: isLast,
        interruptible,
        lang: session.state.locale
      });

      session.state.activeSpeechText += token;
      session.state.activeSpeechTokens = idx + 1;

      const entryIdx = session.state.transcript.findIndex((t) => t.id === transcriptId);
      if (entryIdx >= 0) {
        session.state.transcript[entryIdx] = {
          ...session.state.transcript[entryIdx],
          text: session.state.activeSpeechText.trim()
        };
      }
      pushStateSnapshot(session);

      if (!isLast) {
        const proceeded = await abortableDelay(tokenDelayMs, controller.signal);
        if (!proceeded || controller.signal.aborted) {
          return false;
        }
      }
    }

    if (session.activeAbortController === controller) {
      session.activeAbortController = null;
      session.activeTranscriptId = null;
      session.state.activeSpeechText = '';
      if (session.state.status === 'STREAMING') {
        session.state.status = 'CONNECTED';
      }
      pushStateSnapshot(session);
    }

    return true;
  }

  function handleTwimlRequest(req: Request, res: Response): void {
    const baseUrl = normalizeBaseUrl(req, publicBaseUrl);
    const fullUrl = `${baseUrl}${req.originalUrl}`;

    if (enforceSignature && authToken) {
      const sigHeader = req.header('X-Twilio-Signature');
      const params: Record<string, string | undefined> =
        req.method === 'POST' && req.body && typeof req.body === 'object'
          ? (req.body as Record<string, string | undefined>)
          : {};
      const valid = validateTwilioSignature(authToken, sigHeader, fullUrl, params);
      if (!valid) {
        res.status(403).type('text/plain').send('Invalid X-Twilio-Signature');
        return;
      }
    }

    const localeParam = (req.query.locale ?? req.body?.locale ?? 'en-US') as RailLocale;
    const locale: RailLocale =
      localeParam === 'vi-VN' || localeParam === 'es-US' ? localeParam : 'en-US';
    const scenarioId = String(req.query.scenario ?? req.body?.scenario ?? 'hazmat-ammonia-p0');
    const crossingId = String(req.query.crossing ?? req.body?.crossing ?? 'DOT #742-918-K');

    const xml = buildConversationRelayTwiml({
      wsUrl: toWsUrl(baseUrl, '/ws/conversation-relay'),
      handoffActionUrl: `${baseUrl}/handoff`,
      locale,
      crossingId,
      scenarioId
    });

    res.status(200).type('application/xml').send(xml);
  }

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'railguard-voice',
      track: 'Twilio Voice AI Hackathon - Track 1',
      activeCalls: sessions.size,
      storedHandoffs: handoffs.size,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      wsEndpoints: ['/ws/conversation-relay', '/ws/ops-feed']
    });
  });

  app.get('/twiml', handleTwimlRequest);
  app.post('/twiml', handleTwimlRequest);

  app.post('/handoff', (req, res) => {
    const callSid = String(req.body?.CallSid ?? req.body?.callSid ?? latestCallSid ?? 'CA_UNKNOWN');
    const rawHandoffData = req.body?.HandoffData ?? req.body?.handoffData;

    let packet = handoffs.get(callSid);

    if (!packet && typeof rawHandoffData === 'string' && rawHandoffData.trim().length > 0) {
      try {
        const parsed = JSON.parse(rawHandoffData) as RedactedHandoffPacket;
        if (parsed && parsed.callSid) {
          packet = parsed;
          handoffs.set(parsed.callSid, parsed);
        }
      } catch {
        // Fallback to building packet from live session
      }
    }

    if (!packet) {
      const session = sessions.get(callSid);
      if (session) {
        packet = buildRedactedHandoffPacket(session.state);
        session.state.handoff = packet;
        session.state.status = 'TRANSFERRED';
        handoffs.set(callSid, packet);
        pushStateSnapshot(session);
      }
    }

    const xml = buildHandoffDialTwiml({
      chiefDispatcherPhone: chiefPhone,
      callerId: twilioPhone,
      callSid,
      redactionHash: packet?.redactionHash,
      crossingId: packet?.dotCrossingId
    });

    res.status(200).type('application/xml').send(xml);
  });

  app.get('/api/calls', (_req, res) => {
    const calls = Array.from(sessions.values()).map((s) => ({
      callSid: s.state.callSid,
      scenarioId: s.state.scenarioId,
      locale: s.state.locale,
      status: s.state.status,
      tier: s.state.tier,
      dotCrossingId: s.state.crossing.dotCrossingId,
      milepost: s.state.crossing.milepost,
      ptcAspect: s.state.ptcAspect,
      ptcLockoutIssued: s.state.ptcLockoutIssued,
      ergPlumeActive: s.state.plume.active,
      bargeInCount: s.state.bargeInCount,
      hasHandoff: handoffs.has(s.state.callSid),
      updatedAt: s.state.updatedAt
    }));
    res.json({ count: calls.length, calls });
  });

  app.get('/api/handoff/:callSid', (req, res) => {
    const callSid = req.params.callSid;
    let packet = handoffs.get(callSid);
    if (!packet) {
      const session = sessions.get(callSid);
      if (!session) {
        res.status(404).json({ error: 'Handoff packet not found', callSid });
        return;
      }
      packet = buildRedactedHandoffPacket(session.state);
    }
    res.json(packet);
  });

  app.post('/api/outbound-call', async (req, res) => {
    const to = String(req.body?.to ?? '').trim();
    const scenario = String(req.body?.scenario ?? 'hazmat-ammonia-p0');
    const locale = String(req.body?.locale ?? 'en-US');

    if (!to) {
      res.status(400).json({ error: 'Destination phone number `to` is required.' });
      return;
    }

    const baseUrl = normalizeBaseUrl(req, publicBaseUrl);
    const twimlUrl = `${baseUrl}/twiml?scenario=${encodeURIComponent(scenario)}&locale=${encodeURIComponent(locale)}`;

    if (!accountSid || !authToken || !twilioPhone) {
      res.status(200).json({
        mode: 'dry-run',
        reason: 'Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER to place live PSTN calls.',
        preview: {
          to,
          from: twilioPhone || '+1-UNCONFIGURED',
          url: twimlUrl
        }
      });
      return;
    }

    try {
      const form = new URLSearchParams({
        To: to,
        From: twilioPhone,
        Url: twimlUrl
      });
      const credentials = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
      const twilioResp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${credentials}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: form.toString()
        }
      );
      const data = await twilioResp.json();
      res.status(twilioResp.status).json({ mode: 'live', twilioResponse: data });
    } catch (err) {
      res.status(502).json({
        error: 'Failed to reach Twilio Calls API',
        detail: err instanceof Error ? err.message : String(err)
      });
    }
  });

  // Serve built frontend bundle when available
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const staticPath = config.staticDir ?? path.resolve(currentDir, '../../dist');
  if (fs.existsSync(staticPath)) {
    app.use(express.static(staticPath));
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api') ||
        req.path.startsWith('/ws') ||
        req.path.startsWith('/twiml') ||
        req.path.startsWith('/handoff') ||
        req.path === '/health'
      ) {
        next();
        return;
      }
      res.sendFile(path.join(staticPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const relayWss = new WebSocketServer({ noServer: true });
  const opsWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const parsedUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (parsedUrl.pathname === '/ws/conversation-relay') {
      relayWss.handleUpgrade(request, socket, head, (ws) => {
        relayWss.emit('connection', ws, request);
      });
    } else if (parsedUrl.pathname === '/ws/ops-feed') {
      opsWss.handleUpgrade(request, socket, head, (ws) => {
        opsWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  opsWss.on('connection', (ws) => {
    opsClients.add(ws);
    const active = latestCallSid ? sessions.get(latestCallSid) : undefined;
    if (active) {
      ws.send(
        JSON.stringify({
          event: 'state_snapshot',
          timestamp: new Date().toISOString(),
          callSid: active.state.callSid,
          state: active.state
        })
      );
    }
    ws.on('close', () => {
      opsClients.delete(ws);
    });
  });

  relayWss.on('connection', (ws) => {
    let boundCallSid: string | null = null;

    ws.on('message', async (rawData) => {
      let msg: InboundRelayMessage;
      try {
        msg = JSON.parse(rawData.toString()) as InboundRelayMessage;
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        const callSid = msg.callSid || makeId('CA');
        const scenarioId = msg.customParameters?.scenarioId ?? 'hazmat-ammonia-p0';
        const localeParam = msg.customParameters?.locale as RailLocale | undefined;
        const state = createInitialDispatchState(callSid, scenarioId, localeParam);
        state.status = 'CONNECTED';

        const session: ActiveCallSession = {
          state,
          relaySocket: ws,
          activeAbortController: null,
          activeSpeechStartedAt: null,
          activeTranscriptId: null
        };

        sessions.set(callSid, session);
        boundCallSid = callSid;
        latestCallSid = callSid;

        recordWireFrame(session, 'inbound', 'setup', msg as unknown as Record<string, unknown>);
        pushStateSnapshot(session);

        const greeting = buildGreetingSpeech(state.locale, state.crossing);
        void streamDispatcherSpeech(session, greeting, true);
        return;
      }

      if (!boundCallSid) return;
      const session = sessions.get(boundCallSid);
      if (!session) return;

      if (msg.type === 'prompt') {
        recordWireFrame(session, 'inbound', 'prompt', msg as unknown as Record<string, unknown>);
        if (msg.lang && (msg.lang === 'en-US' || msg.lang === 'vi-VN' || msg.lang === 'es-US')) {
          if (msg.lang !== session.state.locale) {
            session.state.locale = msg.lang;
            sendRelayMessage(session, {
              type: 'language',
              ttsLanguage: msg.lang,
              transcriptionLanguage: msg.lang
            });
          }
        }

        const callerText = msg.voicePrompt.trim();
        session.state.transcript = [
          ...session.state.transcript,
          {
            id: makeId('tr'),
            role: 'caller',
            text: callerText,
            timestamp: new Date().toISOString(),
            locale: session.state.locale
          }
        ];

        const classification = classifyRailIncident(
          callerText,
          session.state.crossing.dotCrossingId,
          session.state.plume.windBearingDeg,
          session.state.plume.windSpeedMph
        );

        session.state.tier = classification.tier;
        if (classification.dotCrossingId && SUBDIVISION_CROSSINGS[classification.dotCrossingId]) {
          session.state.crossing = { ...SUBDIVISION_CROSSINGS[classification.dotCrossingId] };
        }
        if (!session.state.ptcLockoutIssued) {
          session.state.ptcAspect =
            classification.tier === 'P2_SIGNAL_GATE_MALFUNCTION'
              ? 'RESTRICTING_15MPH'
              : session.state.ptcAspect;
        }

        session.state.braking = calculateBrakingPhysics(
          session.state.train,
          session.state.crossing.milepost
        );

        if (classification.unNumber) {
          session.state.plume = computePlumeGeometry({
            active: session.state.plume.active,
            unNumber: classification.unNumber,
            windBearingDeg: classification.windBearingDeg,
            windSpeedMph: classification.windSpeedMph,
            isNight: session.state.plume.isNight,
            crossing: session.state.crossing
          });
        }

        pushStateSnapshot(session);
        const reply = buildDispatcherSpeech(session.state);
        void streamDispatcherSpeech(session, reply, true);
        return;
      }

      if (msg.type === 'interrupt') {
        recordWireFrame(session, 'inbound', 'interrupt', msg as unknown as Record<string, unknown>);
        cancelActiveSpeech(session, 'caller-barge-in', true, msg.utteranceUntilInterrupt);
        return;
      }

      if (msg.type === 'dtmf') {
        recordWireFrame(session, 'inbound', 'dtmf', msg as unknown as Record<string, unknown>);
        const digit = msg.digit as DtmfDigit;
        if (!['1', '2', '3', '9'].includes(digit)) {
          return;
        }

        cancelActiveSpeech(session, `dtmf-${digit}`, false);
        const outcome = applyDtmfSafetyControl(session.state, digit);
        session.state = outcome.state;
        session.state.transcript = [
          ...session.state.transcript,
          {
            id: makeId('tr'),
            role: 'system',
            text: `DTMF ${digit} interlock acknowledged`,
            timestamp: new Date().toISOString(),
            locale: session.state.locale,
            dtmfDigit: digit
          }
        ];

        if (outcome.handoffPacket) {
          handoffs.set(session.state.callSid, outcome.handoffPacket);
          broadcastOps('handoff_ready', {
            callSid: session.state.callSid,
            handoff: outcome.handoffPacket
          });
        }

        pushStateSnapshot(session);
        await streamDispatcherSpeech(session, outcome.speech, !outcome.shouldEndSession);

        if (outcome.shouldEndSession && outcome.handoffPacket) {
          session.state.status = 'TRANSFERRED';
          sendRelayMessage(session, {
            type: 'end',
            handoffData: JSON.stringify(outcome.handoffPacket)
          });
          pushStateSnapshot(session);
        }
        return;
      }

      if (msg.type === 'error') {
        recordWireFrame(session, 'inbound', 'error', msg as unknown as Record<string, unknown>);
        pushStateSnapshot(session);
      }
    });

    ws.on('close', () => {
      if (boundCallSid) {
        const session = sessions.get(boundCallSid);
        if (session) {
          cancelActiveSpeech(session, 'socket-closed', false);
          session.relaySocket = null;
        }
      }
    });
  });

  return {
    app,
    server,
    relayWss,
    opsWss,
    start: () =>
      new Promise((resolve) => {
        const port = config.port ?? Number(process.env.PORT ?? 8794);
        const host = config.host ?? '127.0.0.1';
        server.listen(port, host, () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          const baseUrl = `http://${host}:${actualPort}`;
          resolve({
            port: actualPort,
            baseUrl,
            wsRelayUrl: `ws://${host}:${actualPort}/ws/conversation-relay`,
            wsOpsUrl: `ws://${host}:${actualPort}/ws/ops-feed`
          });
        });
      }),
    close: async () => {
      for (const session of sessions.values()) {
        cancelActiveSpeech(session, 'server-shutdown', false);
        session.relaySocket?.close();
      }
      for (const client of opsClients) {
        client.close();
      }
      relayWss.close();
      opsWss.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
    getState: (callSid: string) => sessions.get(callSid)?.state,
    getHandoff: (callSid: string) => handoffs.get(callSid)
  };
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const srv = createRailGuardServer();
  srv.start().then(({ port, baseUrl, wsRelayUrl, wsOpsUrl }) => {
    console.log(`RailGuard Voice server listening on ${baseUrl} (port ${port})`);
    console.log(`  Twilio ConversationRelay WS: ${wsRelayUrl}`);
    console.log(`  CTC Ops Telemetry WS:        ${wsOpsUrl}`);
  });
}
