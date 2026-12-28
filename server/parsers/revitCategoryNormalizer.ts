import path from 'node:path';

export const REVIT_CATEGORY_NORM_VERSION = 1;
export const HIERARCHY_DELIMITER = ' > ';

const SYSTEM_FAMILY_SEGMENT_RE = /^system\s*famil(y|ies)$/i;
const SYSTEM_FAMILY_NAME_RE = /system\s*famil(y|ies)/i;
const TAG_SUFFIX_RE = /^(.+?)\s+tags?$/i;

const CANONICAL_CATEGORY_MAP: Record<string, string> = {
  // Title Blocks stays its own top-level category per user preference
  'title block': 'Title Blocks',
  'title blocks': 'Title Blocks',
  'titleblock': 'Title Blocks',
  'titleblocks': 'Title Blocks',

  // System Families
  'system family': 'System Families',
  'system families': 'System Families',

  // Annotation Symbols subcategories (Revit_Categories.txt lines 32-42)
  'annotation symbols': 'Annotation Symbols > Generic Annotations',
  'annotations': 'Annotation Symbols > Generic Annotations',
  'generic annotation': 'Annotation Symbols > Generic Annotations',
  'generic annotations': 'Annotation Symbols > Generic Annotations',
  'callout head': 'Annotation Symbols > Callout Heads',
  'callout heads': 'Annotation Symbols > Callout Heads',
  'elevation mark': 'Annotation Symbols > Elevation Marks',
  'elevation marks': 'Annotation Symbols > Elevation Marks',
  'grid head': 'Annotation Symbols > Grid Heads',
  'grid heads': 'Annotation Symbols > Grid Heads',
  'level head': 'Annotation Symbols > Level Heads',
  'level heads': 'Annotation Symbols > Level Heads',
  'north arrow': 'Annotation Symbols > North Arrows',
  'north arrows': 'Annotation Symbols > North Arrows',
  'section head': 'Annotation Symbols > Section Marks',
  'section heads': 'Annotation Symbols > Section Marks',
  'section mark': 'Annotation Symbols > Section Marks',
  'section marks': 'Annotation Symbols > Section Marks',
  'view reference': 'Annotation Symbols > View Titles',
  'view references': 'Annotation Symbols > View Titles',
  'view title': 'Annotation Symbols > View Titles',
  'view titles': 'Annotation Symbols > View Titles',
  'span direction symbol': 'Annotation Symbols > Spot Symbols',
  'span direction symbols': 'Annotation Symbols > Spot Symbols',
  'spot coordinate': 'Annotation Symbols > Spot Symbols',
  'spot coordinates': 'Annotation Symbols > Spot Symbols',
  'spot coordinate symbol': 'Annotation Symbols > Spot Symbols',
  'spot coordinate symbols': 'Annotation Symbols > Spot Symbols',
  'spot elevation': 'Annotation Symbols > Spot Symbols',
  'spot elevations': 'Annotation Symbols > Spot Symbols',
  'spot elevation symbol': 'Annotation Symbols > Spot Symbols',
  'spot elevation symbols': 'Annotation Symbols > Spot Symbols',
  'spot slope': 'Annotation Symbols > Spot Symbols',
  'spot slopes': 'Annotation Symbols > Spot Symbols',
  'spot slope symbol': 'Annotation Symbols > Spot Symbols',
  'spot slope symbols': 'Annotation Symbols > Spot Symbols',
  'revision cloud tag': 'Annotation Symbols > Tags > Revision Cloud Tags',
  'revision cloud tags': 'Annotation Symbols > Tags > Revision Cloud Tags',

  // Railings subcategories
  'baluster': 'Railings > Balusters',
  'balusters': 'Railings > Balusters',
  'post': 'Railings > Balusters',
  'posts': 'Railings > Balusters',
  'railing support': 'Railings > Supports',
  'railing supports': 'Railings > Supports',
  'supports': 'Railings > Supports',
  'railing termination': 'Railings > Terminations',
  'railing terminations': 'Railings > Terminations',
  'terminations': 'Railings > Terminations',
  'railing': 'Railings',
  'railings': 'Railings',
  'handrail': 'Railings',
  'handrails': 'Railings',
  'top rail': 'Railings',
  'top rails': 'Railings',

  // Curtain Panels subcategories
  'curtain wall panel': 'Curtain Panels > Curtain Wall Panels',
  'curtain wall panels': 'Curtain Panels > Curtain Wall Panels',
  'curtain panel by pattern': 'Curtain Panels > Curtain Panel By Pattern',
  'curtain panels by pattern': 'Curtain Panels > Curtain Panel By Pattern',
  'curtain panel': 'Curtain Panels',
  'curtain panels': 'Curtain Panels',

  // Structural Rebar subcategories
  'rebar shape': 'Structural Rebar > Structural Rebar Shapes',
  'rebar shapes': 'Structural Rebar > Structural Rebar Shapes',
  'structural rebar shape': 'Structural Rebar > Structural Rebar Shapes',
  'structural rebar shapes': 'Structural Rebar > Structural Rebar Shapes',
  'structural rebar': 'Structural Rebar',
  'structural rebar coupler': 'Structural Rebar Couplers',
  'structural rebar couplers': 'Structural Rebar Couplers',

  // Canonical top-level Revit Project Browser family categories
  'abutment': 'Abutments',
  'abutments': 'Abutments',
  'air terminal': 'Air Terminals',
  'air terminals': 'Air Terminals',
  'audio visual device': 'Audio Visual Devices',
  'audio visual devices': 'Audio Visual Devices',
  'bearing': 'Bearings',
  'bearings': 'Bearings',
  'cable tray fitting': 'Cable Tray Fittings',
  'cable tray fittings': 'Cable Tray Fittings',
  'casework': 'Casework',
  'column': 'Columns',
  'columns': 'Columns',
  'communication device': 'Communications Devices',
  'communication devices': 'Communications Devices',
  'communications device': 'Communications Devices',
  'communications devices': 'Communications Devices',
  'conduit fitting': 'Conduit Fittings',
  'conduit fittings': 'Conduit Fittings',
  'data device': 'Data Devices',
  'data devices': 'Data Devices',
  'detail item': 'Detail Items',
  'detail items': 'Detail Items',
  'door': 'Doors',
  'doors': 'Doors',
  'duct accessory': 'Duct Accessories',
  'duct accessories': 'Duct Accessories',
  'duct fitting': 'Duct Fittings',
  'duct fittings': 'Duct Fittings',
  'electrical equipment': 'Electrical Equipment',
  'electrical fixture': 'Electrical Fixtures',
  'electrical fixtures': 'Electrical Fixtures',
  'entourage': 'Entourage',
  'fire alarm device': 'Fire Alarm Devices',
  'fire alarm devices': 'Fire Alarm Devices',
  'fire protection': 'Fire Protection',
  'food service equipment': 'Food Service Equipment',
  'furniture': 'Furniture',
  'furniture system': 'Furniture Systems',
  'furniture systems': 'Furniture Systems',
  'generic model': 'Generic Models',
  'generic models': 'Generic Models',
  'hardscape': 'Hardscape',
  'lighting device': 'Lighting Devices',
  'lighting devices': 'Lighting Devices',
  'lighting fixture': 'Lighting Fixtures',
  'lighting fixtures': 'Lighting Fixtures',
  'mass': 'Mass',
  'mechanical control device': 'Mechanical Control Devices',
  'mechanical control devices': 'Mechanical Control Devices',
  'mechanical equipment': 'Mechanical Equipment',
  'medical equipment': 'Medical Equipment',
  'mep fabrication ductwork': 'MEP Fabrication Ductwork',
  'nurse call device': 'Nurse Call Devices',
  'nurse call devices': 'Nurse Call Devices',
  'parking': 'Parking',
  'pipe accessory': 'Pipe Accessories',
  'pipe accessories': 'Pipe Accessories',
  'pipe fitting': 'Pipe Fittings',
  'pipe fittings': 'Pipe Fittings',
  'planting': 'Planting',
  'plumbing equipment': 'Plumbing Equipment',
  'plumbing fixture': 'Plumbing Fixtures',
  'plumbing fixtures': 'Plumbing Fixtures',
  'profile': 'Profiles',
  'profiles': 'Profiles',
  'road': 'Roads',
  'roads': 'Roads',
  'security device': 'Security Devices',
  'security devices': 'Security Devices',
  'signage': 'Signage',
  'site': 'Site',
  'specialty equipment': 'Specialty Equipment',
  'sprinkler': 'Sprinklers',
  'sprinklers': 'Sprinklers',
  'structural column': 'Structural Columns',
  'structural columns': 'Structural Columns',
  'structural connection': 'Structural Connections',
  'structural connections': 'Structural Connections',
  'structural foundation': 'Structural Foundations',
  'structural foundations': 'Structural Foundations',
  'structural framing': 'Structural Framing',
  'structural stiffener': 'Structural Stiffeners',
  'structural stiffeners': 'Structural Stiffeners',
  'structural truss': 'Structural Trusses',
  'structural trusses': 'Structural Trusses',
  'telephone device': 'Telephone Devices',
  'telephone devices': 'Telephone Devices',
  'temporary structure': 'Temporary Structures',
  'temporary structures': 'Temporary Structures',
  'vertical circulation': 'Vertical Circulation',
  'window': 'Windows',
  'windows': 'Windows',
};

