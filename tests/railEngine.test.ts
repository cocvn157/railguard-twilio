import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { redactRailTranscript, sha256Hex } from '../src/shared/redaction.js';
import {
  applyDtmfSafetyControl,
  bearingToCompass,
  buildDispatcherSpeech,
  buildGreetingSpeech,
  buildRedactedHandoffPacket,
  calculateBrakingPhysics,
  classifyRailIncident,
  computePlumeGeometry,
  createInitialDispatchState,
  extractDotCrossingId,
  extractUnNumber,
  lookupErgChemical,
  parseWindVector,
  tokenizeSpeechForRelay
} from '../src/shared/railEngine.js';
import {
  ERG_DATABASE,
  RAIL_SCENARIOS,
  SUBDIVISION_CROSSINGS,
  getScenarioPreset
} from '../src/shared/railScenarios.js';
import {
  buildConversationRelayTwiml,
  buildHandoffDialTwiml,
  computeTwilioSignature,
  escapeXml,
  validateTwilioSignature
} from '../src/server/twiml.js';

describe('SHA-256 and PII/Waybill Redaction Pipeline', () => {
  it('matches Node crypto SHA-256 on empty string', () => {
    expect(sha256Hex('')).toBe(crypto.createHash('sha256').update('').digest('hex'));
  });

  it('matches Node crypto SHA-256 on ASCII rail telemetry strings', () => {
    const sample = 'DOT #742-918-K|UN 1005|MP 43.2|PTC_LOCKOUT';
    expect(sha256Hex(sample)).toBe(crypto.createHash('sha256').update(sample, 'utf8').digest('hex'));
  });

  it('matches Node crypto SHA-256 on UTF-8 Vietnamese and Spanish transcripts', () => {
    const vi = 'Khẩn cấp tại biển xanh DOT #742-905-A khí Clo UN 1017';
    const es = 'Emergencia en la milla 43.2 — Amoniaco Anhidro';
    expect(sha256Hex(vi)).toBe(crypto.createHash('sha256').update(vi, 'utf8').digest('hex'));
    expect(sha256Hex(es)).toBe(crypto.createHash('sha256').update(es, 'utf8').digest('hex'));
  });

  it('redacts railroad waybill numbers while preserving DOT crossing IDs', () => {
    const res = redactRailTranscript('Crossing DOT #742-918-K waybill WB-8841209 manifest');
    expect(res.redactedText).toContain('DOT #742-918-K');
    expect(res.redactedText).toContain('[REDACTED_WAYBILL]');
    expect(res.redactedText).not.toContain('WB-8841209');
    expect(res.categories).toContain('WAYBILL');
  });

  it('redacts conductor and crew badge IDs', () => {
    const res = redactRailTranscript('Conductor badge CN-44918 and supervisor EMP-61042');
    expect(res.redactedText).not.toContain('CN-44918');
    expect(res.redactedText).not.toContain('EMP-61042');
    expect(res.redactionCount).toBe(2);
    expect(res.categories).toEqual(['CONDUCTOR_ID']);
  });

  it('redacts tank-car reporting marks while keeping public UN hazard placards', () => {
    const res = redactRailTranscript('Car UTLX 648219 and GATX 209412 carrying UN 1005 and UN 1017');
    expect(res.redactedText).toContain('UN 1005');
    expect(res.redactedText).toContain('UN 1017');
    expect(res.redactedText).not.toContain('UTLX 648219');
    expect(res.redactedText).not.toContain('GATX 209412');
    expect(res.categories).toContain('CAR_REPORTING_MARK');
  });

  it('redacts US phone numbers across dashed and parenthesized formats', () => {
    const res = redactRailTranscript('Call 314-555-0194 or (618) 555-0147 or +1-314-555-0166');
    expect(res.redactedText).not.toContain('555-0194');
    expect(res.redactedText).not.toContain('555-0147');
    expect(res.redactedText).not.toContain('555-0166');
    expect(res.redactionCount).toBe(3);
  });

  it('redacts vehicle license plates, emails, and caller names', () => {
    const res = redactRailTranscript(
      'My name is Carlos Mendez, plate IL-TRK-9021, email ops@carrier-example.com'
    );
    expect(res.redactedText).not.toContain('Carlos Mendez');
    expect(res.redactedText).not.toContain('IL-TRK-9021');
    expect(res.redactedText).not.toContain('ops@carrier-example.com');
    expect(res.redactionCount).toBe(3);
  });

  it('produces deterministic 16-hex SHA-256 redactionHash that changes on mutation', () => {
    const a1 = redactRailTranscript('Leak at DOT #742-918-K WB-8841209', 's1');
    const a2 = redactRailTranscript('Leak at DOT #742-918-K WB-8841209', 's1');
    const b = redactRailTranscript('Leak at DOT #742-934-M WB-8841209', 's1');
    expect(a1.redactionHash).toMatch(/^[0-9a-f]{16}$/);
    expect(a1.redactionHash).toBe(a2.redactionHash);
    expect(a1.redactionHash).not.toBe(b.redactionHash);
  });
});

