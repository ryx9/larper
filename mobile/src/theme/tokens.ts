export type ThemeMode = "dark" | "light";

export interface ThemePalette {
  canvas: string;
  surface: string;
  elevated: string;
  border: string;
  ink: string;
  secondary: string;
  muted: string;
  sage: string;
  sageSoft: string;
  amber: string;
  amberSoft: string;
  danger: string;
  dangerSoft: string;
  ok: string;
}

export const PALETTES: Record<ThemeMode, ThemePalette> = {
  dark: {
    canvas: "#141516",
    surface: "#1C1E20",
    elevated: "#25282B",
    border: "#303438",
    ink: "#ECEAE4",
    secondary: "#A2A09A",
    muted: "#6F6D68",
    sage: "#5EA398",
    sageSoft: "#1D2F2D",
    amber: "#D97745",
    amberSoft: "#342219",
    danger: "#D46A6A",
    dangerSoft: "#341D1E",
    ok: "#6CA87D",
  },
  light: {
    canvas: "#F5F4F0",
    surface: "#FFFFFD",
    elevated: "#ECEAE4",
    border: "#DAD6CE",
    ink: "#1C1E20",
    secondary: "#525558",
    muted: "#848688",
    sage: "#3D7C72",
    sageSoft: "#E4F0ED",
    amber: "#CC6634",
    amberSoft: "#F9EBE3",
    danger: "#C04E4E",
    dangerSoft: "#F9E7E7",
    ok: "#498A5C",
  },
};
