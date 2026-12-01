export { CsvError, columnIndex, normalizeHeader, parseCsv, requireColumn } from './csv.ts';
export type { CsvTable } from './csv.ts';
export { parseHeadOrientation, parseMiniscopeTimestamps } from './timestamps.ts';
export {
  LOST_POSITION,
  parseEpochsCsv,
  parseFrameLabels,
  parseMarkersCsv,
  parsePositionCsv,
} from './tables.ts';
export { detectBehaviorFormat, hasColumns } from './detect.ts';
export { sha256Hex } from './hash.ts';
export { BEHAVIOR_FORMATS, BEHAVIOR_ROLES } from './types.ts';
export type {
  BehaviorFormat,
  Epoch,
  FrameLabelColumn,
  FrameLabelKind,
  FrameLabelsTable,
  FrameTimes,
  HeadOrientationTable,
  Marker,
  PositionTable,
} from './types.ts';
