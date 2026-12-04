export type RailLocale = 'en-US' | 'vi-VN' | 'es-US';

export type IncidentTier =
  | 'P0_HAZMAT_LEAK_PTC_STOP'
  | 'P1_STALLED_VEHICLE_ON_TRACKS'
  | 'P2_SIGNAL_GATE_MALFUNCTION'
  | 'P3_TRESPASSER_OR_DEBRIS';

export type PtcSignalAspect =
  | 'CLEAR'
  | 'RESTRICTING_15MPH'
  | 'EMERGENCY_RED_LOCKOUT';

export type BrakingOutcome =
  | 'STOPPED_SHORT'
  | 'IMPACT_RISK'
  | 'HOLDING_STOPPED';

export type DtmfDigit = '1' | '2' | '3' | '9';

export interface ErgChemicalEntry {
  unNumber: string;
  guideNumber: string;
  name: string;
  hazardClass: string;
  initialIsolationFt: number;
  downwindDayFt: number;
  downwindNightFt: number;
  vaporCloudRisk: string;
  ppeLevel: string;
}

export interface CrossingRecord {
  dotCrossingId: string;
  subdivision: string;
  milepost: number;
  streetName: string;
  countyState: string;
  tracks: number;
  gateStatus: 'NORMAL' | 'STUCK_UPRIGHT' | 'LOWERED_PROTECTED' | 'DAMAGED';
  maxAuthorizedSpeedMph: number;
}

export interface TrainConsist {
  trainId: string;
  symbol: string;
  leadLocomotive: string;
  direction: 'EASTBOUND' | 'WESTBOUND';
  currentMilepost: number;
  speedMph: number;
  initialSpeedMph: number;
  grossTons: number;
  lengthFeet: number;
  gradePercent: number;
  hazmatCars: number;
  brakingApplied: boolean;
  ptcLockedOut: boolean;
}

export interface BrakingCalculation {
  speedFps: number;
  baseDecelFps2: number;
  tonnageFactor: number;
  gradeEffectFps2: number;
  effectiveDecelFps2: number;
  reactionDistanceFt: number;
  brakingDistanceFt: number;
  totalStoppingDistanceFt: number;
  distanceToCrossingFt: number;
  stoppingMarginFt: number;
  projectedStopMilepost: number;
  outcome: BrakingOutcome;
}

export interface PlumeGeometry {
  active: boolean;
  unNumber: string | null;
  chemicalName: string | null;
  guideNumber: string | null;
  hazardClass: string | null;
  isolationRadiusFt: number;
  downwindDistanceFt: number;
  windBearingDeg: number;
  windDirectionLabel: string;
  windSpeedMph: number;
  isNight: boolean;
  wedgeHalfAngleDeg: number;
  affectedZones: string[];
}

export interface TranscriptEntry {
  id: string;
  role: 'caller' | 'dispatcher' | 'system';
  text: string;
  timestamp: string;
  locale: RailLocale;
  interrupted?: boolean;
  interruptedAtToken?: number;
  bargeInLatencyMs?: number;
  dtmfDigit?: DtmfDigit;
}

export interface WireFrameRecord {
  id: string;
  direction: 'inbound' | 'outbound';
  channel: 'conversation-relay' | 'ops-feed';
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface RedactedHandoffPacket {
  callSid: string;
  generatedAt: string;
  locale: RailLocale;
  tier: IncidentTier;
  dotCrossingId: string;
  subdivision: string;
  milepost: number;
  streetName: string;
  trainId: string;
  ptcAspect: PtcSignalAspect;
  ptcLockoutIssued: boolean;
  ergPlumeActive: boolean;
  unNumber: string | null;
  ergGuideNumber: string | null;
  downwindEvacFt: number;
  crewDispatched: boolean;
  crewUnitId: string | null;
  stoppingDistanceFt: number;
  distanceToCrossingFt: number;
  stoppingMarginFt: number;
  brakingOutcome: BrakingOutcome;
  bargeInCount: number;
  lastBargeInLatencyMs: number | null;
  redactedSummary: string;
  redactedTranscript: string;
  redactionCount: number;
  redactionCategories: string[];
  redactionHash: string;
}

export interface RailDispatchState {
  callSid: string;
  scenarioId: string;
  locale: RailLocale;
  status: 'IDLE' | 'CONNECTED' | 'STREAMING' | 'INTERRUPTED' | 'TRANSFERRED';
  tier: IncidentTier;
  crossing: CrossingRecord;
  train: TrainConsist;
  braking: BrakingCalculation;
  ptcAspect: PtcSignalAspect;
  ptcLockoutIssued: boolean;
  plume: PlumeGeometry;
  crewDispatched: boolean;
  crewUnitId: string | null;
  crewEtaMin: number | null;
  bargeInCount: number;
  lastBargeInLatencyMs: number | null;
  activeSpeechText: string;
  activeSpeechTokens: number;
  transcript: TranscriptEntry[];
  wireFrames: WireFrameRecord[];
  handoff: RedactedHandoffPacket | null;
  updatedAt: string;
}

/* Twilio ConversationRelay Inbound Frames */
export interface RelaySetupMessage {
  type: 'setup';
  callSid: string;
  sessionId?: string;
  from?: string;
  to?: string;
  customParameters?: Record<string, string>;
}

export interface RelayPromptMessage {
  type: 'prompt';
  voicePrompt: string;
  lang?: RailLocale;
  last?: boolean;
}

export interface RelayInterruptMessage {
  type: 'interrupt';
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs?: number;
}

export interface RelayDtmfMessage {
  type: 'dtmf';
  digit: string;
}

export interface RelayErrorMessage {
  type: 'error';
  description: string;
}

export type InboundRelayMessage =
  | RelaySetupMessage
  | RelayPromptMessage
  | RelayInterruptMessage
  | RelayDtmfMessage
  | RelayErrorMessage;

/* Twilio ConversationRelay Outbound Frames */
export interface RelayTextMessage {
  type: 'text';
  token: string;
  last: boolean;
  interruptible?: boolean;
  lang?: RailLocale;
}

export interface RelayLanguageMessage {
  type: 'language';
  ttsLanguage: RailLocale;
  transcriptionLanguage: RailLocale;
}

export interface RelayEndMessage {
  type: 'end';
  handoffData: string;
}

export type OutboundRelayMessage =
  | RelayTextMessage
  | RelayLanguageMessage
  | RelayEndMessage;
