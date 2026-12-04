# RailGuard Voice — Freight Rail Grade-Crossing & Hazmat Emergency Voice AI Dispatcher

**Built for the Twilio Voice AI Hackathon — Track 1: The Voice AI Agent**

![RailGuard Voice CTC Dispatch Console](./demo/screenshot.png)

- **Live Interactive CTC Console (GitHub Pages):** https://cocvn157.github.io/railguard-twilio/
- **HD Demo Video (1280×720 30fps H.264):** https://cdn.jsdelivr.net/gh/cocvn157/railguard-twilio@media/railguard-demo.mp4
- **Source Repository:** https://github.com/cocvn157/railguard-twilio

---

## Overview

When a tractor-trailer stalls on an active freight rail grade crossing or a tank car begins venting hazardous gas at an FRA Emergency Notification System (ENS) Blue Sign crossing, callers have seconds—not minutes—before an approaching 11,400-ton consist arrives or a toxic vapor plume reaches nearby warehouses.

**RailGuard Voice** is an authoritative freight rail emergency voice dispatcher built on **Twilio ConversationRelay**. It answers incoming emergency calls over `POST/GET /twiml`, streams low-latency voice responses over a live bidirectional WebSocket (`WS /ws/conversation-relay`), supports immediate mid-sentence caller barge-in via real `AbortController` stream cancellation, calculates deterministic freight braking physics ($v^2 / 2a$ adjusted for gross tonnage and track grade %) alongside USDOT Emergency Response Guidebook (ERG) downwind evacuation cones, enforces CTC DTMF safety interlocks (`1`, `2`, `3`, `9`), and transfers calls to the Chief Rail Dispatcher with a PII/Waybill/Conductor-ID redacted FRA handoff packet sealed with a 16-hex SHA-256 `redactionHash`.

---

## Architecture

```
PSTN Caller / FRA ENS Blue Sign Hotline
        │
        ▼
  POST/GET /twiml  (HMAC-SHA1 X-Twilio-Signature verified)
        │  <Connect action="/handoff">
        │    <ConversationRelay url="wss://.../ws/conversation-relay"
        │      dtmfDetection="true" interruptible="true">
        │      <Language code="en-US" | "vi-VN" | "es-US" />
        ▼
  WS /ws/conversation-relay  (Node.js + Express + ws)
        ├── setup      → Bind callSid, load FRA crossing & consist state, stream greeting
        ├── prompt     → Classify P0–P3 tier, compute v²/2a braking & ERG plume, stream tokens
        ├── interrupt  → Real AbortController.abort() mid-sentence TTS cancellation
        └── dtmf       → 1: PTC Stop | 2: ERG Plume | 3: Hazmat Crew | 9: Redacted Handoff (type:"end")
        │
        ├──▶ WS /ws/ops-feed       → Real-time CTC SVG Schematic, Wire Frames & Barge-In Telemetry
        ├──▶ POST /handoff         → <Dial> Chief Rail Dispatcher with FRA redactionHash
        └──▶ GET /api/handoff/:sid → Persisted PII/Waybill-redacted JSON handoff packet
```

---

## Key Capabilities

### 1. Deterministic Incident Classification (4 Rail Tiers)
| Tier | Trigger | Recommended CTC Signal Aspect |
|---|---|---|
| `P0_HAZMAT_LEAK_PTC_STOP` | UN/NA hazmat placard (`UN 1005` Ammonia, `UN 1017` Chlorine, `UN 1203` Gasoline, `UN 1075` LPG, `UN 1824` Caustic) or vapor leak | `EMERGENCY_RED_LOCKOUT` + ERG downwind plume |
| `P1_STALLED_VEHICLE_ON_TRACKS` | High-centered lowboy, stalled semi-truck, or stranded vehicle on crossing | `EMERGENCY_RED_LOCKOUT` + 45° evacuation order |
| `P2_SIGNAL_GATE_MALFUNCTION` | Crossing gates stuck upright, dark flashers, or bell fault | `RESTRICTING_15MPH` stop-and-flag order |
| `P3_TRESPASSER_OR_DEBRIS` | Track debris, downed timber, or right-of-way obstruction | `RESTRICTING_15MPH` + Track Inspector |

