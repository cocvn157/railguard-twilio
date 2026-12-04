import type {
  CrossingRecord,
  ErgChemicalEntry,
  IncidentTier,
  RailLocale,
  TrainConsist
} from './protocol.js';

export const ERG_DATABASE: Record<string, ErgChemicalEntry> = {
  '1005': {
    unNumber: 'UN 1005',
    guideNumber: '125',
    name: 'Anhydrous Ammonia',
    hazardClass: 'Class 2.3 Toxic Gas',
    initialIsolationFt: 100,
    downwindDayFt: 1600,
    downwindNightFt: 3200,
    vaporCloudRisk: 'Corrosive inhalation plume',
    ppeLevel: 'SCBA + Level A vapor suit'
  },
  '1017': {
    unNumber: 'UN 1017',
    guideNumber: '124',
    name: 'Chlorine',
    hazardClass: 'Class 2.3 Oxidizing Toxic Gas',
    initialIsolationFt: 200,
    downwindDayFt: 2100,
    downwindNightFt: 5300,
    vaporCloudRisk: 'Dense low-lying toxic cloud',
    ppeLevel: 'SCBA + Level A vapor suit'
  },
  '1203': {
    unNumber: 'UN 1203',
    guideNumber: '128',
    name: 'Gasoline / Crude Distillate',
    hazardClass: 'Class 3 Flammable Liquid',
    initialIsolationFt: 150,
    downwindDayFt: 1000,
    downwindNightFt: 1000,
    vaporCloudRisk: 'Pool fire and vapor ignition',
    ppeLevel: 'Structural turnout + foam'
  },
  '1075': {
    unNumber: 'UN 1075',
    guideNumber: '115',
    name: 'Liquefied Petroleum Gas',
    hazardClass: 'Class 2.1 Flammable Gas',
    initialIsolationFt: 330,
    downwindDayFt: 2640,
    downwindNightFt: 2640,
    vaporCloudRisk: 'BLEVE thermal radiation hazard',
    ppeLevel: 'Thermal protective + unmanned monitors'
  },
  '1824': {
    unNumber: 'UN 1824',
    guideNumber: '154',
    name: 'Sodium Hydroxide Solution',
    hazardClass: 'Class 8 Corrosive Liquid',
    initialIsolationFt: 100,
    downwindDayFt: 500,
    downwindNightFt: 500,
    vaporCloudRisk: 'Caustic runoff and mist',
    ppeLevel: 'Chemical splash suit + SCBA'
  }
};

export const SUBDIVISION_CROSSINGS: Record<string, CrossingRecord> = {
  'DOT #742-918-K': {
    dotCrossingId: 'DOT #742-918-K',
    subdivision: 'Midwest Corridor Sub',
    milepost: 43.2,
    streetName: 'Riverfront Industrial Blvd',
    countyState: 'St. Clair County, IL',
    tracks: 2,
    gateStatus: 'LOWERED_PROTECTED',
    maxAuthorizedSpeedMph: 60
  },
  'DOT #742-934-M': {
    dotCrossingId: 'DOT #742-934-M',
    subdivision: 'Midwest Corridor Sub',
    milepost: 44.1,
    streetName: 'Cedar Mill Rd',
    countyState: 'St. Clair County, IL',
    tracks: 2,
    gateStatus: 'STUCK_UPRIGHT',
    maxAuthorizedSpeedMph: 55
  },
  'DOT #742-905-A': {
    dotCrossingId: 'DOT #742-905-A',
    subdivision: 'Midwest Corridor Sub',
    milepost: 42.4,
    streetName: 'Canal Wharf Ave',
    countyState: 'St. Clair County, IL',
    tracks: 2,
    gateStatus: 'NORMAL',
    maxAuthorizedSpeedMph: 50
  }
};

export interface RailScenarioPreset {
  id: string;
  shortLabel: string;
  title: string;
  defaultLocale: RailLocale;
  expectedTier: IncidentTier;
  crossingId: string;
  defaultUnNumber: string | null;
  windBearingDeg: number;
  windSpeedMph: number;
  isNight: boolean;
  train: TrainConsist;
  callerPrompts: Record<RailLocale, string>;
  followUpInterruptPrompt: Record<RailLocale, string>;
}