describe('Freight Train Emergency Braking Physics (v^2 / 2a)', () => {
  const baseTrain = RAIL_SCENARIOS[0].train;

  it('computes speedFps, reaction distance, and v^2/(2a) braking distance accurately', () => {
    const calc = calculateBrakingPhysics(baseTrain, 43.2);
    expect(calc.speedFps).toBeCloseTo(54 * 1.4666667, 1);
    expect(calc.reactionDistanceFt).toBe(Math.round(calc.speedFps * 4.2));
    expect(calc.brakingDistanceFt).toBe(
      Math.round((calc.speedFps * calc.speedFps) / (2 * calc.effectiveDecelFps2))
    );
    expect(calc.totalStoppingDistanceFt).toBe(calc.reactionDistanceFt + calc.brakingDistanceFt);
  });

  it('computes exact distanceToCrossingFt and positive STOPPED_SHORT margin', () => {
    const calc = calculateBrakingPhysics(baseTrain, 43.2);
    expect(calc.distanceToCrossingFt).toBe(Math.round((43.2 - 41.8) * 5280));
    expect(calc.stoppingMarginFt).toBe(calc.distanceToCrossingFt - calc.totalStoppingDistanceFt);
    expect(calc.outcome).toBe('STOPPED_SHORT');
  });

  it('lengthens stopping distance on negative downgrade vs level and positive upgrade', () => {
    const down = calculateBrakingPhysics({ ...baseTrain, gradePercent: -0.8 }, 43.2);
    const flat = calculateBrakingPhysics({ ...baseTrain, gradePercent: 0.0 }, 43.2);
    const up = calculateBrakingPhysics({ ...baseTrain, gradePercent: 0.8 }, 43.2);
    expect(down.totalStoppingDistanceFt).toBeGreaterThan(flat.totalStoppingDistanceFt);
    expect(flat.totalStoppingDistanceFt).toBeGreaterThan(up.totalStoppingDistanceFt);
  });

  it('lengthens stopping distance for heavier gross tonnage consists', () => {
    const light = calculateBrakingPhysics({ ...baseTrain, grossTons: 4500 }, 43.2);
    const heavy = calculateBrakingPhysics({ ...baseTrain, grossTons: 14500 }, 43.2);
    expect(heavy.totalStoppingDistanceFt).toBeGreaterThan(light.totalStoppingDistanceFt);
    expect(heavy.tonnageFactor).toBeLessThan(light.tonnageFactor);
  });

  it('scales braking distance quadratically with speed', () => {
    const slow = calculateBrakingPhysics({ ...baseTrain, speedMph: 25 }, 43.2);
    const fast = calculateBrakingPhysics({ ...baseTrain, speedMph: 50 }, 43.2);
    expect(fast.brakingDistanceFt / slow.brakingDistanceFt).toBeCloseTo(4.0, 1);
  });

  it('flags IMPACT_RISK when stopping distance exceeds remaining distance to crossing', () => {
    const near = calculateBrakingPhysics(
      { ...baseTrain, currentMilepost: 42.75, speedMph: 58 },
      43.2
    );
    expect(near.stoppingMarginFt).toBeLessThan(0);
    expect(near.outcome).toBe('IMPACT_RISK');
    expect(near.projectedStopMilepost).toBeGreaterThan(43.2);
  });

  it('handles westbound approach direction milepost projection cleanly', () => {
    const wb = calculateBrakingPhysics(
      { ...baseTrain, direction: 'WESTBOUND', currentMilepost: 44.5, speedMph: 45 },
      43.2
    );
    expect(wb.projectedStopMilepost).toBeLessThan(44.5);
    expect(wb.projectedStopMilepost).toBeGreaterThan(43.2);
    expect(wb.outcome).toBe('STOPPED_SHORT');
  });

  it('returns HOLDING_STOPPED with zero braking distance at 0 mph', () => {
    const stopped = calculateBrakingPhysics(
      { ...baseTrain, speedMph: 0, ptcLockedOut: true, currentMilepost: 42.5 },
      43.2
    );
    expect(stopped.totalStoppingDistanceFt).toBe(0);
    expect(stopped.outcome).toBe('HOLDING_STOPPED');
  });

  it('enforces minimum deceleration safety floor on extreme steep downgrade', () => {
    const steep = calculateBrakingPhysics({ ...baseTrain, gradePercent: -6.0 }, 43.2);
    expect(steep.effectiveDecelFps2).toBe(0.35);
    expect(Number.isFinite(steep.totalStoppingDistanceFt)).toBe(true);
  });
});

