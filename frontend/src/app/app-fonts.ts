import localFont from "next/font/local";

// The app's only two type families (UI pack 3c: no exceptions, codes too):
// Inter for Latin and digits, Anuphan for Thai (it follows Inter in every
// font stack). Codes, quantities and money use Inter's tabular figures
// (.mono / .tnum in globals.css). The files live in app/fonts (OFL, see
// fonts/README.md); next/font/local serves them from the app itself, so a
// build never downloads fonts from Google. Shared by the root layout and
// global-error (which renders without the root layout).
export const inter = localFont({
  src: "./fonts/Inter-Variable.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-inter",
  display: "swap",
});
export const anuphan = localFont({
  src: "./fonts/Anuphan-Variable.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-anuphan",
  display: "swap",
});

export const fontVariables = `${inter.variable} ${anuphan.variable}`;
