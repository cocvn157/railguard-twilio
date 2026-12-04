import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createRailGuardServer, type RailGuardServerInstance } from '../src/server/index.js';
import { computeTwilioSignature } from '../src/server/twiml.js';
import { RAIL_SCENARIOS } from '../src/shared/railScenarios.js';

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitForMessage<T = Record<string, unknown>>(
  ws: WebSocket,
  predicate: (msg: T) => boolean,
  timeoutMs = 5000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS message`));
    }, timeoutMs);

    const handler = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString()) as T;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', handler);
          resolve(parsed);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.on('message', handler);
  });
}

async function setupCall(
  wsRelayUrl: string,
  callSid: string,
  scenarioId = 'hazmat-ammonia-p0',
  locale = 'en-US'
): Promise<WebSocket> {
  const ws = await openWs(wsRelayUrl);
  ws.send(
    JSON.stringify({
      type: 'setup',
      callSid,
      customParameters: { scenarioId, locale }
    })
  );
  await waitForMessage<{ type: string; last?: boolean }>(
    ws,
    (m) => m.type === 'text' && m.last === true
  );
  return ws;
}

describe('RailGuard Voice Live Loopback HTTP + WebSocket Integration', () => {
  let instance: RailGuardServerInstance;
  let baseUrl: string;
  let wsRelayUrl: string;
  let wsOpsUrl: string;

  beforeAll(async () => {
    instance = createRailGuardServer({
      port: 0,
      tokenDelayMs: 26,
      chiefDispatcherPhone: '+13145550100',
      twilioPhoneNumber: '+13145550199'
    });
    const started = await instance.start();
    baseUrl = started.baseUrl;
    wsRelayUrl = started.wsRelayUrl;
    wsOpsUrl = started.wsOpsUrl;
  });

  afterAll(async () => {
    await instance.close();
  });

  it('1. GET /health returns ok status, uptime, and WS endpoints', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('railguard-voice');
    expect(body.wsEndpoints).toEqual(['/ws/conversation-relay', '/ws/ops-feed']);
  });

  it('2. GET /twiml returns valid ConversationRelay XML with en-US, vi-VN, and es-US', async () => {
    const res = await fetch(`${baseUrl}/twiml?locale=en-US&scenario=hazmat-ammonia-p0`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    const xml = await res.text();
    expect(xml).toContain('<ConversationRelay');
    expect(xml).toContain('/ws/conversation-relay');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="true"');
    expect(xml).toContain('code="en-US"');
    expect(xml).toContain('code="vi-VN"');
    expect(xml).toContain('code="es-US"');
  });

  it('3. POST /twiml accepts form-encoded Twilio webhook fields for vi-VN crossing', async () => {
    const res = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ locale: 'vi-VN', crossing: 'DOT #742-905-A' }).toString()
    });
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('language="vi-VN"');
    expect(xml).toContain('DOT #742-905-A');
  });

  it('4. POST /api/outbound-call rejects missing `to` phone number with HTTP 400', async () => {
    const res = await fetch(`${baseUrl}/api/outbound-call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(res.status).toBe(400);
  });

  it('5. POST /api/outbound-call returns safe dry-run preview when credentials are absent', async () => {
    const res = await fetch(`${baseUrl}/api/outbound-call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: '+13145550188', scenario: 'stalled-lowboy-p1', locale: 'en-US' })
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { mode: string; preview: { to: string; url: string } };
    expect(data.mode).toBe('dry-run');
    expect(data.preview.to).toBe('+13145550188');
    expect(data.preview.url).toContain('/twiml');
  });

  it('6. GET /api/handoff/:callSid returns HTTP 404 for nonexistent call SID', async () => {
    const res = await fetch(`${baseUrl}/api/handoff/CA_UNKNOWN_404`);
    expect(res.status).toBe(404);
  });

  it('7. WS /ws/conversation-relay setup streams multi-token greeting ending with last=true', async () => {
    const ws = await openWs(wsRelayUrl);
    const frames: Array<{ type: string; token?: string; last?: boolean }> = [];
    ws.on('message', (raw) => frames.push(JSON.parse(raw.toString())));

    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_INT_07',
        customParameters: { scenarioId: 'hazmat-ammonia-p0', locale: 'en-US' }
      })
    );

    await waitForMessage<{ type: string; last?: boolean }>(
      ws,
      (m) => m.type === 'text' && m.last === true
    );
    ws.close();

    const textFrames = frames.filter((f) => f.type === 'text');
    expect(textFrames.length).toBeGreaterThan(4);
    expect(textFrames.map((f) => f.token).join('')).toContain('DOT #742-918-K');
  });

  it('8. WS /ws/conversation-relay prompt classifies P0 UN 1005 hazmat release and computes braking', async () => {
    const ws = await setupCall(wsRelayUrl, 'CA_INT_08', 'hazmat-ammonia-p0', 'en-US');
    const tokens: string[] = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as { type: string; token?: string };
      if (m.type === 'text' && m.token) tokens.push(m.token);
    });

    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[0].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );

    await waitForMessage<{ type: string; last?: boolean }>(
      ws,
      (m) => m.type === 'text' && m.last === true
    );
    ws.close();

    const speech = tokens.join('');
    expect(speech).toContain('UN 1005');
    expect(speech).toContain('1600 feet');
    expect(instance.getState('CA_INT_08')?.tier).toBe('P0_HAZMAT_LEAK_PTC_STOP');
  });

  it('9. WS /ws/conversation-relay interrupt aborts live stream mid-sentence via AbortController', async () => {
    const ws = await setupCall(wsRelayUrl, 'CA_INT_09', 'hazmat-ammonia-p0', 'en-US');
    const promptTokens: Array<{ type: string; token?: string; last?: boolean }> = [];
    let interrupted = false;

    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as { type: string; token?: string; last?: boolean };
      if (m.type === 'text') {
        promptTokens.push(m);
        if (!interrupted && promptTokens.length === 3) {
          interrupted = true;
          ws.send(
            JSON.stringify({
              type: 'interrupt',
              utteranceUntilInterrupt: promptTokens.map((t) => t.token).join('').trim(),
              durationUntilInterruptMs: 280
            })
          );
        }
      }
    });

    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[0].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );

    await new Promise((r) => setTimeout(r, 260));
    ws.close();

    expect(interrupted).toBe(true);
    expect(promptTokens.some((t) => t.last === true)).toBe(false);
    expect(promptTokens.length).toBeLessThan(8);
    expect(instance.getState('CA_INT_09')?.status).toBe('INTERRUPTED');
    expect(instance.getState('CA_INT_09')?.bargeInCount).toBe(1);
  });

  it('10. WS /ws/ops-feed broadcasts real-time barge_in and wire_frame events', async () => {
    const opsWs = await openWs(wsOpsUrl);
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_10', 'hazmat-ammonia-p0', 'en-US');

    const wirePromise = waitForMessage<{ event: string; callSid?: string; frame?: { type: string } }>(
      opsWs,
      (m) => m.event === 'wire_frame' && m.callSid === 'CA_INT_10' && m.frame?.type === 'prompt'
    );
    const bargePromise = waitForMessage<{ event: string; callSid?: string; bargeInLatencyMs?: number }>(
      opsWs,
      (m) => m.event === 'barge_in' && m.callSid === 'CA_INT_10'
    );

    let tokenCount = 0;
    relayWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as { type: string };
      if (m.type === 'text') {
        tokenCount += 1;
        if (tokenCount === 2) {
          relayWs.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Priority P0' }));
        }
      }
    });

    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[0].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );

    const wireEv = await wirePromise;
    const bargeEv = await bargePromise;

    expect(wireEv.frame?.type).toBe('prompt');
    expect(bargeEv.bargeInLatencyMs).toBeGreaterThanOrEqual(1);

    relayWs.close();
    opsWs.close();
  });

  it('11. DTMF 1 triggers PTC emergency-brake lockout and stops consist short of crossing', async () => {
    const opsWs = await openWs(wsOpsUrl);
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_11', 'hazmat-ammonia-p0', 'en-US');

    const lockPromise = waitForMessage<{ event: string; state?: { ptcLockoutIssued: boolean } }>(
      opsWs,
      (m) => m.event === 'state_snapshot' && m.state?.ptcLockoutIssued === true
    );
    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    await lockPromise;

    const st = instance.getState('CA_INT_11')!;
    expect(st.ptcAspect).toBe('EMERGENCY_RED_LOCKOUT');
    expect(st.train.speedMph).toBe(0);
    expect(st.braking.outcome).toBe('HOLDING_STOPPED');

    relayWs.close();
    opsWs.close();
  });

  it('12. DTMF 2 activates ERG downwind plume perimeter with 1,600 ft NE cone', async () => {
    const opsWs = await openWs(wsOpsUrl);
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_12', 'hazmat-ammonia-p0', 'en-US');

    const plumePromise = waitForMessage<{ event: string; state?: { plume: { active: boolean } } }>(
      opsWs,
      (m) => m.event === 'state_snapshot' && m.state?.plume?.active === true
    );
    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '2' }));
    await plumePromise;

    const st = instance.getState('CA_INT_12')!;
    expect(st.plume.active).toBe(true);
    expect(st.plume.downwindDistanceFt).toBe(1600);
    expect(st.plume.windDirectionLabel).toBe('NE');

    relayWs.close();
    opsWs.close();
  });

  it('13. DTMF 3 dispatches Hazmat & Track Inspector crew HZ-04 / TI-19', async () => {
    const opsWs = await openWs(wsOpsUrl);
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_13', 'hazmat-ammonia-p0', 'en-US');

    const crewPromise = waitForMessage<{ event: string; state?: { crewDispatched: boolean } }>(
      opsWs,
      (m) => m.event === 'state_snapshot' && m.state?.crewDispatched === true
    );
    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '3' }));
    await crewPromise;

    const st = instance.getState('CA_INT_13')!;
    expect(st.crewDispatched).toBe(true);
    expect(st.crewUnitId).toBe('HZ-04 / TI-19');
    expect(st.crewEtaMin).toBe(6);

    relayWs.close();
    opsWs.close();
  });

  it('14. DTMF 9 emits ConversationRelay end frame with redacted FRA handoffData', async () => {
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_14', 'hazmat-ammonia-p0', 'en-US');

    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[0].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );
    await waitForMessage<{ type: string }>(relayWs, (m) => m.type === 'text');

    const endPromise = waitForMessage<{ type: string; handoffData: string }>(
      relayWs,
      (m) => m.type === 'end'
    );
    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '9' }));
    const endFrame = await endPromise;

    const handoff = JSON.parse(endFrame.handoffData) as {
      callSid: string;
      redactionHash: string;
      redactedTranscript: string;
      redactionCount: number;
    };
    expect(handoff.callSid).toBe('CA_INT_14');
    expect(handoff.redactionHash).toMatch(/^[0-9a-f]{16}$/);
    expect(handoff.redactionCount).toBe(4);
    expect(handoff.redactedTranscript).not.toContain('WB-8841209');
    expect(handoff.redactedTranscript).not.toContain('CN-44918');
    expect(handoff.redactedTranscript).not.toContain('314-555-0194');
    expect(handoff.redactedTranscript).not.toContain('UTLX 648219');

    relayWs.close();
  });

  it('15. GET /api/handoff/:callSid returns exact persisted redacted packet from DTMF 9', async () => {
    const res = await fetch(`${baseUrl}/api/handoff/CA_INT_14`);
    expect(res.status).toBe(200);
    const packet = (await res.json()) as {
      callSid: string;
      redactionHash: string;
      redactedTranscript: string;
      dotCrossingId: string;
    };
    expect(packet.callSid).toBe('CA_INT_14');
    expect(packet.dotCrossingId).toBe('DOT #742-918-K');
    expect(packet.redactionHash).toMatch(/^[0-9a-f]{16}$/);
    expect(packet.redactedTranscript).toContain('[REDACTED_WAYBILL]');
    expect(packet.redactedTranscript).toContain('[REDACTED_CONDUCTOR_ID]');
  });

  it('16. POST /handoff returns <Dial><Number> TwiML with redacted FRA hash', async () => {
    const res = await fetch(`${baseUrl}/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid: 'CA_INT_14' }).toString()
    });
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('<Dial callerId="+13145550199"');
    expect(xml).toContain('<Number>+13145550100</Number>');
    expect(xml).toContain(instance.getHandoff('CA_INT_14')!.redactionHash);
  });

  it('17. GET /api/calls enumerates active and transferred rail emergency sessions', async () => {
    const res = await fetch(`${baseUrl}/api/calls`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      count: number;
      calls: Array<{ callSid: string; hasHandoff: boolean }>;
    };
    expect(body.count).toBeGreaterThanOrEqual(5);
    const transferred = body.calls.find((c) => c.callSid === 'CA_INT_14');
    expect(transferred?.hasHandoff).toBe(true);
  });

  it('18. WS /ws/conversation-relay emits language switch frame when caller speaks vi-VN', async () => {
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_18', 'chlorine-night-p0', 'en-US');

    const langPromise = waitForMessage<{ type: string; ttsLanguage: string }>(
      relayWs,
      (m) => m.type === 'language'
    );
    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[3].callerPrompts['vi-VN'],
        lang: 'vi-VN'
      })
    );

    const langFrame = await langPromise;
    expect(langFrame.ttsLanguage).toBe('vi-VN');

    await waitForMessage<{ type: string; last?: boolean }>(
      relayWs,
      (m) => m.type === 'text' && m.last === true
    );
    expect(instance.getState('CA_INT_18')?.plume.unNumber).toBe('UN 1017');
    expect(instance.getState('CA_INT_18')?.plume.downwindDistanceFt).toBe(5300);

    relayWs.close();
  });

  it('19. WS /ws/conversation-relay handles P1 stalled semi truck and scrubs plate + caller name', async () => {
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_19', 'stalled-lowboy-p1', 'en-US');
    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[1].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );
    await waitForMessage<{ type: string; last?: boolean }>(
      relayWs,
      (m) => m.type === 'text' && m.last === true
    );

    const res = await fetch(`${baseUrl}/api/handoff/CA_INT_19`);
    const pkt = (await res.json()) as {
      tier: string;
      redactedTranscript: string;
      redactionCount: number;
    };
    expect(pkt.tier).toBe('P1_STALLED_VEHICLE_ON_TRACKS');
    expect(pkt.redactedTranscript).not.toContain('Carlos Mendez');
    expect(pkt.redactedTranscript).not.toContain('IL-TRK-9021');
    expect(pkt.redactedTranscript).not.toContain('618-555-0147');
    expect(pkt.redactionCount).toBe(3);

    relayWs.close();
  });

  it('20. WS /ws/conversation-relay handles P2 gate malfunction with RESTRICTING_15MPH aspect', async () => {
    const relayWs = await setupCall(wsRelayUrl, 'CA_INT_20', 'gate-malfunction-p2', 'en-US');
    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: RAIL_SCENARIOS[2].callerPrompts['en-US'],
        lang: 'en-US'
      })
    );
    await waitForMessage<{ type: string; last?: boolean }>(
      relayWs,
      (m) => m.type === 'text' && m.last === true
    );

    const st = instance.getState('CA_INT_20')!;
    expect(st.tier).toBe('P2_SIGNAL_GATE_MALFUNCTION');
    expect(st.ptcAspect).toBe('RESTRICTING_15MPH');
    expect(st.crossing.dotCrossingId).toBe('DOT #742-934-M');

    relayWs.close();
  });
});

describe('Twilio HMAC-SHA1 Webhook Signature Enforcement', () => {
  let secureServer: RailGuardServerInstance;
  let secureBaseUrl: string;
  const secret = 'railguard_hmac_test_secret_2026';

  beforeAll(async () => {
    secureServer = createRailGuardServer({
      port: 0,
      twilioAuthToken: secret,
      enforceTwilioSignature: true
    });
    const started = await secureServer.start();
    secureBaseUrl = started.baseUrl;
  });

  afterAll(async () => {
    await secureServer.close();
  });

  it('21. rejects POST /twiml without X-Twilio-Signature with HTTP 403', async () => {
    const res = await fetch(`${secureBaseUrl}/twiml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid: 'CA_UNSIGNED' }).toString()
    });
    expect(res.status).toBe(403);
  });

  it('22. accepts POST /twiml signed with valid HMAC-SHA1 X-Twilio-Signature', async () => {
    const params = { CallSid: 'CA_SIGNED_OK', From: '+13145550177' };
    const fullUrl = `${secureBaseUrl}/twiml`;
    const signature = computeTwilioSignature(secret, fullUrl, params);

    const res = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature
      },
      body: new URLSearchParams(params).toString()
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<ConversationRelay');
  });
});