describe('ERG Placard Lookup, Wind Vectors, and Plume Geometry', () => {
  const crossing = SUBDIVISION_CROSSINGS['DOT #742-918-K'];

  it('resolves all 5 supported USDOT ERG chemical records', () => {
    expect(Object.keys(ERG_DATABASE).sort()).toEqual(['1005', '1017', '1075', '1203', '1824']);
    expect(lookupErgChemical('UN 1005')?.guideNumber).toBe('125');
    expect(lookupErgChemical('1017')?.name).toBe('Chlorine');
    expect(lookupErgChemical('UN-1203')?.downwindDayFt).toBe(1000);
    expect(lookupErgChemical('1075')?.initialIsolationFt).toBe(330);
    expect(lookupErgChemical('UN 1824')?.hazardClass).toContain('Class 8');
  });

  it('returns null for unrecognized or missing UN numbers', () => {
    expect(lookupErgChemical('UN 9999')).toBeNull();
    expect(lookupErgChemical(null)).toBeNull();
  });

  it('extracts UN codes from explicit placards and multilingual chemical names', () => {
    expect(extractUnNumber('Placard UN 1005 white cloud')).toBe('1005');
    expect(extractUnNumber('NA 1017 toxic gas')).toBe('1017');
    expect(extractUnNumber('Rò rỉ khí Clo tại ga')).toBe('1017');
    expect(extractUnNumber('Fuga de amoniaco anhidro')).toBe('1005');
    expect(extractUnNumber('Propane vapor venting')).toBe('1075');
    expect(extractUnNumber('Empty boxcar derailment')).toBeNull();
  });

  it('extracts and normalizes FRA DOT Blue Sign crossing IDs', () => {
    expect(extractDotCrossingId('Blue sign DOT 742-918-K')).toBe('DOT #742-918-K');
    expect(extractDotCrossingId('DOT#742-934-m')).toBe('DOT #742-934-M');
    expect(extractDotCrossingId('DOT 742905A')).toBe('DOT #742-905-A');
    expect(extractDotCrossingId('Unmarked spur track')).toBeNull();
  });

  it('parses English, Vietnamese, and Spanish compass wind vectors', () => {
    expect(parseWindVector('wind northeast 12 mph')).toEqual({
      bearingDeg: 45,
      directionLabel: 'NE',
      speedMph: 12
    });
    expect(parseWindVector('gió đông nam 10 mph')).toEqual({
      bearingDeg: 135,
      directionLabel: 'SE',
      speedMph: 10
    });
    expect(parseWindVector('viento suroeste 19 mph')).toEqual({
      bearingDeg: 225,
      directionLabel: 'SW',
      speedMph: 19
    });
    expect(bearingToCompass(0)).toBe('N');
    expect(bearingToCompass(315)).toBe('NW');
  });

  it('computes daytime vs nighttime UN 1005 and UN 1017 downwind evacuation distances', () => {
    const ammoniaDay = computePlumeGeometry({
      active: true,
      unNumber: '1005',
      windBearingDeg: 45,
      windSpeedMph: 12,
      isNight: false,
      crossing
    });
    const ammoniaNight = computePlumeGeometry({
      active: true,
      unNumber: '1005',
      windBearingDeg: 45,
      windSpeedMph: 12,
      isNight: true,
      crossing
    });
    const chlorineNight = computePlumeGeometry({
      active: true,
      unNumber: '1017',
      windBearingDeg: 135,
      windSpeedMph: 10,
      isNight: true,
      crossing
    });

    expect(ammoniaDay.downwindDistanceFt).toBe(1600);
    expect(ammoniaNight.downwindDistanceFt).toBe(3200);
    expect(chlorineNight.downwindDistanceFt).toBe(5300);
    expect(chlorineNight.isolationRadiusFt).toBe(200);
  });

  it('applies high-wind expansion multiplier above 15 mph', () => {
    const normal = computePlumeGeometry({
      active: true,
      unNumber: '1005',
      windBearingDeg: 90,
      windSpeedMph: 12,
      isNight: false,
      crossing
    });
    const gusty = computePlumeGeometry({
      active: true,
      unNumber: '1005',
      windBearingDeg: 90,
      windSpeedMph: 22,
      isNight: false,
      crossing
    });
    expect(gusty.downwindDistanceFt).toBeGreaterThan(normal.downwindDistanceFt);
  });

  it('returns inactive zero-distance plume geometry when no hazmat UN placard exists', () => {
    const none = computePlumeGeometry({
      active: false,
      unNumber: null,
      windBearingDeg: 90,
      windSpeedMph: 8,
      isNight: false,
      crossing
    });
    expect(none.active).toBe(false);
    expect(none.downwindDistanceFt).toBe(0);
    expect(none.affectedZones).toEqual([]);
  });
});

