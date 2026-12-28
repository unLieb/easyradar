// Aircraft classification rules and other pure logic - no DOM, no app state, so
// tests/ can load this file on its own. Loaded before app.js.
// The lists here are mirrored in radar-stats (stats-service.py); tests/sync.test.js
// fails when the two drift apart.
const MIL_TYPES = ['F16', 'F15', 'F18', 'F22', 'F35', 'C130', 'C160', 'C17', 'A400', 'KC135', 'KC46', 'KC2', 'E3', 'P8', 'P3', 'AH64', 'CH47', 'UH1', 'H47', 'H60', 'H64', 'TOR', 'EUFI', 'RFAL', 'MIRA', 'TIGR', 'NH90', 'U2'];
const BIZ_TYPES = ['LJ', 'C25', 'C56', 'C68', 'C700', 'C750', 'GLF', 'GL5', 'GLEX', 'FA7', 'F2TH', 'F900', 'CL30', 'CL35', 'E50', 'E55', 'EA50', 'PC24', 'H25', 'BE40', 'ASTR'];
const PROP_TYPES = ['C1', 'C2', 'C4', 'P28', 'PA', 'DA40', 'DA42', 'SR2', 'M20', 'BE33', 'BE35', 'BE36', 'BE58', 'TBM', 'PC12', 'B190', 'SW4', 'C208', 'DHC6', 'P180', 'P1', 'PC6', 'PC9', 'SF25', 'GYRO'];
// Police/rescue aircraft don't share a type code (same helicopter models are flown
// privately too), so detection is heuristic via well-known callsign conventions
// rather than aircraft type - won't catch everything (e.g. police craft squawking
// a bare registration as callsign).
// CHX is what German air rescue ("Christoph") helicopters actually transmit as
// their ADS-B flight ident (e.g. CHX31) - CHRISTOPH is the spoken radio
// callsign, not what's on the wire, so it alone never matched a real one.
// Bundespolizei (federal police, spoken callsign "Pirol") is BPO+number
// (e.g. BPO441) - confirmed via FlightAware. Each German state's own police
// helicopters (Landespolizei) have their own distinct ICAO prefix, unrelated
// to Bundespolizei's despite Berlin's spoken callsign also being "Pirol":
// https://knowledgebase.vatsim-germany.org/books/heli-ops/page/polizeifliegerei
// Seen in practice (adsbdb): Bundespolizei EC155 D-HLTE transmits POLI03, Landespolizei
// EC135 D-HONE / D-HTWO transmit POL1 and H145 D-HSAB transmits POL2 - hence POLI, POL1, POL2.
// Bundeswehr search & rescue (Heer/Marine) transmits RESQ+number (e.g.
// RESQ63), not "RESCUE" - and Northern Helicopter (offshore SAR) is NHC:
// https://knowledgebase.vatsim-germany.org/books/heli-ops/page/luftrettung
const EINSATZ_CALLSIGN_PREFIXES = [
  'CHX', 'CHRISTOPH', 'RESQ', 'RESCUE', 'NHC', 'REGA', 'POLIZEI', 'POLICE', 'POLI', 'POL1', 'POL2', 'BPO',
  'PBW', 'EDL', 'PBB', 'LIB', 'IBIS', 'PMV', 'PPH', 'HUMMEL', 'SRP', 'PHS', 'PIK', 'HBT'
];
// German Navy (Marinefliegergeschwader 5, Nordholz) is GNY+number. Worth a
// callsign check specifically because its Lynx and Sea King (S61) aren't in
// MIL_TYPES at all, and its EC135s can't go in MIL_TYPES to begin with - that
// type is predominantly civilian (rescue/police), so tagging it military by
// type alone would misclassify every civilian one:
// https://knowledgebase.vatsim-germany.org/books/heli-ops/page/militarfliegerei
const MIL_CALLSIGN_PREFIXES = ['GNY'];

// A plain startsWith() lets a short military code like "C17" (C-17 Globemaster)
// wrongly match unrelated civilian types that happen to extend it with more
// digits, e.g. "C172" (Cessna 172). Military variant suffixes are letters
// (e.g. "UH1H"), never digits, so only treat it as a match when the next
// character (if any) isn't a digit.
function matchesMilType(t, p) {
  if (!t.startsWith(p)) return false;
  if (t.length === p.length) return true;
  return !/[0-9]/.test(t[p.length]);
}

// Mirrors the "Seltene Flugzeuge" achievement category's type/callsign matching
// (stats-service.py TYPE_ACHIEVEMENTS/CALLSIGN_ACHIEVEMENTS, selten-tagged entries
// only) so the sidebar can flag the same aircraft as rare right away, instead of
// only finding out after the fact via the achievement toast.
const RARE_TYPES = ['A388', 'CONC', 'V22', 'CH47', 'A340', 'AN12', 'AN24', 'AN26', 'AN28', 'AN30', 'AN32', 'AN72',
                     'A124', 'A140', 'A148', 'A158', 'A225', 'A3ST', 'B74S', 'VC25', 'E3', 'U2', 'SR71', 'B2', 'B52',
                     'C17', 'F35', 'EUFI', 'F18', 'P8', 'KC46', 'KC135', 'E6'];
const RARE_CALLSIGN_PREFIXES = ['NASA'];

function isRareAircraft(a) {
  const t = (a.t || '').toUpperCase();
  const flight = (a.flight || '').trim().toUpperCase();
  if (RARE_TYPES.some(p => matchesMilType(t, p))) return true;
  return RARE_CALLSIGN_PREFIXES.some(p => flight.startsWith(p));
}

function classifyAircraft(a) {
  const cat = a.category || '';
  const t = (a.t || '').toUpperCase();
  const flight = (a.flight || '').trim().toUpperCase();
  if (EINSATZ_CALLSIGN_PREFIXES.some(p => flight.startsWith(p))) return 'einsatz';
  if (a.dbFlags && (a.dbFlags & 1)) return 'militaer';
  if (MIL_CALLSIGN_PREFIXES.some(p => flight.startsWith(p))) return 'militaer';
  if (cat === 'A7') return 'helikopter';
  if (MIL_TYPES.some(p => matchesMilType(t, p))) return 'militaer';
  if (BIZ_TYPES.some(p => t.startsWith(p))) return 'business';
  if (PROP_TYPES.some(p => t.startsWith(p))) return 'propeller';
  if (cat === 'A1') return 'propeller';
  if (cat === 'A2') return 'business';
  return 'airliner';
}

// Radar-mode radius: the farthest direction of the all-time range outline (95th
// percentile per direction) plus 10 % margin. Deliberately not the all-time
// distance record - a single corrupted position (seen: 737 km, far beyond what
// 1090 MHz line of sight allows) would zoom the scope out for good.
function radarRangeFromOutline(rangeOutline, fallbackKm) {
  const values = Object.values(rangeOutline || {}).filter(v => Number.isFinite(v) && v > 0);
  if (!values.length) return fallbackKm;
  return Math.max(20, Math.ceil(Math.max(...values) * 1.1 / 10) * 10);
}