function toTitleIfAllLowerOrUpper(s: string): string {
  if (s === s.toLowerCase() || (s.length > 3 && s === s.toUpperCase())) {
    return s.replace(/\b[a-zA-Z]/g, (c) => c.toUpperCase());
  }
  return s;
}

export function isSystemFamilyRvt(filePath: string, fileName?: string): boolean {
  const normalized = (filePath || '').replace(/\\/g, '/');
  const lowerExt = path.extname(normalized || fileName || '').toLowerCase();
  if (lowerExt && lowerExt !== '.rvt') return false;

  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < Math.max(0, segments.length - 1); i++) {
    if (SYSTEM_FAMILY_SEGMENT_RE.test(segments[i].trim())) {
      return true;
    }
  }
  const base = fileName || (segments.length > 0 ? segments[segments.length - 1] : normalized);
  if (SYSTEM_FAMILY_NAME_RE.test(base)) {
    return true;
  }
  return false;
}

export function normalizeRevitCategory(
  rawCategory: string | undefined,
  opts?: {
    fileExtension?: string;
    filePath?: string;
    customMap?: Record<string, string>;
  }
): string | undefined {
  const ext = (opts?.fileExtension ?? '').trim().toLowerCase().replace(/^\./, '');

  if (ext === 'rvt') {
    return isSystemFamilyRvt(opts?.filePath ?? '') ? 'System Families' : undefined;
  }
  if (ext && ext !== 'rfa' && ext !== 'rft') {
    return undefined;
  }

  const trimmed = (rawCategory ?? '').trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');

  if (opts?.customMap) {
    for (const [k, v] of Object.entries(opts.customMap)) {
      if (k.trim().toLowerCase() === lower && v && v.trim()) {
        return v.trim();
      }
    }
  }

  // Already normalized hierarchical path (check leaf only if re-running?)
  if (trimmed.includes(HIERARCHY_DELIMITER)) {
    const parts = trimmed.split(HIERARCHY_DELIMITER).map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts.join(HIERARCHY_DELIMITER);
    }
  }

  const direct = CANONICAL_CATEGORY_MAP[lower];
  if (direct) return direct;

  // Dynamic "* Tag" / "* Tags" roll-up -> Annotation Symbols > Tags > <Base> Tags
  const tagMatch = trimmed.match(TAG_SUFFIX_RE);
  if (tagMatch && tagMatch[1]) {
    const base = tagMatch[1].trim().replace(/\s+/g, ' ');
    if (base) {
      const displayBase = toTitleIfAllLowerOrUpper(base);
      return `Annotation Symbols${HIERARCHY_DELIMITER}Tags${HIERARCHY_DELIMITER}${displayBase} Tags`;
    }
  }

  return trimmed;
}

export function tagValueMatchesHierarchical(itemValLower: string, reqValLower: string): boolean {
  if (itemValLower === reqValLower) return true;
  if (itemValLower.startsWith(`${reqValLower}${HIERARCHY_DELIMITER}`)) return true;
  return false;
}
