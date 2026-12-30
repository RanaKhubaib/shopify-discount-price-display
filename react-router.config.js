// Dual-host config: Vercel preset only applies on Vercel builds
// (VERCEL=1 is set automatically there). Render/local builds keep the
// default React Router server output used by `react-router-serve`.
import { vercelPreset } from "@vercel/react-router/vite";

export default {
  ssr: true,
  presets: process.env.VERCEL ? [vercelPreset()] : [],
};
