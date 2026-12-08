/**
 * Detects vehicle types and motorsport/meet disciplines from event text.
 *
 * Pure and fast so it can tag merged events, boost photo scoring, and inform
 * AI enrichment prompts without requiring extra database migrations.
 */

import { isAnimalRaceMeeting } from './animalRacing.js';

export const VEHICLE_TYPES = [
  'Cars',
  'Classic & Muscle',
  'JDM & Imports',
  '4x4 & Off-road',
  'Motorcycles',
  'Open-wheel & Karts',
  'Trucks & Utes',
  'Heavy & Steam',
  'Aircraft',
  'Boats & Marine',
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const MOTORSPORT_DISCIPLINES = [
  'Rally',
  'Track Day',
  'Drift',
  'Drag & Roll Racing',
  'Hillclimb',
  'Motorkhana & Autocross',
  'Speedway & Dirt Track',
  'Motocross & Enduro',
  'Karting',
  'Circuit Racing',
  'Burnout & Skid Pan',
  'Show & Shine',
  'Cars & Coffee',
  'Cruise',
  'Swap Meet',
] as const;
export type MotorsportDiscipline = (typeof MOTORSPORT_DISCIPLINES)[number];

const VEHICLE_RULES: [VehicleType, RegExp][] = [
  ['Cars', /\b(cars?|automobiles?|autos?|sedans?|coupes?|hatchbacks?|touring cars?|supercars?|sports cars?|gt\d?|hypercars?|exotics?)\b/i],
  ['Classic & Muscle', /\b(classic cars?|vintage cars?|veteran cars?|hot rods?|rat rods?|street machines?|muscle cars?|holdens?|toranas?|monaros?|commodores?|falcons?|ford gt|mustangs?|camaros?|corvettes?|chevy|valiants?|kombis?|vw beetles?|air-?cooled|restomods?)\b/i],
  ['JDM & Imports', /\b(jdm|japanese|skyline|gt-?r|silvia|s13|s14|s15|supra|rx-?7|rx-?8|rotary|evo|wrx|sti|impreza|civic|type-?r|mx-?5|miata|ae86|drift car)\b/i],
  ['4x4 & Off-road', /\b(4x4|4wd|off-?road(?:er|ing)?|overland(?:er|ing)?|buggy|buggies|trophy truck|rock crawl(?:er|ing)?|mud bog|landcruiser|patrol|hilux|ranger|jeep|side-?by-?side|sxs|utv|atv|quad)\b/i],
  ['Motorcycles', /\b(motorcycles?|motorbikes?|bikes?|superbikes?|motocross|mx|enduro|supermoto|flat track|dirt bikes?|harley|v-?twin|ducati|cafe racers?|cruisers?|choppers?|bobbers?|adventure bikes?|dual sport|scooters?|sidecars?|road racing)\b/i],
  ['Open-wheel & Karts', /\b(go-?karts?|karting|superkarts?|formula|open-?wheel(?:er)?|f1|f3|f4|formula ford|formula vee|sprintcars?|speedway midget)\b/i],
  ['Trucks & Utes', /\b(trucks?|prime movers?|big rigs?|semi-?trailers?|kenworth|peterbilt|mack|utes?|ute muster|pickup|pickups|commercial vehicles?)\b/i],
  ['Heavy & Steam', /\b(tractors?|tractor pull|steam engines?|traction engines?|locomotives?|heritage rail|vintage machinery|earthmoving|excavators?|military vehicles?)\b/i],
  ['Aircraft', /\b(aircraft|air ?show|airshow|warbirds?|biplanes?|aerobatics?|helicopters?|fly-?in|gliders?)\b/i],
  ['Boats & Marine', /\b(powerboats?|offshore racing|hydroplanes?|jet ?skis?|regatta|wooden boats?|tall ships?|dragon boats?)\b/i],
];

const DISCIPLINE_RULES: [MotorsportDiscipline, RegExp][] = [
  ['Rally', /\b(rally|rallies|rallying|rallysprint|rallycross|tarmac rally|gravel rally|forest rally|classic rally|nav run)\b/i],
  ['Track Day', /\b(track ?days?|happy laps?|open pit ?lane|superlap|time attack|time trials?|sprint day|supersprint|test (?:and|&) tune)\b/i],
  ['Drift', /\b(drift(?:ing)?|drift days?|drift practice|drift matsuri|matsuri|tandem drift|drift comps?)\b/i],
  ['Drag & Roll Racing', /\b(drag ?racing|drag ?strip|dragway|roll racing|1\/4 mile|quarter mile|nitro|funny cars?|top fuel)\b/i],
  ['Hillclimb', /\b(hill ?climbs?|mountain climb|targa)\b/i],
  ['Motorkhana & Autocross', /\b(motorkhana|khanacross|autocross|gymkhana|slalom)\b/i],
  ['Speedway & Dirt Track', /\b(speedway|dirt track|oval track|sprintcars?|late models?|demolition derby|demo derby|dirt oval)\b/i],
  ['Motocross & Enduro', /\b(motocross|supercross|enduro|endurocross|hare scramble|trail ride|pony express|flat track|vmx)\b/i],
  ['Karting', /\b(go-?karts?|karting|superkarts?|kart club|kart race)\b/i],
  ['Circuit Racing', /\b(circuit racing|race ?meetings?|supercars?|v8s?|touring cars?|gt racing|enduro cup|endurance race|bathurst 1000|grand prix|formula)\b/i],
  ['Burnout & Skid Pan', /\b(burnouts?|burnout comp|burnout pad|skid ?pan|powerskids?)\b/i],
  ['Show & Shine', /\b(show ?(?:and|&|'n'|n) ?shine|car show|bike show|car & bike show|car and bike show|concours)\b/i],
  ['Cars & Coffee', /\b(cars? (?:and|&) coffee|bikes? (?:and|&) coffee|caffeine &|coffee & cars|street meets?|car meets?|bike meets?)\b/i],
  ['Cruise', /\b(cruise night|cruise-?in|car cruise|bike run|poker run|toy run)\b/i],
  ['Swap Meet', /\b(swap ?meets?|autojumble|parts market)\b/i],
];

export interface VehicleProfile {
  vehicles: VehicleType[];
  disciplines: MotorsportDiscipline[];
}

/**
 * Identify vehicle types and motorsport/car-meet disciplines mentioned by an event.
 * Avoids false positives on plain street protests ("rally") or boat cruises when
 * non-automotive categories are explicitly assigned without automotive anchors.
 */
export function detectVehicleProfile(
  title: string,
  description = '',
  venueName = '',
  category = '',
): VehicleProfile {
  const text = `${title} ${description} ${venueName}`.slice(0, 2500);
  // Harness racing, trots and greyhound meetings share "race day" and "racing"
  // with motorsport; they are not vehicle events. A motor anchor ("Speedway",
  // "Supercars", "kart") keeps the usual detection.
  if (isAnimalRaceMeeting(text)) return { vehicles: [], disciplines: [] };
  const catLower = category.trim().toLowerCase();
  const isAutoCategory = catLower === 'motorsport' || catLower === 'cars & bikes';

  const vehicles: VehicleType[] = [];
  for (const [label, re] of VEHICLE_RULES) {
    if (re.test(text)) vehicles.push(label);
  }

  const disciplines: MotorsportDiscipline[] = [];
  for (const [label, re] of DISCIPLINE_RULES) {
    if (!re.test(text)) continue;
    // Prevent "protest rally" or "harbour dinner cruise" from matching when no vehicle/motorsport context exists.
    if (label === 'Rally' && /\b(protest|climate|peace|union|strike|political|community)\b/i.test(text) && !isAutoCategory && vehicles.length === 0) {
      continue;
    }
    if (label === 'Cruise' && !isAutoCategory && vehicles.length === 0 && !/\b(cruise night|cruise-?in|car cruise|bike run|poker run|toy run)\b/i.test(text)) {
      continue;
    }
    disciplines.push(label);
  }

  // Infer default vehicle if a pure motorsport discipline matched (e.g. "Tarmac Rally" or "Track Day")
  if (vehicles.length === 0 && disciplines.length > 0) {
    if (disciplines.includes('Motocross & Enduro')) vehicles.push('Motorcycles');
    else if (disciplines.includes('Karting')) vehicles.push('Open-wheel & Karts');
    else if (disciplines.some((d) => ['Rally', 'Track Day', 'Drift', 'Drag & Roll Racing', 'Hillclimb', 'Motorkhana & Autocross', 'Speedway & Dirt Track', 'Circuit Racing', 'Burnout & Skid Pan', 'Cars & Coffee', 'Show & Shine'].includes(d))) {
      vehicles.push('Cars');
    }
  }

  return { vehicles, disciplines };
}