describe('Incident Classification, Speech, Scenarios, and DTMF 1/2/3/9 Interlocks', () => {
  it('classifies P0 hazmat tank-car leaks across all three locales', () => {
    expect(
      classifyRailIncident(RAIL_SCENARIOS[0].callerPrompts['en-US'], 'DOT #742-918-K').tier
    ).toBe('P0_HAZMAT_LEAK_PTC_STOP');
    expect(
      classifyRailIncident(RAIL_SCENARIOS[3].callerPrompts['vi-VN'], 'DOT #742-905-A').tier
    ).toBe('P0_HAZMAT_LEAK_PTC_STOP');
    expect(
      classifyRailIncident(RAIL_SCENARIOS[0].callerPrompts['es-US'], 'DOT #742-918-K').tier
    ).toBe('P0_HAZMAT_LEAK_PTC_STOP');
  });

  it('classifies P1 stalled vehicles on tracks', () => {
    const res = classifyRailIncident(RAIL_SCENARIOS[1].callerPrompts['en-US'], 'DOT #742-918-K');
    expect(res.tier).toBe('P1_STALLED_VEHICLE_ON_TRACKS');
    expect(res.requiresImmediatePtcStop).toBe(true);
    expect(res.requiresErgEvacuation).toBe(false);
  });

  it('classifies P2 crossing signal and gate malfunctions', () => {
    const res = classifyRailIncident(RAIL_SCENARIOS[2].callerPrompts['en-US'], 'DOT #742-934-M');
    expect(res.tier).toBe('P2_SIGNAL_GATE_MALFUNCTION');
    expect(res.recommendedAspect).toBe('RESTRICTING_15MPH');
  });

  it('classifies P3 trespasser or track debris reports', () => {
    const res = classifyRailIncident('Fallen timber branches across Track 2 siding', 'DOT #742-905-A');
    expect(res.tier).toBe('P3_TRESPASSER_OR_DEBRIS');
    expect(res.recommendedAspect).toBe('RESTRICTING_15MPH');
  });

  it('resolves scenario presets and falls back cleanly for unknown IDs', () => {
    expect(getScenarioPreset('stalled-lowboy-p1').crossingId).toBe('DOT #742-918-K');
    expect(getScenarioPreset('unknown-scenario').id).toBe(RAIL_SCENARIOS[0].id);
  });

  it('builds localized greeting and incident guidance in en-US, vi-VN, and es-US', () => {
    const en = createInitialDispatchState('CA_EN', 'hazmat-ammonia-p0', 'en-US');
    const vi = createInitialDispatchState('CA_VI', 'chlorine-night-p0', 'vi-VN');
    const es = createInitialDispatchState('CA_ES', 'stalled-lowboy-p1', 'es-US');

    expect(buildGreetingSpeech('en-US', en.crossing)).toContain('RailGuard');
    expect(buildGreetingSpeech('vi-VN', vi.crossing)).toContain('PTC');
    expect(buildGreetingSpeech('es-US', es.crossing)).toContain('RailGuard');
    expect(buildDispatcherSpeech(en)).toContain('UN 1005');
    expect(buildDispatcherSpeech(vi)).toContain('UN 1017');
    expect(buildDispatcherSpeech(es)).toContain('P1');
  });

  it('DTMF 1 engages PTC emergency lockout and halts consist short of crossing', () => {
    const init = createInitialDispatchState('CA_1', 'hazmat-ammonia-p0', 'en-US');
    const out = applyDtmfSafetyControl(init, '1');
    expect(out.shouldEndSession).toBe(false);
    expect(out.state.ptcLockoutIssued).toBe(true);
    expect(out.state.ptcAspect).toBe('EMERGENCY_RED_LOCKOUT');
    expect(out.state.train.speedMph).toBe(0);
    expect(out.state.braking.outcome).toBe('HOLDING_STOPPED');
    expect(out.state.train.currentMilepost).toBeLessThan(out.state.crossing.milepost);
  });

  it('DTMF 1 re-press is idempotent and preserves computed stopping distance', () => {
    const init = createInitialDispatchState('CA_1B', 'hazmat-ammonia-p0', 'en-US');
    const first = applyDtmfSafetyControl(init, '1').state;
    const second = applyDtmfSafetyControl(first, '1').state;
    expect(second.braking.totalStoppingDistanceFt).toBe(first.braking.totalStoppingDistanceFt);
    expect(second.train.currentMilepost).toBe(first.train.currentMilepost);
  });

  it('DTMF 2 activates ERG downwind plume geometry with exact isolation & downwind feet', () => {
    const init = createInitialDispatchState('CA_2', 'hazmat-ammonia-p0', 'en-US');
    const out = applyDtmfSafetyControl(init, '2');
    expect(out.state.plume.active).toBe(true);
    expect(out.state.plume.downwindDistanceFt).toBe(1600);
    expect(out.state.plume.isolationRadiusFt).toBe(100);
  });

  it('DTMF 3 dispatches Hazmat & Track Inspector crew units with ETA', () => {
    const haz = applyDtmfSafetyControl(
      createInitialDispatchState('CA_3A', 'hazmat-ammonia-p0', 'en-US'),
      '3'
    );
    const gate = applyDtmfSafetyControl(
      createInitialDispatchState('CA_3B', 'gate-malfunction-p2', 'en-US'),
      '3'
    );
    expect(haz.state.crewUnitId).toBe('HZ-04 / TI-19');
    expect(haz.state.crewEtaMin).toBe(6);
    expect(gate.state.crewUnitId).toBe('TI-19 Signal & Track');
    expect(gate.state.crewEtaMin).toBe(8);
  });

  it('DTMF 9 transfers call and builds PII/Waybill-redacted FRA handoff packet', () => {
    const state = createInitialDispatchState('CA_9', 'hazmat-ammonia-p0', 'en-US');
    state.transcript.push({
      id: 't1',
      role: 'caller',
      text: RAIL_SCENARIOS[0].callerPrompts['en-US'],
      timestamp: new Date().toISOString(),
      locale: 'en-US'
    });
    const out = applyDtmfSafetyControl(state, '9');
    expect(out.shouldEndSession).toBe(true);
    expect(out.state.status).toBe('TRANSFERRED');
    expect(out.handoffPacket?.redactionHash).toMatch(/^[0-9a-f]{16}$/);
    expect(out.handoffPacket?.redactedTranscript).not.toContain('WB-8841209');
    expect(out.handoffPacket?.redactedTranscript).not.toContain('CN-44918');
    expect(out.handoffPacket?.redactedTranscript).not.toContain('314-555-0194');
    expect(out.handoffPacket?.redactedTranscript).toContain('UN 1005');
  });

  it('tokenizes speech cleanly into 2-word ConversationRelay chunks', () => {
    const chunks = tokenizeSpeechForRelay('Hold eastbound train Q-384 clear of crossing');
    expect(chunks.length).toBe(4);
    expect(chunks.join('')).toBe('Hold eastbound train Q-384 clear of crossing');
  });

  it('buildRedactedHandoffPacket preserves public rail telemetry while scrubbing PII', () => {
    const state = createInitialDispatchState('CA_PKT', 'stalled-lowboy-p1', 'en-US');
    state.transcript.push({
      id: 'c1',
      role: 'caller',
      text: RAIL_SCENARIOS[1].callerPrompts['en-US'],
      timestamp: new Date().toISOString(),
      locale: 'en-US'
    });
    const pkt = buildRedactedHandoffPacket(state);
    expect(pkt.dotCrossingId).toBe('DOT #742-918-K');
    expect(pkt.redactedTranscript).toContain('[REDACTED_PHONE]');
    expect(pkt.redactedTranscript).toContain('[REDACTED_PLATE]');
  });
});