export const RAIL_SCENARIOS: RailScenarioPreset[] = [
  {
    id: 'hazmat-ammonia-p0',
    shortLabel: 'UN 1005 Ammonia',
    title: 'Hazmat tank-car vapor leak at Riverfront crossing',
    defaultLocale: 'en-US',
    expectedTier: 'P0_HAZMAT_LEAK_PTC_STOP',
    crossingId: 'DOT #742-918-K',
    defaultUnNumber: '1005',
    windBearingDeg: 45,
    windSpeedMph: 12,
    isNight: false,
    train: {
      trainId: 'Q-384',
      symbol: 'Manifest Hazmat',
      leadLocomotive: 'CSXT 3194',
      direction: 'EASTBOUND',
      currentMilepost: 41.8,
      speedMph: 54,
      initialSpeedMph: 54,
      grossTons: 11400,
      lengthFeet: 6850,
      gradePercent: -0.6,
      hazmatCars: 8,
      brakingApplied: false,
      ptcLockedOut: false
    },
    callerPrompts: {
      'en-US':
        'Emergency at blue sign DOT 742-918-K, Riverfront Industrial Blvd. Tank car UTLX 648219 placarded UN 1005 Anhydrous Ammonia is venting a white vapor cloud on Track 1, wind northeast at 12 mph. Waybill WB-8841209, badge CN-44918, callback 314-555-0194.',
      'vi-VN':
        'Khẩn cấp tại biển xanh DOT 742-918-K đường Riverfront Industrial Blvd. Toa bồn UTLX 648219 mang biển UN 1005 Amoniac khan đang rò rỉ khói trắng trên đường ray 1, gió đông bắc 12 mph. Vận đơn WB-8841209, mã nhân viên CN-44918, số gọi lại 314-555-0194.',
      'es-US':
        'Emergencia en el letrero azul DOT 742-918-K en Riverfront Industrial Blvd. El carro tanque UTLX 648219 con placa UN 1005 Amoniaco Anhidro está fugando vapor blanco en la vía 1, viento noreste a 12 mph. Guía WB-8841209, placa CN-44918, teléfono 314-555-0194.'
    },
    followUpInterruptPrompt: {
      'en-US':
        'Stop the approaching train now, eastbound headlight is visible past Milepost 42 and vapor is drifting toward Riverfront warehouses.',
      'vi-VN':
        'Dừng tàu đang lao tới ngay, thấy đèn pha đoàn tàu đi hướng đông qua cột mốc 42 và khí độc đang bay về phía kho Riverfront.',
      'es-US':
        'Detenga el tren ahora, se ve el faro hacia el este pasando la milla 42 y el vapor avanza hacia los almacenes Riverfront.'
    }
  },
  {
    id: 'stalled-lowboy-p1',
    shortLabel: 'Stalled Semi',
    title: 'Lowboy tractor-trailer high-centered on grade crossing',
    defaultLocale: 'en-US',
    expectedTier: 'P1_STALLED_VEHICLE_ON_TRACKS',
    crossingId: 'DOT #742-918-K',
    defaultUnNumber: null,
    windBearingDeg: 90,
    windSpeedMph: 8,
    isNight: false,
    train: {
      trainId: 'M-512',
      symbol: 'Intermodal Priority',
      leadLocomotive: 'UP 7842',
      direction: 'EASTBOUND',
      currentMilepost: 42.1,
      speedMph: 55,
      initialSpeedMph: 55,
      grossTons: 9200,
      lengthFeet: 6100,
      gradePercent: -0.3,
      hazmatCars: 0,
      brakingApplied: false,
      ptcLockedOut: false
    },
    callerPrompts: {
      'en-US':
        'Stalled flatbed semi truck hung up on the tracks at blue sign DOT 742-918-K milepost 43.2. My name is Carlos Mendez, callback 618-555-0147, plate IL-TRK-9021. Crossing gates are lowering and I see an approaching headlight.',
      'vi-VN':
        'Xe đầu kéo bị kẹt gầm trên đường ray tại biển xanh DOT 742-918-K cột mốc 43.2. Tên tôi là Carlos Mendez, số gọi lại 618-555-0147, biển số IL-TRK-9021. Thanh chắn đang hạ và thấy đèn tàu tiến lại.',
      'es-US':
        'Camión plataforma atascado en las vías en el letrero azul DOT 742-918-K milla 43.2. Mi nombre es Carlos Mendez, teléfono 618-555-0147, placa IL-TRK-9021. Las barreras bajan y viene un tren.'
    },
    followUpInterruptPrompt: {
      'en-US':
        'Driver is clear of the cab and standing 150 feet southwest of the crossing, confirm emergency brake lockout on M-512.',
      'vi-VN':
        'Tài xế đã rời khỏi cabin và đứng cách giao lộ 150 feet về hướng tây nam, xác nhận đã khóa phanh khẩn cấp tàu M-512.',
      'es-US':
        'El conductor salió de la cabina a 150 pies al suroeste del cruce, confirme bloqueo de freno de emergencia en M-512.'
    }
  },
  {
    id: 'gate-malfunction-p2',
    shortLabel: 'Gate Fault',
    title: 'Active warning flashers dark and gate arms stuck upright',
    defaultLocale: 'en-US',
    expectedTier: 'P2_SIGNAL_GATE_MALFUNCTION',
    crossingId: 'DOT #742-934-M',
    defaultUnNumber: null,
    windBearingDeg: 270,
    windSpeedMph: 6,
    isNight: false,
    train: {
      trainId: 'I-106',
      symbol: 'Domestic Stack',
      leadLocomotive: 'BNSF 6140',
      direction: 'EASTBOUND',
      currentMilepost: 41.5,
      speedMph: 48,
      initialSpeedMph: 48,
      grossTons: 6800,
      lengthFeet: 5400,
      gradePercent: 0.3,
      hazmatCars: 0,
      brakingApplied: false,
      ptcLockedOut: false
    },
    callerPrompts: {
      'en-US':
        'Reporting crossing signal malfunction at DOT 742-934-M Cedar Mill Rd. Both gate arms are stuck upright and red flashers are completely dark while bell relay is clicking. Driver Sarah Lin, phone 314-555-0182.',
      'vi-VN':
        'Báo sự cố tín hiệu đường ngang tại DOT 742-934-M đường Cedar Mill Rd. Thanh chắn bị kẹt dựng đứng và đèn nháy đỏ tắt hoàn toàn. Driver Sarah Lin, số điện thoại 314-555-0182.',
      'es-US':
        'Reporto falla de señal en el cruce DOT 742-934-M Cedar Mill Rd. Las barreras están atascadas arriba y las luces rojas están apagadas. Driver Sarah Lin, teléfono 314-555-0182.'
    },
    followUpInterruptPrompt: {
      'en-US':
        'Traffic is backing up on Cedar Mill Rd, confirm 15 mph restricting flag protection and signal maintainer ETA.',
      'vi-VN':
        'Xe đang ùn tắc trên đường Cedar Mill Rd, xác nhận lệnh giới hạn 15 mph có cờ cảnh giới và giờ kỹ thuật viên tín hiệu tới.',
      'es-US':
        'El tráfico se acumula en Cedar Mill Rd, confirme orden restrictiva de 15 mph con bandera y llegada del técnico.'
    }
  },
  {
    id: 'chlorine-night-p0',
    shortLabel: 'UN 1017 Chlorine',
    title: 'Nighttime Chlorine tank-car valve hiss at Canal Wharf',
    defaultLocale: 'vi-VN',
    expectedTier: 'P0_HAZMAT_LEAK_PTC_STOP',
    crossingId: 'DOT #742-905-A',
    defaultUnNumber: '1017',
    windBearingDeg: 135,
    windSpeedMph: 10,
    isNight: true,
    train: {
      trainId: 'H-701',
      symbol: 'Chemical Local',
      leadLocomotive: 'NS 4218',
      direction: 'EASTBOUND',
      currentMilepost: 41.3,
      speedMph: 46,
      initialSpeedMph: 46,
      grossTons: 10800,
      lengthFeet: 5900,
      gradePercent: -0.4,
      hazmatCars: 12,
      brakingApplied: false,
      ptcLockedOut: false
    },
    callerPrompts: {
      'en-US':
        'Urgent hazmat leak at blue sign DOT 742-905-A Canal Wharf Ave. Tank car GATX 209412 placarded UN 1017 Chlorine has a hissing dome valve with greenish mist, wind southeast 10 mph. Waybill WB-7710934, badge EMP-61042, callback 314-555-0166.',
      'vi-VN':
        'Khẩn cấp rò rỉ hóa chất tại biển xanh DOT 742-905-A đường Canal Wharf Ave. Toa bồn GATX 209412 mang biển UN 1017 khí Clo bị xì van đỉnh có sương xanh lục, gió đông nam 10 mph. Vận đơn WB-7710934, mã EMP-61042, điện thoại 314-555-0166.',
      'es-US':
        'Fuga urgente de materiales peligrosos en DOT 742-905-A Canal Wharf Ave. Carro tanque GATX 209412 con placa UN 1017 Cloro tiene válvula siseando con niebla verdosa, viento sureste 10 mph. Guía WB-7710934, placa EMP-61042, teléfono 314-555-0166.'
    },
    followUpInterruptPrompt: {
      'en-US':
        'Shift supervisor confirms night inversion layer near Canal Wharf, expand downwind evacuation radius immediately.',
      'vi-VN':
        'Giám sát ca xác nhận nghịch nhiệt ban đêm gần Canal Wharf, mở rộng ngay bán kính sơ tán xuôi chiều gió.',
      'es-US':
        'El supervisor confirma inversión térmica nocturna cerca de Canal Wharf, amplíe el radio de evacuación de inmediato.'
    }
  }
];

export function getScenarioPreset(scenarioId?: string): RailScenarioPreset {
  return RAIL_SCENARIOS.find((s) => s.id === scenarioId) ?? RAIL_SCENARIOS[0];
}
