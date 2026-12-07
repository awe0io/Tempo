import type { ColorSchemeName } from 'react-native';

export type TempoTheme = ReturnType<typeof makeTheme>;
export type TempoPaletteName = 'abyss' | 'legacy';

export function makeTheme(scheme: ColorSchemeName, palette: TempoPaletteName = 'abyss') {
  const dark = scheme === 'dark';
  // A new native palette must agree with launch and the SwiftUI chrome.
  // Older hosts can receive this JS by OTA and still need the old colors.
  const abyss = palette === 'abyss';
  const background = abyss ? (dark ? '#000000' : '#F2F2F7') : (dark ? '#000000' : '#F2F2F7');
  const surface = abyss ? (dark ? '#1C1C1E' : '#FFFFFF') : (dark ? '#1C1C1E' : '#FFFFFF');
  // iOS system blue, as in Settings, Phone and the tab bar.
  const accentFill = abyss ? (dark ? '#0A84FF' : '#007AFF') : '#339CFF';
  return {
    dark,
    background,
    groupedBackground: background,
    groupedSurface: surface,
    surface,
    surfaceElevated: abyss ? (dark ? '#2C2C2E' : '#FFFFFF') : (dark ? '#2C2C2E' : '#FFFFFF'),
    surfaceMuted: abyss ? (dark ? '#282828' : '#DADADA') : (dark ? '#2C2C2E' : '#E5E5EA'),
    text: abyss ? (dark ? '#E4E4E4' : '#0B0B0B') : (dark ? '#F5F5F5' : '#1A1C1F'),
    secondary: abyss ? (dark ? '#A5A5A5' : '#535353') : (dark ? '#A3A3A3' : '#74777C'),
    tertiary: abyss ? (dark ? '#969696' : '#5C5C5C') : (dark ? '#737373' : '#96999E'),
    separator: abyss ? (dark ? '#38383A' : '#E7E7E8') : (dark ? '#38383A' : '#E5E5EA'),
    cardBorder: 'transparent',
    accent: accentFill,
    accentFill,
    onAccent: '#FFFFFF',
    accentSoft: abyss ? (dark ? '#0B1D33' : '#E5F1FF') : (dark ? '#1B2A38' : '#EAF5FF'),
    success: dark ? '#30D158' : '#34C759',
    danger: dark ? '#FF453A' : '#FF3B30',
    warning: dark ? '#FF9F0A' : '#FF9500',
    shadow: '#000000',
  };
}

// Grouped cards follow iOS Settings: 16pt side inset, 26pt corners, 20pt content
// inset, 53pt rows and a 1pt separator that stops 20pt short of both edges.
export const grouped = { inset: 16, content: 20, rowHeight: 53, separator: 1 };
// Settings-style icon tiles: white glyph on a system color.
export const tileColors = {
  blue: '#007AFF', green: '#34C759', indigo: '#5856D6', orange: '#FF9500',
  red: '#FF3B30', gray: '#8E8E93', teal: '#30B0C7', purple: '#AF52DE',
} as const;
export type TileColor = keyof typeof tileColors;

export const radius = { small: 10, medium: 16, card: 26, large: 24, pill: 999 };
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 };
