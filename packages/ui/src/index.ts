export { DashboardShell } from './DashboardShell.tsx';
export type { DashboardShellProps } from './DashboardShell.tsx';
export { createDashboardSidebar } from './sidebar-state.ts';
export type { DashboardSidebarState } from './sidebar-state.ts';
export { DashboardPanel } from './DashboardPanel.tsx';
export { VizLayout } from './VizLayout.tsx';
export { CompactHeader } from './CompactHeader.tsx';
export type { CompactHeaderProps } from './CompactHeader.tsx';
export { BackToCalab, calabHomeUrl, CALAB_PUBLIC_URL } from './BackToCalab.tsx';
export type { BackToCalabProps } from './BackToCalab.tsx';
export { LEAVE_MESSAGE, atRisk, confirmLeave, leaveTo, useLeaveGuard } from './leave-guard.ts';
export type { AtRisk } from './leave-guard.ts';
export { CardGrid } from './CardGrid.tsx';
export type { CardGridProps } from './CardGrid.tsx';
export { TutorialPanel } from './TutorialPanel.tsx';
export type { TutorialPanelProps } from './TutorialPanel.tsx';
export { TutorialLauncher } from './TutorialLauncher.tsx';
export type { TutorialLauncherProps } from './TutorialLauncher.tsx';
export { Card } from './Card.tsx';
export type { CardProps } from './Card.tsx';
export { WorkerIndicator } from './WorkerIndicator.tsx';
export { SimulationConfigurator } from './SimulationConfigurator.tsx';
export type { SimulationConfiguratorProps } from './SimulationConfigurator.tsx';
export type { WorkerIndicatorProps } from './WorkerIndicator.tsx';

export { TraceLegend } from './TraceLegend.tsx';
export type { TraceLegendProps, LegendItemConfig } from './TraceLegend.tsx';

export { TabStrip, Tabs, tabId, tabPanelId } from './Tabs.tsx';
export type { TabStripItem, TabStripProps, TabItem, TabsProps } from './Tabs.tsx';
export { SegmentedControl } from './SegmentedControl.tsx';
export type { SegmentedOption, SegmentedControlProps } from './SegmentedControl.tsx';
export { ProgressBar } from './ProgressBar.tsx';
export type { ProgressBarProps, ProgressState } from './ProgressBar.tsx';
export { MetricTile, sparkRange, sparkPath } from './MetricTile.tsx';
export type { SparkLine, MetricTileProps } from './MetricTile.tsx';

export { OKABE_ITO } from './palette.ts';
export { assertRange, pct, rangePosition } from './range.ts';
export type { FixedRange, RangePosition, RangeScale } from './range.ts';
export { isStatusTone, STATUS_ICON, toneColor, toneTint } from './tones.ts';
export type { StageHue, StatusTone, Tone } from './tones.ts';
export { Icon, ICON_NAMES } from './Icon.tsx';
export { ThemeToggle } from './ThemeToggle.tsx';
export type { ThemeToggleProps } from './ThemeToggle.tsx';
export {
  THEMES,
  BASE_THEMES,
  THEME_STORAGE_KEY,
  applyThemeChoice,
  createThemeVersion,
  onThemeChange,
  readThemeChoice,
  resolveCssColor,
  saveThemeChoice,
} from './theme.ts';
export type { Theme, ThemeChoice } from './theme.ts';
export type { IconName, IconProps } from './Icon.tsx';
export { Badge } from './Badge.tsx';
export { HelpTip } from './HelpTip.tsx';
export type { HelpTipProps } from './HelpTip.tsx';
export type { BadgeProps } from './Badge.tsx';
export { StatusNote } from './StatusNote.tsx';
export type { StatusNoteProps } from './StatusNote.tsx';
export { Meter, MeterRow } from './Meter.tsx';
export type { MeterProps, MeterRowProps } from './Meter.tsx';
export { Sparkline } from './Sparkline.tsx';
export type { SparklineProps } from './Sparkline.tsx';
export { SegmentedBar } from './SegmentedBar.tsx';
export type { SegmentPart, SegmentedBarProps } from './SegmentedBar.tsx';
export { RangeBar } from './RangeBar.tsx';
export type { RangeBarProps, RangeDot } from './RangeBar.tsx';
export { Legend } from './Legend.tsx';
export type { LegendItem, LegendProps } from './Legend.tsx';
export { StageTrack, stageFill, stageMeasured } from './StageTrack.tsx';
export type { StageSegment, StageState, StageTrackProps } from './StageTrack.tsx';
export { ParamForm, formatParam, unitText } from './ParamForm.tsx';
export type { ParamFormProps, ParamFieldExtras, ParamSourceTag } from './ParamForm.tsx';
export {
  ProvenanceBadge,
  provenanceKind,
  provenanceLabel,
  provenanceTitle,
} from './ProvenanceBadge.tsx';
export type { ProvenanceBadgeProps, ProvenanceKind } from './ProvenanceBadge.tsx';
export { SettingsSection } from './SettingsSection.tsx';
export type { SettingsSectionProps } from './SettingsSection.tsx';
export { ActionBar } from './ActionBar.tsx';
export type { ActionBarProps } from './ActionBar.tsx';
export { FactTile } from './FactTile.tsx';
export { Dialog } from './Dialog.tsx';
export type { DialogProps, DialogTone } from './Dialog.tsx';
export { Drawer } from './Drawer.tsx';
export type { DrawerProps } from './Drawer.tsx';
export { Menu } from './Menu.tsx';
export { ToastHost, showToast, dismissToast, toasts } from './Toast.tsx';
export type { ToastTone } from './Toast.tsx';
export { ConfirmHost, confirmAction } from './Confirm.tsx';
export type { ConfirmRequest } from './Confirm.tsx';
export type {
  MenuCategory,
  MenuEntry,
  MenuHeader,
  MenuItem,
  MenuMany,
  MenuOne,
  MenuProps,
  MenuSeparator,
} from './Menu.tsx';
export { StepNav } from './StepNav.tsx';
export type { StepNavItem, StepNavProps } from './StepNav.tsx';
export type { FactTileProps } from './FactTile.tsx';
export { DataTable, filterRows, sortRows } from './DataTable.tsx';
export type { DataColumn, DataTableProps } from './DataTable.tsx';