### 2. Heavy Freight Emergency Braking Physics ($v^2 / 2a$)
- Accounts for initial speed (`mph` → `ft/s`), PTC brake-pipe propagation reaction time (`4.2 s`), trailing gross tonnage inertia factor, and track grade `%` (e.g. `-0.6%` downgrade reduces effective deceleration).
- Continuously projects `totalStoppingDistanceFt`, `projectedStopMilepost`, and `stoppingMarginFt` against `distanceToCrossingFt`, classifying every approach as `STOPPED_SHORT`, `IMPACT_RISK`, or `HOLDING_STOPPED`.

### 3. USDOT ERG Placard & Downwind Plume Geometry
- Built-in ERG lookup for `UN 1005` (Guide 125, `100 ft` isolation / `1,600 ft` day / `3,200 ft` night), `UN 1017` (Guide 124, `200 ft` / `2,100 ft` day / `5,300 ft` night), `UN 1203` (Guide 128), `UN 1075` (Guide 115), and `UN 1824` (Guide 154).
- Parses multilingual compass wind vectors (`en-US`, `vi-VN`, `es-US`) and plots an oriented 60° downwind plume cone directly onto the SVG subdivision schematic.

### 4. CTC DTMF Safety Interlocks (`1 / 2 / 3 / 9`) & Barge-In (`Esc`)
- **DTMF `1` — PTC Emergency-Brake Lockout:** Issues immediate subdivision `ALL TRAINS STOP` lockout, flips the wayside signal mast to `PTC red lockout`, and halts the approaching freight consist short of the crossing.
- **DTMF `2` — ERG Downwind Evacuation Perimeter:** Activates the exact initial isolation circle and downwind evacuation wedge on the subdivision schematic.
- **DTMF `3` — Dispatch Hazmat & Track Crew:** Dispatches Hazmat Rail-Response & Track Inspector (`HZ-04 / TI-19`, ETA `6 min`) to the FRA crossing access road.
- **DTMF `9` — Chief Rail Dispatcher Transfer:** Ends the ConversationRelay session with `{ type: "end", handoffData }`, scrubs Waybills (`[REDACTED_WAYBILL]`), Conductor Badges (`[REDACTED_CONDUCTOR_ID]`), Tank-Car Reporting Marks (`[REDACTED_CAR_MARK]`), License Plates (`[REDACTED_PLATE]`), Caller Names (`[REDACTED_CALLER_NAME]`), Emails, and Phone Numbers (`[REDACTED_PHONE]`), seals the record with a deterministic 16-hex SHA-256 `redactionHash`, and hands off via `POST /handoff` `<Dial>` TwiML.
- **`Esc` / `interrupt` — Real Mid-Sentence Barge-In:** Immediately calls `AbortController.abort()` on the active ConversationRelay token streamer, halting remaining chunks mid-sentence and recording millisecond cancellation latency.

---

## Local Quick Start

```bash
npm install
cp .env.example .env
npm run build
npm start
```

Open **http://127.0.0.1:8794** to use the live CTC dispatch console connected over real `WS /ws/conversation-relay` and `WS /ws/ops-feed` (or open the static GitHub Pages build for instant offline simulator mode with zero backend setup).

### Development Mode (Hot Reload)
```bash
# Terminal 1: Express + Twilio ConversationRelay WebSocket server (port 8794)
npm run dev:server

# Terminal 2: Vite React frontend (port 5173, proxied to 8794)
npm run dev:web
```

### Verification & Testing
```bash
npm run typecheck   # tsc --noEmit (0 errors)
npm test            # 65 Vitest tests (43 unit + 22 live loopback HTTP/WS integration tests)
npm run build       # Production Vite bundle in dist/
```

---

## Deploying to Render & Wiring a Twilio Phone Number

1. Deploy directly with the included [`render.yaml`](./render.yaml) Blueprint (Node runtime, `/health` check).
2. Set `PUBLIC_BASE_URL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `CHIEF_DISPATCHER_PHONE`, and `ENFORCE_TWILIO_SIGNATURE=true` in your Render dashboard (never commit `.env`).
3. Point your Twilio Voice Number webhook ("A Call Comes In") to `POST https://<your-service>.onrender.com/twiml`.

---

## License

MIT — see [`LICENSE`](./LICENSE).
