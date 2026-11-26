import type { ColorSchemeName } from 'react-native';

export type TempoTheme = ReturnType<typeof makeTheme>;

export function makeTheme(scheme: ColorSchemeName | 'light' | 'dark') {
  const dark = scheme === 'dark';
  // iOS base grouped colors. Keep them as strings for navigation and WebView
  // styles, and match the native launch asset so the handoff has no color seam.
  const background = dark ? '#000000' : '#F2F2F7';
  const surface = dark ? '#1C1C1E' : '#FFFFFF';
  return {
    dark,
    background,
    groupedBackground: background,
    groupedSurface: surface,
    surface,
    surfaceElevated: dark ? '#2C2C2E' : '#FFFFFF',
    surfaceMuted: dark ? '#2C2C2E' : '#E5E5EA',
    text: dark ? '#F5F5F5' : '#1A1C1F',
    secondary: dark ? '#A3A3A3' : '#74777C',
    tertiary: dark ? '#737373' : '#96999E',
    separator: dark ? '#38383A' : '#E5E5EA',
    cardBorder: 'transparent',
    accent: '#339CFF',
    accentSoft: dark ? '#1B2A38' : '#EAF5FF',
    success: dark ? '#56C596' : '#34C759',
    danger: dark ? '#FF6B65' : '#FF3B30',
    warning: dark ? '#E8AF57' : '#FF9500',
    shadow: '#000000',
  };
}

export const radius = { small: 10, medium: 16, card: 18, large: 24, pill: 999 };
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 };
