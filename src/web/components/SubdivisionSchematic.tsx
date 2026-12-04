import React from 'react';
import type { RailDispatchState } from '../../shared/protocol.js';

interface SubdivisionSchematicProps {
  state: RailDispatchState;
}

const MP_MIN = 41.0;
const MP_MAX = 45.0;
const TRACK_LEFT_X = 56;
const TRACK_RIGHT_X = 704;
const TRACK1_Y = 136;
const TRACK2_Y = 164;

function mpToX(mp: number): number {
  const clamped = Math.max(MP_MIN, Math.min(MP_MAX, mp));
  return TRACK_LEFT_X + ((clamped - MP_MIN) / (MP_MAX - MP_MIN)) * (TRACK_RIGHT_X - TRACK_LEFT_X);
}

function buildPlumeWedgePath(
  originX: number,
  originY: number,
  lengthPx: number,
  bearingDeg: number,
  halfAngleDeg: number
): string {
  // SVG angles: 0 deg = North (up = -PI/2), clockwise positive
  const radCenter = ((bearingDeg - 90) * Math.PI) / 180;
  const radLeft = ((bearingDeg - halfAngleDeg - 90) * Math.PI) / 180;
  const radRight = ((bearingDeg + halfAngleDeg - 90) * Math.PI) / 180;

  const x1 = originX + Math.cos(radLeft) * lengthPx;
  const y1 = originY + Math.sin(radLeft) * lengthPx;
  const x2 = originX + Math.cos(radRight) * lengthPx;
  const y2 = originY + Math.sin(radRight) * lengthPx;
  const cx = originX + Math.cos(radCenter) * (lengthPx * 1.07);
  const cy = originY + Math.sin(radCenter) * (lengthPx * 1.07);

  return `M ${originX.toFixed(1)} ${originY.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
}

export const SubdivisionSchematic: React.FC<SubdivisionSchematicProps> = ({ state }) => {
  const { crossing, train, braking, ptcAspect, plume, crewDispatched, crewUnitId, crewEtaMin } =
    state;

  const crossingX = mpToX(crossing.milepost);
  const trainNoseX = mpToX(train.currentMilepost);
  const trainWidthPx = 88;
  const trainTailX = Math.max(TRACK_LEFT_X + 4, trainNoseX - trainWidthPx);
  const projectedStopX = mpToX(braking.projectedStopMilepost);

  const brakingBarColor =
    braking.outcome === 'IMPACT_RISK'
      ? '#DC2626'
      : braking.outcome === 'HOLDING_STOPPED'
        ? '#047857'
        : '#1D4ED8';

  const brakingStatusLabel =
    braking.outcome === 'HOLDING_STOPPED'
      ? `PTC stopped short · ${braking.distanceToCrossingFt.toLocaleString()} ft clear`
      : braking.outcome === 'IMPACT_RISK'
        ? `Impact risk · ${Math.abs(braking.stoppingMarginFt).toLocaleString()} ft past crossing`
        : `Stopped short margin · +${braking.stoppingMarginFt.toLocaleString()} ft`;

  const plumeLengthPx = plume.active
    ? Math.min(168, Math.max(72, (plume.downwindDistanceFt / 3200) * 150))
    : 0;
  const isolationPx = plume.active ? Math.max(14, Math.min(26, plume.isolationRadiusFt / 8)) : 0;

  const ergBoxX = crossingX > 470 ? crossingX - 206 : Math.min(460, crossingX + 28);
  const blueSignX = Math.min(596, Math.max(18, crossingX - 74));
  const crewBoxX = crossingX > 480 ? Math.max(18, blueSignX - 160) : Math.min(592, blueSignX + 158);
  const trainPlateX = Math.min(crossingX - 216, Math.max(18, trainTailX - 14));
  const shortStreet = crossing.streetName.split(' ').slice(0, 2).join(' ');

  const windRad = ((plume.windBearingDeg - 90) * Math.PI) / 180;
  const windArrowX2 = 696 + Math.cos(windRad) * 16;
  const windArrowY2 = 44 + Math.sin(windRad) * 16;

  const mileposts = [41.0, 42.0, 43.0, 44.0, 45.0];
  const sleepers: number[] = [];
  for (let x = TRACK_LEFT_X; x <= TRACK_RIGHT_X; x += 12) {
    sleepers.push(x);
  }

  return (
    <div className="schematic-frame" aria-label="Rail subdivision CTC schematic and ERG plume map">
      <svg
        className="schematic-svg"
        viewBox="0 0 760 248"
        role="img"
        aria-label={`Subdivision schematic showing train ${train.trainId} approaching crossing ${crossing.dotCrossingId}`}
      >
        {/* Daylight schematic grid */}
        <rect x="0" y="0" width="760" height="248" rx="6" fill="#F8F9FB" />
        {mileposts.map((mp) => {
          const x = mpToX(mp);
          return (
            <g key={mp}>
              <line
                x1={x}
                y1="24"
                x2={x}
                y2="220"
                stroke="#E5E7EB"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text
                x={x}
                y="236"
                textAnchor="middle"
                fill="#6B7280"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="11"
              >
                MP {mp.toFixed(1)}
              </text>
            </g>
          );
        })}

        {/* Subdivision corridor label */}
        <text
          x="18"
          y="24"
          fill="#4B5563"
          fontFamily="IBM Plex Sans, sans-serif"
          fontSize="11"
          fontWeight="500"
        >
          {crossing.subdivision} · Track 1 &amp; 2 Mainline
        </text>
        <text
          x="18"
          y="40"
          fill="#6B7280"
          fontFamily="IBM Plex Mono, monospace"
          fontSize="11"
        >
          Grade {train.gradePercent >= 0 ? `+${train.gradePercent.toFixed(1)}%` : `${train.gradePercent.toFixed(1)}%`} · {train.grossTons.toLocaleString()} tons · {train.hazmatCars} hazmat cars
        </text>

        {/* Braking Status Banner (Top center, zero overlap with milepost crossing elements) */}
        <g transform="translate(318, 14)">
          <rect
            x="0"
            y="0"
            width="312"
            height="30"
            rx="6"
            fill="#FFFFFF"
            stroke="rgba(17,24,39,0.12)"
            strokeWidth="1"
          />
          <circle cx="14" cy="15" r="4" fill={brakingBarColor} />
          <text
            x="25"
            y="19"
            fill="#111827"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="11"
            fontWeight="500"
          >
            {brakingStatusLabel}
          </text>
        </g>

        {/* Compass rose + wind vector (top right) */}
        <g aria-label="Wind vector compass">
          <rect
            x="646"
            y="14"
            width="100"
            height="62"
            rx="8"
            fill="#FFFFFF"
            stroke="rgba(17,24,39,0.12)"
            strokeWidth="1"
          />
          <circle cx="696" cy="44" r="19" fill="#F4F5F7" stroke="rgba(17,24,39,0.14)" strokeWidth="1" />
          <text x="696" y="32" textAnchor="middle" fill="#6B7280" fontFamily="IBM Plex Mono, monospace" fontSize="8">
            N
          </text>
          <line
            x1="696"
            y1="44"
            x2={windArrowX2}
            y2={windArrowY2}
            stroke={plume.active ? '#C2410C' : '#4B5563'}
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx={windArrowX2} cy={windArrowY2} r="2.6" fill={plume.active ? '#C2410C' : '#4B5563'} />
          <text
            x="696"
            y="71"
            textAnchor="middle"
            fill="#4B5563"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="10"
          >
            {plume.windDirectionLabel} {plume.windSpeedMph} mph
          </text>
        </g>

        {/* Grade-crossing roadway */}
        <rect
          x={crossingX - 18}
          y="54"
          width="36"
          height="162"
          fill="#E5E7EB"
          stroke="#CBD5E1"
          strokeWidth="1"
        />
        <line
          x1={crossingX}
          y1="58"
          x2={crossingX}
          y2="212"
          stroke="#FFFFFF"
          strokeWidth="1.5"
          strokeDasharray="6 6"
        />

        {/* ERG Downwind Plume Cone (Rendered when DTMF 2 active) */}
        {plume.active && (
          <g aria-label="ERG downwind evacuation plume">
            <path
              d={buildPlumeWedgePath(
                crossingX,
                TRACK1_Y,
                plumeLengthPx,
                plume.windBearingDeg,
                plume.wedgeHalfAngleDeg
              )}
              fill="rgba(194, 65, 12, 0.16)"
              stroke="#C2410C"
              strokeWidth="1.5"
              strokeDasharray="5 3"
            />
            <circle
              cx={crossingX}
              cy={TRACK1_Y}
              r={isolationPx}
              fill="rgba(220, 38, 38, 0.18)"
              stroke="#DC2626"
              strokeWidth="1.5"
            />
            <g transform={`translate(${ergBoxX}, 82)`}>
              <rect
                x="0"
                y="0"
                width="174"
                height="40"
                rx="6"
                fill="#FFF7ED"
                stroke="#FED7AA"
                strokeWidth="1"
              />
              <text
                x="8"
                y="16"
                fill="#9A3412"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="11"
                fontWeight="600"
              >
                {plume.unNumber} · Guide {plume.guideNumber}
              </text>
              <text
                x="8"
                y="31"
                fill="#C2410C"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="10"
              >
                Evac {plume.downwindDistanceFt.toLocaleString()} ft {plume.windDirectionLabel}
              </text>
            </g>
          </g>
        )}

        {/* Railroad Cross-Ties */}
        {sleepers.map((x) => (
          <g key={x}>
            <line x1={x} y1={TRACK1_Y - 5} x2={x} y2={TRACK1_Y + 5} stroke="#CBD5E1" strokeWidth="2" />
            <line x1={x} y1={TRACK2_Y - 5} x2={x} y2={TRACK2_Y + 5} stroke="#CBD5E1" strokeWidth="2" />
          </g>
        ))}

        {/* Track 1 & Track 2 Steel Rails */}
        <line x1={TRACK_LEFT_X} y1={TRACK1_Y - 3} x2={TRACK_RIGHT_X} y2={TRACK1_Y - 3} stroke="#374151" strokeWidth="2" />
        <line x1={TRACK_LEFT_X} y1={TRACK1_Y + 3} x2={TRACK_RIGHT_X} y2={TRACK1_Y + 3} stroke="#374151" strokeWidth="2" />
        <line x1={TRACK_LEFT_X} y1={TRACK2_Y - 3} x2={TRACK_RIGHT_X} y2={TRACK2_Y - 3} stroke="#6B7280" strokeWidth="1.6" />
        <line x1={TRACK_LEFT_X} y1={TRACK2_Y + 3} x2={TRACK_RIGHT_X} y2={TRACK2_Y + 3} stroke="#6B7280" strokeWidth="1.6" />

        {/* Track labels */}
        <text x="20" y={TRACK1_Y + 4} fill="#4B5563" fontFamily="IBM Plex Mono, monospace" fontSize="10">
          TK 1
        </text>
        <text x="20" y={TRACK2_Y + 4} fill="#6B7280" fontFamily="IBM Plex Mono, monospace" fontSize="10">
          TK 2
        </text>

        {/* Live Braking-Distance Envelope Bar (Locomotive nose -> Projected stop MP) */}
        {train.speedMph > 0 && (
          <g aria-label="Projected train braking envelope">
            <line
              x1={trainNoseX}
              y1={TRACK1_Y}
              x2={projectedStopX}
              y2={TRACK1_Y}
              stroke={brakingBarColor}
              strokeWidth="6"
              strokeLinecap="round"
              opacity="0.28"
            />
            <line
              x1={trainNoseX}
              y1={TRACK1_Y}
              x2={projectedStopX}
              y2={TRACK1_Y}
              stroke={brakingBarColor}
              strokeWidth="2.5"
              strokeDasharray="6 4"
            />
            <line
              x1={projectedStopX}
              y1={TRACK1_Y - 12}
              x2={projectedStopX}
              y2={TRACK1_Y + 12}
              stroke={brakingBarColor}
              strokeWidth="2"
            />
          </g>
        )}

        {/* Approaching Freight Consist (Hazmat tank cars + Lead locomotive) */}
        <g aria-label={`Freight train ${train.trainId}`}>
          {/* Tank cars */}
          <rect
            x={trainTailX}
            y={TRACK1_Y - 10}
            width="24"
            height="14"
            rx="4"
            fill={train.hazmatCars > 0 ? '#FFF7ED' : '#E5E7EB'}
            stroke={train.hazmatCars > 0 ? '#C2410C' : '#4B5563'}
            strokeWidth="1.4"
          />
          <rect
            x={trainTailX + 27}
            y={TRACK1_Y - 10}
            width="24"
            height="14"
            rx="4"
            fill={train.hazmatCars > 0 ? '#FFF7ED' : '#E5E7EB'}
            stroke={train.hazmatCars > 0 ? '#C2410C' : '#4B5563'}
            strokeWidth="1.4"
          />
          {/* Lead Locomotive */}
          <path
            d={`M ${trainTailX + 54} ${TRACK1_Y - 12} H ${trainNoseX - 6} L ${trainNoseX} ${TRACK1_Y - 5} V ${TRACK1_Y + 4} H ${trainTailX + 54} Z`}
            fill={train.ptcLockedOut ? '#047857' : '#111827'}
          />
          {/* Headlight dot */}
          <circle
            cx={trainNoseX - 2}
            cy={TRACK1_Y - 3}
            r="2.2"
            fill={train.ptcLockedOut ? '#A7F3D0' : '#FDE68A'}
          />
          {/* Train callout plate */}
          <rect
            x={trainPlateX}
            y={TRACK1_Y - 52}
            width="162"
            height="34"
            rx="6"
            fill="#FFFFFF"
            stroke="rgba(17,24,39,0.14)"
            strokeWidth="1"
          />
          <text
            x={trainPlateX + 8}
            y={TRACK1_Y - 37}
            fill="#111827"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="11"
            fontWeight="600"
          >
            {train.trainId} · {train.leadLocomotive}
          </text>
          <text
            x={trainPlateX + 8}
            y={TRACK1_Y - 24}
            fill={train.ptcLockedOut ? '#047857' : '#4B5563'}
            fontFamily="IBM Plex Mono, monospace"
            fontSize="10"
          >
            {train.ptcLockedOut
              ? `HELD 0 mph · MP ${train.currentMilepost.toFixed(2)}`
              : `${train.speedMph} mph · MP ${train.currentMilepost.toFixed(2)}`}
          </text>
        </g>

        {/* Crossing Gate Arms & Stalled Hazard Indicator */}
        <g aria-label="Grade crossing gates">
          {/* North gate arm */}
          <line
            x1={crossingX - 20}
            y1={TRACK1_Y - 24}
            x2={crossing.gateStatus === 'STUCK_UPRIGHT' ? crossingX - 20 : crossingX + 16}
            y2={crossing.gateStatus === 'STUCK_UPRIGHT' ? TRACK1_Y - 52 : TRACK1_Y - 24}
            stroke="#DC2626"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {/* South gate arm */}
          <line
            x1={crossingX + 20}
            y1={TRACK2_Y + 22}
            x2={crossing.gateStatus === 'STUCK_UPRIGHT' ? crossingX + 20 : crossingX - 16}
            y2={crossing.gateStatus === 'STUCK_UPRIGHT' ? TRACK2_Y + 48 : TRACK2_Y + 22}
            stroke="#DC2626"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {/* Crossing center obstruction badge for stalled vehicle */}
          {state.tier === 'P1_STALLED_VEHICLE_ON_TRACKS' && (
            <rect
              x={crossingX - 11}
              y={TRACK1_Y - 7}
              width="22"
              height="14"
              rx="3"
              fill="#B45309"
              stroke="#FFFFFF"
              strokeWidth="1.5"
            />
          )}
        </g>

        {/* CTC Wayside PTC Signal Mast */}
        <g transform={`translate(${crossingX - 42}, 84)`} aria-label="PTC wayside signal mast">
          <line x1="8" y1="32" x2="8" y2="48" stroke="#374151" strokeWidth="2.5" />
          <rect x="1" y="0" width="14" height="34" rx="7" fill="#1F2937" />
          <circle
            cx="8"
            cy="8"
            r="3.5"
            fill={ptcAspect === 'EMERGENCY_RED_LOCKOUT' ? '#EF4444' : '#374151'}
          />
          <circle
            cx="8"
            cy="17"
            r="3.5"
            fill={ptcAspect === 'RESTRICTING_15MPH' ? '#F59E0B' : '#374151'}
          />
          <circle
            cx="8"
            cy="26"
            r="3.5"
            fill={ptcAspect === 'CLEAR' ? '#10B981' : '#374151'}
          />
        </g>

        {/* FRA ENS Blue Sign Plate anchored on Crossing */}
        <g transform={`translate(${blueSignX}, 188)`}>
          <rect x="0" y="0" width="148" height="28" rx="5" fill="#1D4ED8" />
          <text
            x="74"
            y="13"
            textAnchor="middle"
            fill="#FFFFFF"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="10"
            fontWeight="600"
          >
            {crossing.dotCrossingId}
          </text>
          <text
            x="74"
            y="24"
            textAnchor="middle"
            fill="#DBEAFE"
            fontFamily="IBM Plex Sans, sans-serif"
            fontSize="9"
          >
            MP {crossing.milepost.toFixed(1)} · {shortStreet}
          </text>
        </g>

        {/* Dispatched Crew Unit Marker (DTMF 3) */}
        {crewDispatched && (
          <g transform={`translate(${crewBoxX}, 187)`}>
            <rect
              x="0"
              y="0"
              width="148"
              height="30"
              rx="6"
              fill="#ECFDF5"
              stroke="#A7F3D0"
              strokeWidth="1"
            />
            <text
              x="10"
              y="13"
              fill="#065F46"
              fontFamily="IBM Plex Mono, monospace"
              fontSize="10"
              fontWeight="600"
            >
              Crew {crewUnitId}
            </text>
            <text
              x="10"
              y="24"
              fill="#047857"
              fontFamily="IBM Plex Mono, monospace"
              fontSize="10"
            >
              En route · ETA {crewEtaMin} min
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
