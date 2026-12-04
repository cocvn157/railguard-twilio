# Devpost Submission — RailGuard Voice (Twilio Voice AI Hackathon)

## Project Name
**RailGuard Voice**

## Tagline
Freight rail grade-crossing collision & hazmat tank-car emergency voice AI dispatcher powered by Twilio ConversationRelay, real-time PTC braking physics, ERG downwind plume mapping, DTMF safety interlocks, and PII/Waybill-redacted FRA handoff.

## Track
**Track 1: The Voice AI Agent**

## Links
- **Live Interactive CTC Console:** https://cocvn157.github.io/railguard-twilio/
- **GitHub Repository:** https://github.com/cocvn157/railguard-twilio
- **HD Demo Video (1280×720 30fps H.264):** https://cdn.jsdelivr.net/gh/cocvn157/railguard-twilio@media/railguard-demo.mp4

---

## Inspiration
Every U.S. highway-rail grade crossing displays a blue FRA Emergency Notification System (ENS) sign (`DOT #742-918-K`) instructing witnesses to call railroad dispatch immediately if a truck stalls on the tracks, crossing gates fail, or a tank car leaks hazardous materials. Yet freight trains weighing 9,000–14,000 tons can need over 3,500–4,500 feet to stop under emergency braking—and toxic releases like `UN 1005` Anhydrous Ammonia or `UN 1017` Chlorine require immediate downwind evacuation perimeters calculated against live wind bearings. Traditional phone menus waste precious seconds before Positive Train Control (PTC) braking or hazmat isolation starts. We built **RailGuard Voice** so any witness—in English, Vietnamese, or Spanish—can trigger deterministic rail safety math, live barge-in voice triage, CTC DTMF interlocks, and a redacted FRA Chief Dispatcher transfer in seconds over **Twilio ConversationRelay**.

## What it does
1. **Authentic Twilio ConversationRelay Voice Pipeline (`POST/GET /twiml` + `WS /ws/conversation-relay`):**
   - Returns valid `<Connect action="/handoff"><ConversationRelay dtmfDetection="true" interruptible="true">` TwiML with `en-US`, `vi-VN`, and `es-US` `<Language>` nodes and optional timing-safe HMAC-SHA1 `X-Twilio-Signature` validation.
   - Streams tokenized dispatcher guidance over WebSockets while listening for `prompt`, `interrupt`, and `dtmf` events.
2. **Real Mid-Sentence Caller Barge-In (`AbortController`):**
   - Pressing `Esc` or sending an inbound ConversationRelay `interrupt` frame immediately calls `AbortController.abort()` on the active token stream, cutting speech mid-sentence in ~1 ms and logging token index & latency onto the CTC telemetry feed.
3. **Deterministic Rail Physics & USDOT ERG Plume Engine:**
   - Classifies 4 freight rail tiers (`P0_HAZMAT_LEAK_PTC_STOP`, `P1_STALLED_VEHICLE_ON_TRACKS`, `P2_SIGNAL_GATE_MALFUNCTION`, `P3_TRESPASSER_OR_DEBRIS`).
   - Computes $v^2 / 2a$ freight emergency braking distance factoring speed (`mph`), gross trailing tonnage inertia, track grade `%`, and `4.2 s` brake-pipe propagation reaction time—visualizing `Stopped short` vs `Impact risk` directly on an interactive SVG rail subdivision schematic (`MP 41.0` – `MP 45.0`).
   - Looks up USDOT ERG placards (`UN 1005`, `UN 1017`, `UN 1203`, `UN 1075`, `UN 1824`) and renders oriented 60° downwind evacuation cones + initial isolation circles by wind bearing and day/night inversion rules.
4. **CTC DTMF Safety Interlocks (`1 / 2 / 3 / 9`) & Redacted FRA Handoff:**
   - `1` issues immediate PTC Emergency-Brake Lockout (`PTC red lockout`), stopping the approaching consist short of the crossing.
   - `2` broadcasts the ERG downwind evacuation perimeter.
   - `3` dispatches Hazmat Rail-Response & Track Inspector (`HZ-04 / TI-19`).
   - `9` ends ConversationRelay with `{ type: "end", handoffData }` and routes `POST /handoff` to `<Dial>` the Chief Rail Dispatcher, scrubbing Waybills, Conductor Badges, Tank-Car Reporting Marks, License Plates, Names, Emails, and Callback Phones while sealing the packet with a deterministic 16-hex SHA-256 `redactionHash`.

## How we built it
- **Backend (`src/server/`):** Node.js, Express, TypeScript, and `ws` running dual WebSocket endpoints (`/ws/conversation-relay` and `/ws/ops-feed`), Twilio HMAC-SHA1 request verification, TwiML XML builders, and `AbortController`-backed token streaming.
- **Shared Rail Safety Core (`src/shared/`):** Pure TypeScript braking physics (`railEngine.ts`), ERG placard database & 4 subdivision scenarios (`railScenarios.ts`), and a zero-dependency FIPS 180-4 SHA-256 redaction pipeline (`redaction.ts`) verified byte-for-byte against Node `crypto` so live server mode and static GitHub Pages simulator mode produce identical hashes.
- **CTC Daylight Interface (`src/web/`):** React 19 + Vite + bundled `IBM Plex Sans` & `IBM Plex Mono` (`tabular-nums`) + `lucide-react` designed as a quiet, daylight-legible Railroad CTC Control Sheet with an interactive SVG subdivision track schematic, tactile DTMF keycaps (`1`, `2`, `3`, `9`, `Esc`), and tabbed `Wire frames` / `Redacted handoff` / `TwiML` inspector.

## Challenges we ran into
- Ensuring mid-sentence barge-in halts asynchronous WebSocket token loops with zero stray trailing tokens after `interrupt` arrives—solved using an abortable timer bound to a per-utterance `AbortController` signal checked both before emit and during inter-token sleep.
- Keeping the interactive SVG rail schematic legible across crossings from `MP 42.4` to `MP 44.1` without callout collisions between the train plate, wayside signal mast, ERG plume label, FRA Blue Sign plate, and crew unit marker—solved with milepost-aware dynamic horizontal placement verified via desktop (`1280×720`) and mobile (`390×844`) Playwright QA.

## Accomplishments that we're proud of
- **65/65 passing Vitest tests**, including **22 live loopback HTTP + WebSocket integration tests** validating `POST/GET /twiml`, HMAC-SHA1 signature enforcement, live token streaming, `AbortController` barge-in, DTMF `1/2/3/9`, multilingual `vi-VN` switching, `POST /handoff` `<Dial>` XML, and redacted `GET /api/handoff/:callSid`.
- **Dual-mode architecture:** Connects automatically to live Twilio ConversationRelay WebSockets locally or on Render, and seamlessly switches to an identical deterministic offline simulator on GitHub Pages with zero console errors.

## What we learned
Voice AI for physical infrastructure safety succeeds when deterministic engineering math ($v^2/2a$ braking envelopes, ERG isolation radii, hard DTMF interlocks) drives both the spoken prompt and the dispatcher visual board in lockstep—and when barge-in cancellation is treated as a first-class interrupt primitive rather than an afterthought.

## What's next
- Integrating live FRA Grade Crossing Inventory API lookups across all 200,000+ U.S. public and private DOT crossing IDs.
- Streaming real-time NOAA METAR wind vectors into the ERG downwind plume model and adding Wabtec/I-ETMS PTC dispatch telemetry adapters.

## Built With
`twilio`, `twilio-conversationrelay`, `typescript`, `nodejs`, `express`, `websockets`, `react`, `vite`, `vitest`, `svg`, `twiml`, `render`
