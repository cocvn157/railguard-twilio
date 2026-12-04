import type {
  BrakingCalculation,
  CrossingRecord,
  DtmfDigit,
  ErgChemicalEntry,
  IncidentTier,
  PlumeGeometry,
  PtcSignalAspect,
  RailDispatchState,
  RailLocale,
  RedactedHandoffPacket,
  TrainConsist
} from './protocol.js';
import { ERG_DATABASE, SUBDIVISION_CROSSINGS, getScenarioPreset } from './railScenarios.js';
import { redactRailTranscript } from './redaction.js';

const FEET_PER_MILE = 5280;
const MPH_TO_FPS = 1.4666667;
const GRAVITY_FPS2 = 32.174;
const BASE_FREIGHT_EMERGENCY_DECEL_FPS2 = 1.45;
const PTC_BRAKE_PIPE_REACTION_SEC = 4.2;

export function lookupErgChemical(unCode: string | null | undefined): ErgChemicalEntry | null {
  if (!unCode) return null;
  const digits = unCode.replace(/[^0-9]/g, '');
  return ERG_DATABASE[digits] ?? null;
}

export function extractUnNumber(text: string): string | null {
  const match = text.match(/\b(?:UN|NA)\s*[#-]?\s*(\d{4})\b/i);
  if (match && ERG_DATABASE[match[1]]) {
    return match[1];
  }
  const lower = text.toLowerCase();
  if (lower.includes('ammonia') || lower.includes('amoniac') || lower.includes('amoniaco')) return '1005';
  if (lower.includes('chlorine') || lower.includes('khí clo') || lower.includes('cloro')) return '1017';
  if (lower.includes('gasoline') || lower.includes('crude') || lower.includes('xăng')) return '1203';
  if (lower.includes('propane') || lower.includes('lpg') || lower.includes('gas hóa lỏng')) return '1075';
  if (lower.includes('sodium hydroxide') || lower.includes('caustic')) return '1824';
  return null;
}

export function extractDotCrossingId(text: string): string | null {
  const match = text.match(/\bDOT\s*#?\s*(\d{3})[-\s]?(\d{3})[-\s]?([A-Z])\b/i);
  if (!match) return null;
  const normalized = `DOT #${match[1]}-${match[2]}-${match[3].toUpperCase()}`;
  return SUBDIVISION_CROSSINGS[normalized] ? normalized : normalized;
}

export function parseWindVector(text: string, fallbackBearingDeg = 45, fallbackSpeedMph = 10): {
  bearingDeg: number;
  directionLabel: string;
  speedMph: number;
} {
  const lower = text.toLowerCase();
  let bearingDeg = fallbackBearingDeg;

  if (/(northeast|đông bắc|noreste|\bne\b)/i.test(lower)) bearingDeg = 45;
  else if (/(southeast|đông nam|sureste|\bse\b)/i.test(lower)) bearingDeg = 135;
  else if (/(southwest|tây nam|suroeste|\bsw\b)/i.test(lower)) bearingDeg = 225;
  else if (/(northwest|tây bắc|noroeste|\bnw\b)/i.test(lower)) bearingDeg = 315;
  else if (/(north|hướng bắc|norte)/i.test(lower)) bearingDeg = 0;
  else if (/(east|hướng đông|este)/i.test(lower)) bearingDeg = 90;
  else if (/(south|hướng nam|sur)/i.test(lower)) bearingDeg = 180;
  else if (/(west|hướng tây|oeste)/i.test(lower)) bearingDeg = 270;

  const speedMatch = text.match(/(\d{1,2})\s*(?:mph|knots|kt)/i);
  const speedMph = speedMatch ? Math.min(60, Math.max(2, Number(speedMatch[1]))) : fallbackSpeedMph;

  return {
    bearingDeg,
    directionLabel: bearingToCompass(bearingDeg),
    speedMph
  };
}

export function bearingToCompass(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(normalized / 45) % 8];
}

/**
 * Deterministic heavy freight emergency braking physics (v^2 / 2a + PTC brake-pipe reaction distance).
 * Accounts for gross trailing tonnage inertia and track grade % (downgrades reduce net deceleration).
 */
export function calculateBrakingPhysics(
  train: TrainConsist,
  crossingMilepost: number
): BrakingCalculation {
  const speedFps = Number((train.speedMph * MPH_TO_FPS).toFixed(2));
  const tonnageFactor = Number(
    (1 / (1 + Math.max(0, train.grossTons - 4000) / 18000)).toFixed(4)
  );
  const gradeEffectFps2 = Number(((train.gradePercent / 100) * GRAVITY_FPS2).toFixed(4));
  const effectiveDecelFps2 = Number(
    Math.max(0.35, BASE_FREIGHT_EMERGENCY_DECEL_FPS2 * tonnageFactor + gradeEffectFps2).toFixed(4)
  );

  const reactionDistanceFt = train.speedMph > 0 ? Math.round(speedFps * PTC_BRAKE_PIPE_REACTION_SEC) : 0;
  const brakingDistanceFt =
    train.speedMph > 0 ? Math.round((speedFps * speedFps) / (2 * effectiveDecelFps2)) : 0;
  const totalStoppingDistanceFt = reactionDistanceFt + brakingDistanceFt;

  const distanceToCrossingFt = Math.round(
    Math.abs(crossingMilepost - train.currentMilepost) * FEET_PER_MILE
  );
  const stoppingMarginFt = distanceToCrossingFt - totalStoppingDistanceFt;

  const directionSign = train.direction === 'EASTBOUND' ? 1 : -1;
  const projectedStopMilepost = Number(
    (train.currentMilepost + (directionSign * totalStoppingDistanceFt) / FEET_PER_MILE).toFixed(2)
  );

  let outcome: BrakingCalculation['outcome'];
  if (train.speedMph <= 0 || train.ptcLockedOut) {
    outcome = stoppingMarginFt >= 0 ? 'HOLDING_STOPPED' : 'IMPACT_RISK';
  } else if (stoppingMarginFt >= 150) {
    outcome = 'STOPPED_SHORT';
  } else {
    outcome = 'IMPACT_RISK';
  }

  return {
    speedFps,
    baseDecelFps2: BASE_FREIGHT_EMERGENCY_DECEL_FPS2,
    tonnageFactor,
    gradeEffectFps2,
    effectiveDecelFps2,
    reactionDistanceFt,
    brakingDistanceFt,
    totalStoppingDistanceFt,
    distanceToCrossingFt,
    stoppingMarginFt,
    projectedStopMilepost,
    outcome
  };
}

export function computePlumeGeometry(params: {
  active: boolean;
  unNumber: string | null;
  windBearingDeg: number;
  windSpeedMph: number;
  isNight: boolean;
  crossing: CrossingRecord;
}): PlumeGeometry {
  const entry = lookupErgChemical(params.unNumber);
  const dirLabel = bearingToCompass(params.windBearingDeg);

  if (!entry) {
    return {
      active: false,
      unNumber: null,
      chemicalName: null,
      guideNumber: null,
      hazardClass: null,
      isolationRadiusFt: 0,
      downwindDistanceFt: 0,
      windBearingDeg: params.windBearingDeg,
      windDirectionLabel: dirLabel,
      windSpeedMph: params.windSpeedMph,
      isNight: params.isNight,
      wedgeHalfAngleDeg: 30,
      affectedZones: []
    };
  }

  const baseDownwind = params.isNight ? entry.downwindNightFt : entry.downwindDayFt;
  const windMultiplier = params.windSpeedMph > 15 ? 1.15 : 1.0;
  const downwindDistanceFt = Math.round((baseDownwind * windMultiplier) / 50) * 50;

  const zoneLookup: Record<string, string[]> = {
    N: ['North Yard Intermodal Lead', 'Highway 3 Overpass'],
    NE: ['Riverfront Warehouses East', 'MP 43.5 Siding Spur', 'Terminal Staging Lot'],
    E: ['Eastbound Mainline Track 1-2', 'Cedar Mill Approach'],
    SE: ['Canal Wharf Distribution Sheds', 'Barge Slip Access Rd', 'South Retention Basin'],
    S: ['South Industrial Park', 'Drainage Culvert Corridor'],
    SW: ['Westbound Signal Bungalow', 'Rail Crew Parking Lot'],
    W: ['MP 42.8 Switching Lead', 'Subdivision Substation'],
    NW: ['North Freight Apron', 'Grain Elevator Siding']
  };

  return {
    active: params.active,
    unNumber: entry.unNumber,
    chemicalName: entry.name,
    guideNumber: entry.guideNumber,
    hazardClass: entry.hazardClass,
    isolationRadiusFt: entry.initialIsolationFt,
    downwindDistanceFt,
    windBearingDeg: params.windBearingDeg,
    windDirectionLabel: dirLabel,
    windSpeedMph: params.windSpeedMph,
    isNight: params.isNight,
    wedgeHalfAngleDeg: 30,
    affectedZones: [
      `${params.crossing.streetName} (${params.crossing.dotCrossingId})`,
      ...(zoneLookup[dirLabel] ?? ['Adjacent Subdivision Right-of-Way'])
    ]
  };
}

export interface IncidentClassification {
  tier: IncidentTier;
  unNumber: string | null;
  dotCrossingId: string | null;
  recommendedAspect: PtcSignalAspect;
  requiresImmediatePtcStop: boolean;
  requiresErgEvacuation: boolean;
  windBearingDeg: number;
  windSpeedMph: number;
}

export function classifyRailIncident(
  promptText: string,
  fallbackCrossingId: string,
  fallbackWindBearing = 45,
  fallbackWindSpeed = 10
): IncidentClassification {
  const lower = promptText.toLowerCase();
  const unNumber = extractUnNumber(promptText);
  const dotCrossingId = extractDotCrossingId(promptText) ?? fallbackCrossingId;
  const wind = parseWindVector(promptText, fallbackWindBearing, fallbackWindSpeed);

  const hasHazmatSignal =
    unNumber !== null ||
    /(hazmat|tank car|toa bồn|carro tanque|vapor|leaking|rò rỉ|fuga|ammonia|chlorine|placard|toxic|bleve)/i.test(
      lower
    );

  const hasStalledVehicle =
    /(stalled|stuck on|hung up|high-centered|semi truck|flatbed|lowboy|kẹt gầm|xe đầu kéo|atascado|camión|collision|hit|stranded vehicle|blocking track)/i.test(
      lower
    );

  const hasGateFault =
    /(gate|flasher|signal|malfunction|stuck upright|dark|bell|thanh chắn|đèn nháy|barrera|señal|luces rojas)/i.test(
      lower
    );

  if (hasHazmatSignal) {
    return {
      tier: 'P0_HAZMAT_LEAK_PTC_STOP',
      unNumber: unNumber ?? '1005',
      dotCrossingId,
      recommendedAspect: 'EMERGENCY_RED_LOCKOUT',
      requiresImmediatePtcStop: true,
      requiresErgEvacuation: true,
      windBearingDeg: wind.bearingDeg,
      windSpeedMph: wind.speedMph
    };
  }

  if (hasStalledVehicle) {
    return {
      tier: 'P1_STALLED_VEHICLE_ON_TRACKS',
      unNumber: null,
      dotCrossingId,
      recommendedAspect: 'EMERGENCY_RED_LOCKOUT',
      requiresImmediatePtcStop: true,
      requiresErgEvacuation: false,
      windBearingDeg: wind.bearingDeg,
      windSpeedMph: wind.speedMph
    };
  }

  if (hasGateFault) {
    return {
      tier: 'P2_SIGNAL_GATE_MALFUNCTION',
      unNumber: null,
      dotCrossingId,
      recommendedAspect: 'RESTRICTING_15MPH',
      requiresImmediatePtcStop: false,
      requiresErgEvacuation: false,
      windBearingDeg: wind.bearingDeg,
      windSpeedMph: wind.speedMph
    };
  }

  return {
    tier: 'P3_TRESPASSER_OR_DEBRIS',
    unNumber: null,
    dotCrossingId,
    recommendedAspect: 'RESTRICTING_15MPH',
    requiresImmediatePtcStop: false,
    requiresErgEvacuation: false,
    windBearingDeg: wind.bearingDeg,
    windSpeedMph: wind.speedMph
  };
}

export function buildGreetingSpeech(locale: RailLocale, crossing: CrossingRecord): string {
  if (locale === 'vi-VN') {
    return `Trung tâm điều độ RailGuard đã tiếp nhận đường dây khẩn cấp tại giao lộ ${crossing.dotCrossingId}, cột mốc ${crossing.milepost}. Hãy báo tình trạng đường ray hoặc mã biển hóa chất UN, hoặc nhấn phím 1 để khóa phanh PTC khẩn cấp.`;
  }
  if (locale === 'es-US') {
    return `Despacho ferroviario RailGuard conectado para el cruce ${crossing.dotCrossingId}, milla ${crossing.milepost}. Indique obstrucción de vía o placa UN de materiales peligrosos, o presione 1 para bloqueo PTC de emergencia.`;
  }
  return `RailGuard CTC emergency desk connected for ${crossing.dotCrossingId} at Milepost ${crossing.milepost}. State track obstruction or UN hazmat placard, or press 1 for immediate PTC emergency brake lockout.`;
}

export function buildDispatcherSpeech(state: RailDispatchState): string {
  const { locale, tier, crossing, train, braking, plume } = state;
  const marginAbs = Math.abs(braking.stoppingMarginFt);
  const brakingPhraseEn =
    braking.outcome === 'IMPACT_RISK'
      ? `Train ${train.trainId} at ${train.speedMph} mph requires ${braking.totalStoppingDistanceFt} feet to stop with only ${braking.distanceToCrossingFt} feet to ${crossing.dotCrossingId}, creating an impact risk of ${marginAbs} feet.`
      : `Train ${train.trainId} at ${train.speedMph} mph needs ${braking.totalStoppingDistanceFt} feet to stop against ${braking.distanceToCrossingFt} feet to ${crossing.dotCrossingId}, clearing short by ${marginAbs} feet if PTC lockout fires now.`;

  if (tier === 'P0_HAZMAT_LEAK_PTC_STOP') {
    const chem = plume.chemicalName ?? 'Hazardous Material';
    const un = plume.unNumber ?? 'UN 1005';
    const guide = plume.guideNumber ?? '125';
    if (locale === 'vi-VN') {
      return `Xác nhận sự cố mức P0 rò rỉ ${un} ${chem}, hướng dẫn ERG ${guide} tại ${crossing.dotCrossingId} cột mốc ${crossing.milepost}. Cách ly ban đầu ${plume.isolationRadiusFt} feet và sơ tán xuôi gió ${plume.windDirectionLabel} ${plume.downwindDistanceFt} feet. Đoàn tàu ${train.trainId} tốc độ ${train.speedMph} mph cần ${braking.totalStoppingDistanceFt} feet để dừng. Nhấn 1 để khóa phanh PTC ngay, nhấn 2 để kích hoạt vùng sơ tán ERG, hoặc nhấn 9 để chuyển Điều độ trưởng.`;
    }
    if (locale === 'es-US') {
      return `Confirmado incidente nivel P0 por fuga de ${un} ${chem}, guía ERG ${guide} en ${crossing.dotCrossingId} milla ${crossing.milepost}. Aislamiento inicial ${plume.isolationRadiusFt} pies y evacuación sotavento ${plume.windDirectionLabel} de ${plume.downwindDistanceFt} pies. El tren ${train.trainId} a ${train.speedMph} mph requiere ${braking.totalStoppingDistanceFt} pies para detenerse. Presione 1 para bloqueo PTC, 2 para perímetro ERG o 9 para transferir al despachador jefe.`;
    }
    return `Priority P0 hazmat release confirmed: ${un} ${chem}, ERG Guide ${guide} at ${crossing.dotCrossingId}, Milepost ${crossing.milepost}. Enforce ${plume.isolationRadiusFt} feet initial isolation and ${plume.downwindDistanceFt} feet downwind evacuation bearing ${plume.windDirectionLabel}. ${brakingPhraseEn} Press 1 to issue immediate PTC emergency stop, press 2 to broadcast the ERG evacuation cone, press 3 to dispatch Hazmat unit HZ-04, or press 9 to transfer to Chief Rail Dispatcher.`;
  }

  if (tier === 'P1_STALLED_VEHICLE_ON_TRACKS') {
    if (locale === 'vi-VN') {
      return `Xác nhận P1 xe kẹt trên đường ray tại ${crossing.dotCrossingId} cột mốc ${crossing.milepost}. Yêu cầu tất cả người rời xe ít nhất 150 feet theo hướng tàu đang tiến tới. Tàu ${train.trainId} tốc độ ${train.speedMph} mph cần ${braking.totalStoppingDistanceFt} feet so với khoảng cách ${braking.distanceToCrossingFt} feet. Nhấn 1 để kích hoạt dừng khẩn cấp PTC ngay lập tức.`;
    }
    if (locale === 'es-US') {
      return `Confirmado nivel P1 vehículo atascado en ${crossing.dotCrossingId} milla ${crossing.milepost}. Evacue el vehículo al menos 150 pies hacia la dirección del tren que se aproxima. Tren ${train.trainId} a ${train.speedMph} mph necesita ${braking.totalStoppingDistanceFt} pies frente a ${braking.distanceToCrossingFt} pies disponibles. Presione 1 para freno de emergencia PTC.`;
    }
    return `Priority P1 stalled vehicle verified at ${crossing.dotCrossingId}, Milepost ${crossing.milepost}. Evacuate all occupants immediately and walk at a 45-degree angle toward the approaching train. ${brakingPhraseEn} Press 1 for immediate PTC emergency brake lockout, press 3 for Track Inspector dispatch, or press 9 for Chief Rail Dispatcher transfer.`;
  }

  if (tier === 'P2_SIGNAL_GATE_MALFUNCTION') {
    if (locale === 'vi-VN') {
      return `Xác nhận P2 lỗi thanh chắn và đèn tín hiệu tại ${crossing.dotCrossingId}. Áp dụng lệnh tốc độ hạn chế 15 mph kèm cảnh giới cờ cho đoàn tàu ${train.trainId}. Nhấn 3 để điều kỹ thuật viên tín hiệu hoặc nhấn 9 để chuyển Điều độ trưởng.`;
    }
    if (locale === 'es-US') {
      return `Confirmado nivel P2 falla de barreras en ${crossing.dotCrossingId}. Emitiendo orden restrictiva de 15 mph con protección de bandera al tren ${train.trainId}. Presione 3 para técnico de señales o 9 para el despachador jefe.`;
    }
    return `Priority P2 active warning malfunction logged at ${crossing.dotCrossingId}, Milepost ${crossing.milepost}. Placing Restricting 15 mph stop-and-flag order on ${train.trainId}. Press 1 to escalate to full PTC stop, press 3 to dispatch Signal Maintainer unit TI-19, or press 9 to transfer to Chief Rail Dispatcher.`;
  }

  return `Priority P3 track obstruction logged at ${crossing.dotCrossingId}, Milepost ${crossing.milepost}. Restricting 15 mph bulletin queued for ${train.trainId}. Press 3 to dispatch Track Inspector TI-19 or press 9 to transfer to Chief Rail Dispatcher.`;
}

export function buildRedactedHandoffPacket(state: RailDispatchState): RedactedHandoffPacket {
  const transcriptText = state.transcript
    .map((entry) => `[${entry.role.toUpperCase()}] ${entry.text}`)
    .join('\n');

  const summaryRaw =
    `Crossing ${state.crossing.dotCrossingId} (MP ${state.crossing.milepost}, ${state.crossing.streetName}) | ` +
    `Tier ${state.tier} | Train ${state.train.trainId} (${state.train.speedMph} mph, stop ${state.braking.totalStoppingDistanceFt} ft vs ${state.braking.distanceToCrossingFt} ft) | ` +
    `PTC ${state.ptcAspect} | ERG ${state.plume.unNumber ?? 'None'} (${state.plume.downwindDistanceFt} ft ${state.plume.windDirectionLabel}) | ` +
    `Crew ${state.crewUnitId ?? 'Pending'}`;

  const transcriptRedaction = redactRailTranscript(transcriptText, `railguard-${state.callSid}`);
  const summaryRedaction = redactRailTranscript(summaryRaw, `railguard-${state.callSid}`);

  return {
    callSid: state.callSid,
    generatedAt: new Date().toISOString(),
    locale: state.locale,
    tier: state.tier,
    dotCrossingId: state.crossing.dotCrossingId,
    subdivision: state.crossing.subdivision,
    milepost: state.crossing.milepost,
    streetName: state.crossing.streetName,
    trainId: state.train.trainId,
    ptcAspect: state.ptcAspect,
    ptcLockoutIssued: state.ptcLockoutIssued,
    ergPlumeActive: state.plume.active,
    unNumber: state.plume.unNumber,
    ergGuideNumber: state.plume.guideNumber,
    downwindEvacFt: state.plume.downwindDistanceFt,
    crewDispatched: state.crewDispatched,
    crewUnitId: state.crewUnitId,
    stoppingDistanceFt: state.braking.totalStoppingDistanceFt,
    distanceToCrossingFt: state.braking.distanceToCrossingFt,
    stoppingMarginFt: state.braking.stoppingMarginFt,
    brakingOutcome: state.braking.outcome,
    bargeInCount: state.bargeInCount,
    lastBargeInLatencyMs: state.lastBargeInLatencyMs,
    redactedSummary: summaryRedaction.redactedText,
    redactedTranscript: transcriptRedaction.redactedText,
    redactionCount: transcriptRedaction.redactionCount,
    redactionCategories: transcriptRedaction.categories,
    redactionHash: transcriptRedaction.redactionHash
  };
}

export function createInitialDispatchState(
  callSid: string,
  scenarioId = 'hazmat-ammonia-p0',
  localeOverride?: RailLocale
): RailDispatchState {
  const preset = getScenarioPreset(scenarioId);
  const crossing = SUBDIVISION_CROSSINGS[preset.crossingId] ?? SUBDIVISION_CROSSINGS['DOT #742-918-K'];
  const train: TrainConsist = { ...preset.train };
  const braking = calculateBrakingPhysics(train, crossing.milepost);
  const plume = computePlumeGeometry({
    active: false,
    unNumber: preset.defaultUnNumber,
    windBearingDeg: preset.windBearingDeg,
    windSpeedMph: preset.windSpeedMph,
    isNight: preset.isNight,
    crossing
  });

  return {
    callSid,
    scenarioId: preset.id,
    locale: localeOverride ?? preset.defaultLocale,
    status: 'IDLE',
    tier: preset.expectedTier,
    crossing: { ...crossing },
    train,
    braking,
    ptcAspect: preset.expectedTier === 'P2_SIGNAL_GATE_MALFUNCTION' ? 'RESTRICTING_15MPH' : 'CLEAR',
    ptcLockoutIssued: false,
    plume,
    crewDispatched: false,
    crewUnitId: null,
    crewEtaMin: null,
    bargeInCount: 0,
    lastBargeInLatencyMs: null,
    activeSpeechText: '',
    activeSpeechTokens: 0,
    transcript: [],
    wireFrames: [],
    handoff: null,
    updatedAt: new Date().toISOString()
  };
}

export interface DtmfActionOutcome {
  state: RailDispatchState;
  speech: string;
  shouldEndSession: boolean;
  handoffPacket?: RedactedHandoffPacket;
}

export function applyDtmfSafetyControl(
  current: RailDispatchState,
  digit: DtmfDigit
): DtmfActionOutcome {
  const next: RailDispatchState = {
    ...current,
    crossing: { ...current.crossing },
    train: { ...current.train },
    plume: { ...current.plume },
    transcript: [...current.transcript],
    wireFrames: [...current.wireFrames],
    updatedAt: new Date().toISOString()
  };

  if (digit === '1') {
    const alreadyLocked = current.ptcLockoutIssued;
    next.ptcLockoutIssued = true;
    next.ptcAspect = 'EMERGENCY_RED_LOCKOUT';
    next.train.brakingApplied = true;
    next.train.ptcLockedOut = true;

    if (!alreadyLocked) {
      const preStopBraking = calculateBrakingPhysics(
        { ...next.train, ptcLockedOut: false },
        next.crossing.milepost
      );
      const stopMp =
        preStopBraking.stoppingMarginFt >= 0
          ? Math.min(next.crossing.milepost - 0.12, preStopBraking.projectedStopMilepost)
          : Number((next.crossing.milepost - 0.08).toFixed(2));
      next.train.currentMilepost = Number(
        Math.max(next.train.currentMilepost, stopMp).toFixed(2)
      );
      next.train.speedMph = 0;
      const clearanceFt = Math.round(
        Math.abs(next.crossing.milepost - next.train.currentMilepost) * FEET_PER_MILE
      );
      next.braking = {
        ...preStopBraking,
        distanceToCrossingFt: clearanceFt,
        stoppingMarginFt: clearanceFt,
        projectedStopMilepost: next.train.currentMilepost,
        outcome: 'HOLDING_STOPPED'
      };
    }
    next.crossing.gateStatus = 'LOWERED_PROTECTED';

    const speech =
      next.locale === 'vi-VN'
        ? `Đã thực thi phím 1: Khóa phanh khẩn cấp PTC toàn tuyến cho đoàn tàu ${next.train.trainId}. Tàu dừng an toàn tại cột mốc ${next.train.currentMilepost}, cách giao lộ ${next.crossing.dotCrossingId} đúng ${next.braking.distanceToCrossingFt} feet.`
        : next.locale === 'es-US'
          ? `Tecla 1 ejecutada: Bloqueo PTC de freno de emergencia activo para el tren ${next.train.trainId}. Detenido en la milla ${next.train.currentMilepost} a ${next.braking.distanceToCrossingFt} pies del cruce ${next.crossing.dotCrossingId}.`
          : `DTMF 1 executed: Subdivision PTC emergency brake lockout active. Train ${next.train.trainId} held stopped at Milepost ${next.train.currentMilepost}, clear of ${next.crossing.dotCrossingId} by ${next.braking.distanceToCrossingFt} feet.`;

    return { state: next, speech, shouldEndSession: false };
  }

  if (digit === '2') {
    const activeUn = next.plume.unNumber ?? '1005';
    next.plume = computePlumeGeometry({
      active: true,
      unNumber: activeUn,
      windBearingDeg: next.plume.windBearingDeg,
      windSpeedMph: next.plume.windSpeedMph,
      isNight: next.plume.isNight,
      crossing: next.crossing
    });

    const speech =
      next.locale === 'vi-VN'
        ? `Đã thực thi phím 2: Kích hoạt hành lang sơ tán ERG hướng dẫn ${next.plume.guideNumber} cho ${next.plume.unNumber} ${next.plume.chemicalName}. Bán kính cách ly ${next.plume.isolationRadiusFt} feet và vùng xuôi gió ${next.plume.windDirectionLabel} ${next.plume.downwindDistanceFt} feet.`
        : next.locale === 'es-US'
          ? `Tecla 2 ejecutada: Perímetro de evacuación ERG guía ${next.plume.guideNumber} activo para ${next.plume.unNumber} ${next.plume.chemicalName}. Aislamiento ${next.plume.isolationRadiusFt} pies y zona sotavento ${next.plume.windDirectionLabel} de ${next.plume.downwindDistanceFt} pies.`
          : `DTMF 2 executed: ERG Guide ${next.plume.guideNumber} evacuation perimeter active for ${next.plume.unNumber} ${next.plume.chemicalName}. Isolation ${next.plume.isolationRadiusFt} feet, downwind cone ${next.plume.downwindDistanceFt} feet bearing ${next.plume.windDirectionLabel} at ${next.plume.windSpeedMph} mph.`;

    return { state: next, speech, shouldEndSession: false };
  }

  if (digit === '3') {
    next.crewDispatched = true;
    next.crewUnitId =
      next.tier === 'P0_HAZMAT_LEAK_PTC_STOP' ? 'HZ-04 / TI-19' : 'TI-19 Signal & Track';
    next.crewEtaMin = next.tier === 'P0_HAZMAT_LEAK_PTC_STOP' ? 6 : 8;

    const speech =
      next.locale === 'vi-VN'
        ? `Đã thực thi phím 3: Điều động đội ứng cứu ${next.crewUnitId} tới ${next.crossing.dotCrossingId} cột mốc ${next.crossing.milepost}, dự kiến tới trong ${next.crewEtaMin} phút.`
        : next.locale === 'es-US'
          ? `Tecla 3 ejecutada: Unidad ${next.crewUnitId} despachada hacia ${next.crossing.dotCrossingId} milla ${next.crossing.milepost}, llegada estimada en ${next.crewEtaMin} minutos.`
          : `DTMF 3 executed: Unit ${next.crewUnitId} dispatched to ${next.crossing.dotCrossingId} at Milepost ${next.crossing.milepost}, ETA ${next.crewEtaMin} minutes via access road.`;

    return { state: next, speech, shouldEndSession: false };
  }

  // digit === '9' -> Chief Rail Dispatcher Handoff with PII & Waybill redaction
  next.status = 'TRANSFERRED';
  const handoffPacket = buildRedactedHandoffPacket(next);
  next.handoff = handoffPacket;

  const speech =
    next.locale === 'vi-VN'
      ? `Đã thực thi phím 9: Chuyển cuộc gọi tới Điều độ trưởng đường sắt kèm hồ sơ FRA đã ẩn thông tin nhạy cảm, mã băm ${handoffPacket.redactionHash}.`
      : next.locale === 'es-US'
        ? `Tecla 9 ejecutada: Transfiriendo al despachador jefe con expediente FRA redactado, hash ${handoffPacket.redactionHash}.`
        : `DTMF 9 executed: Transferring to Chief Rail Dispatcher with PII and waybill redacted FRA handoff packet, integrity hash ${handoffPacket.redactionHash}.`;

  return { state: next, speech, shouldEndSession: true, handoffPacket };
}

export function tokenizeSpeechForRelay(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const pair = words.slice(i, i + 2).join(' ');
    chunks.push(i + 2 < words.length ? `${pair} ` : pair);
  }
  return chunks.length > 0 ? chunks : [''];
}