describe('TwiML Builder and Twilio HMAC-SHA1 Security', () => {
  it('escapes XML special characters safely', () => {
    expect(escapeXml(`Track 1 & <2> "main" 'spur'`)).toBe(
      'Track 1 &amp; &lt;2&gt; &quot;main&quot; &apos;spur&apos;'
    );
  });

  it('generates ConversationRelay TwiML with en-US, vi-VN, and es-US Language nodes', () => {
    const xml = buildConversationRelayTwiml({
      wsUrl: 'wss://rail.example.com/ws/conversation-relay',
      handoffActionUrl: 'https://rail.example.com/handoff',
      locale: 'en-US',
      crossingId: 'DOT #742-918-K'
    });
    expect(xml).toContain('<Connect action="https://rail.example.com/handoff">');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="true"');
    expect(xml).toContain('code="en-US"');
    expect(xml).toContain('code="vi-VN"');
    expect(xml).toContain('code="es-US"');
  });

  it('generates Dial TwiML when chief dispatcher number is set and Say fallback when unset', () => {
    const dial = buildHandoffDialTwiml({
      chiefDispatcherPhone: '+13145550100',
      callerId: '+13145550199',
      callSid: 'CA_1',
      redactionHash: '0123456789abcdef',
      crossingId: 'DOT #742-918-K'
    });
    expect(dial).toContain('<Dial callerId="+13145550199"');
    expect(dial).toContain('<Number>+13145550100</Number>');

    const fallback = buildHandoffDialTwiml({
      callSid: 'CA_2',
      crossingId: 'DOT #742-918-K'
    });
    expect(fallback).toContain('<Say language="en-US">');
    expect(fallback).not.toContain('<Dial');
  });

  it('accepts valid Twilio HMAC-SHA1 signature and rejects forged or tampered params', () => {
    const token = 'unit_test_hmac_secret_value';
    const url = 'https://rail.example.com/twiml';
    const params = { CallSid: 'CA900', From: '+13145550101' };
    const sig = computeTwilioSignature(token, url, params);

    expect(validateTwilioSignature(token, sig, url, params)).toBe(true);
    expect(validateTwilioSignature(token, sig, url, { ...params, CallSid: 'CA901' })).toBe(false);
    expect(validateTwilioSignature(token, 'tampered==', url, params)).toBe(false);
    expect(validateTwilioSignature(token, undefined, url, params)).toBe(false);
  });
});
