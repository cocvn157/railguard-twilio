import crypto from 'node:crypto';
import type { RailLocale } from '../shared/protocol.js';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface ConversationRelayTwimlOptions {
  wsUrl: string;
  handoffActionUrl: string;
  locale?: RailLocale;
  welcomeGreeting?: string;
  crossingId?: string;
  scenarioId?: string;
}

export function buildConversationRelayTwiml(options: ConversationRelayTwimlOptions): string {
  const locale: RailLocale = options.locale ?? 'en-US';
  const greeting =
    options.welcomeGreeting ??
    'RailGuard emergency rail dispatch connected. State your DOT blue sign crossing number, track obstruction, or UN hazmat placard, or press 1 for immediate PTC train stop.';
  const crossingId = options.crossingId ?? 'DOT #742-918-K';
  const scenarioId = options.scenarioId ?? 'hazmat-ammonia-p0';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Connect action="${escapeXml(options.handoffActionUrl)}">`,
    `    <ConversationRelay url="${escapeXml(options.wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" dtmfDetection="true" interruptible="true" transcriptionProvider="Deepgram" ttsProvider="ElevenLabs" voice="UgBBYS2sOqTuMpoF3BR0" language="${escapeXml(locale)}">`,
    '      <Language code="en-US" ttsProvider="ElevenLabs" voice="UgBBYS2sOqTuMpoF3BR0" />',
    '      <Language code="vi-VN" ttsProvider="Google" voice="vi-VN-Wavenet-A" />',
    '      <Language code="es-US" ttsProvider="Google" voice="es-US-Wavenet-A" />',
    `      <Parameter name="crossingId" value="${escapeXml(crossingId)}" />`,
    `      <Parameter name="scenarioId" value="${escapeXml(scenarioId)}" />`,
    '    </ConversationRelay>',
    '  </Connect>',
    '</Response>'
  ].join('\n');
}

export interface HandoffDialTwimlOptions {
  chiefDispatcherPhone?: string;
  callerId?: string;
  callSid: string;
  redactionHash?: string;
  crossingId?: string;
}

export function buildHandoffDialTwiml(options: HandoffDialTwimlOptions): string {
  const crossing = options.crossingId ?? 'active crossing';
  const hashPart = options.redactionHash
    ? ` Redacted FRA packet hash ${options.redactionHash}.`
    : '';
  const announcement = `Connecting Chief Rail Dispatcher for ${crossing}.${hashPart}`;

  if (options.chiefDispatcherPhone && options.chiefDispatcherPhone.trim().length > 0) {
    const callerAttr = options.callerId ? ` callerId="${escapeXml(options.callerId)}"` : '';
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      `  <Say language="en-US">${escapeXml(announcement)}</Say>`,
      `  <Dial${callerAttr} timeout="25">`,
      `    <Number>${escapeXml(options.chiefDispatcherPhone.trim())}</Number>`,
      '  </Dial>',
      '</Response>'
    ].join('\n');
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Say language="en-US">${escapeXml(announcement)} Chief Rail Dispatcher bridge logged for call ${escapeXml(options.callSid)}.</Say>`,
    '</Response>'
  ].join('\n');
}

/**
 * Computes Twilio's X-Twilio-Signature HMAC-SHA1 digest over URL + sorted POST parameters.
 */
export function computeTwilioSignature(
  authToken: string,
  fullUrl: string,
  params: Record<string, string | undefined> = {}
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    const val = params[key];
    if (val !== undefined) {
      data += key + val;
    }
  }
  return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function validateTwilioSignature(
  authToken: string,
  signatureHeader: string | undefined,
  fullUrl: string,
  params: Record<string, string | undefined> = {}
): boolean {
  if (!authToken || !signatureHeader) return false;
  const expected = computeTwilioSignature(authToken, fullUrl, params);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
