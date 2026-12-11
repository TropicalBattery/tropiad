import { svgTextPath } from "@/lib/creative/fonts";

export type BackgroundStyleId =
  | "premium_studio"
  | "dark_industrial"
  | "clean_light_studio"
  | "spotlight"
  | "abstract_energy"
  | "product_podium"
  | "minimal_editorial"
  | "seasonal_holiday"
  | "brand_awareness_typo"
  | "edu_infographic"
  | "warm_retail"
  | "fleet_b2b_grid";

export function renderBackgroundSvg(params: {
  width: number;
  height: number;
  style: BackgroundStyleId;
  primary: string;
  secondary: string;
  accent: string;
  seasonalAccent?: string | null;
}): Buffer {
  const { width, height, primary, secondary, accent } = params;
  const warm = params.seasonalAccent || "#F2C14E";
  let body = "";

  switch (params.style) {
    case "clean_light_studio":
      body = `
        <defs>
          <radialGradient id="lg" cx="40%" cy="35%" r="70%">
            <stop offset="0%" stop-color="#FFFFFF"/>
            <stop offset="55%" stop-color="#F3F4F6"/>
            <stop offset="100%" stop-color="#E5E7EB"/>
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#lg)"/>
        <rect x="0" y="${height * 0.72}" width="${width}" height="${height * 0.28}" fill="#D1D5DB" fill-opacity="0.45"/>
      `;
      break;
    case "dark_industrial":
      body = `
        <defs>
          <linearGradient id="di" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#121417"/>
            <stop offset="100%" stop-color="${secondary}"/>
          </linearGradient>
          <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
            <path d="M48 0H0V48" fill="none" stroke="${primary}" stroke-opacity="0.08" stroke-width="1"/>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#di)"/>
        <rect width="100%" height="100%" fill="url(#grid)"/>
        <rect x="0" y="0" width="${width * 0.012}" height="${height}" fill="${primary}"/>
      `;
      break;
    case "spotlight":
      body = `
        <defs>
          <radialGradient id="spot" cx="32%" cy="28%" r="68%">
            <stop offset="0%" stop-color="#3A404C"/>
            <stop offset="45%" stop-color="#1A1D24"/>
            <stop offset="100%" stop-color="#070809"/>
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#spot)"/>
        <ellipse cx="${width * 0.35}" cy="${height * 0.78}" rx="${width * 0.28}" ry="${height * 0.06}" fill="#000" fill-opacity="0.45"/>
      `;
      break;
    case "abstract_energy":
      body = `
        <defs>
          <linearGradient id="ae" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stop-color="${secondary}"/>
            <stop offset="100%" stop-color="#0B1220"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#ae)"/>
        <path d="M0 ${height * 0.7} C ${width * 0.25} ${height * 0.55}, ${width * 0.45} ${height * 0.85}, ${width} ${height * 0.4} L ${width} ${height} L 0 ${height} Z" fill="${primary}" fill-opacity="0.18"/>
        <path d="M0 ${height * 0.85} C ${width * 0.3} ${height * 0.7}, ${width * 0.6} ${height * 0.95}, ${width} ${height * 0.65} L ${width} ${height} L 0 ${height} Z" fill="${accent}" fill-opacity="0.16"/>
      `;
      break;
    case "product_podium":
      body = `
        <defs>
          <radialGradient id="pod" cx="50%" cy="30%" r="75%">
            <stop offset="0%" stop-color="#2B303A"/>
            <stop offset="100%" stop-color="${secondary}"/>
          </radialGradient>
          <linearGradient id="stage" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#3A3F49"/>
            <stop offset="100%" stop-color="#15171C"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#pod)"/>
        <ellipse cx="${width * 0.5}" cy="${height * 0.78}" rx="${width * 0.34}" ry="${height * 0.07}" fill="url(#stage)"/>
        <ellipse cx="${width * 0.5}" cy="${height * 0.78}" rx="${width * 0.34}" ry="${height * 0.07}" fill="#000" fill-opacity="0.25"/>
      `;
      break;
    case "minimal_editorial":
      body = `
        <rect width="100%" height="100%" fill="#F7F7F5"/>
        <rect x="0" y="0" width="${width}" height="${height * 0.015}" fill="${primary}"/>
        <rect x="${width * 0.08}" y="${height * 0.12}" width="${width * 0.01}" height="${height * 0.2}" fill="${accent}"/>
      `;
      break;
    case "seasonal_holiday":
      body = `
        <defs>
          <linearGradient id="hol" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${secondary}"/>
            <stop offset="55%" stop-color="#1B2430"/>
            <stop offset="100%" stop-color="${primary}"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#hol)"/>
        ${Array.from({ length: 18 })
          .map((_, i) => {
            const x = ((i * 97) % width);
            const y = ((i * 53) % Math.round(height * 0.55));
            const r = 1.5 + (i % 3);
            return `<circle cx="${x}" cy="${y}" r="${r}" fill="${warm}" fill-opacity="${0.25 + (i % 4) * 0.1}"/>`;
          })
          .join("")}
        <path d="M ${width * 0.78} ${height * 0.08} l 18 48 l -48 -34 l 60 0 l -48 34 z" fill="${warm}" fill-opacity="0.85"/>
      `;
      break;
    case "brand_awareness_typo":
      body = `
        <defs>
          <linearGradient id="ba" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${secondary}"/>
            <stop offset="100%" stop-color="#10131A"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#ba)"/>
        <rect x="${width * 0.08}" y="${height * 0.22}" width="${width * 0.01}" height="${height * 0.45}" fill="${primary}"/>
        <circle cx="${width * 0.82}" cy="${height * 0.28}" r="${Math.min(width, height) * 0.16}" fill="none" stroke="${accent}" stroke-opacity="0.35" stroke-width="3"/>
      `;
      break;
    case "edu_infographic":
      body = `
        <rect width="100%" height="100%" fill="#0F141C"/>
        <rect x="0" y="0" width="${width}" height="${height * 0.18}" fill="#161C26"/>
        <rect x="${width * 0.06}" y="${height * 0.14}" width="${width * 0.12}" height="4" fill="${primary}"/>
      `;
      break;
    case "warm_retail":
      body = `
        <defs>
          <radialGradient id="wr" cx="42%" cy="28%" r="78%">
            <stop offset="0%" stop-color="#F7F1E8"/>
            <stop offset="55%" stop-color="#E8DFD2"/>
            <stop offset="100%" stop-color="#D4C4B0"/>
          </radialGradient>
          <linearGradient id="surface" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#CDBBA5" stop-opacity="0"/>
            <stop offset="100%" stop-color="#B79F86" stop-opacity="0.55"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#wr)"/>
        <rect x="0" y="${height * 0.62}" width="${width}" height="${height * 0.38}" fill="url(#surface)"/>
      `;
      break;
    case "fleet_b2b_grid":
      body = `
        <defs>
          <linearGradient id="fb" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0B1220"/>
            <stop offset="100%" stop-color="#1A2333"/>
          </linearGradient>
          <pattern id="finegrid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" fill="none" stroke="${warm}" stroke-opacity="0.14" stroke-width="1"/>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#fb)"/>
        <rect width="100%" height="100%" fill="url(#finegrid)"/>
        <rect x="${width * 0.06}" y="${height * 0.12}" width="${width * 0.014}" height="${height * 0.42}" fill="${warm}"/>
        <rect x="${width * 0.06}" y="${height * 0.72}" width="${width * 0.22}" height="3" fill="${primary}" fill-opacity="0.9"/>
        ${svgTextPath({
          text: "FLEET SUPPLY",
          x: width * 0.08,
          y: height * 0.68,
          fontSize: Math.round(height * 0.028),
          fontWeight: 700,
          fill: warm,
          fillOpacity: 0.55,
        })}
      `;
      break;
    case "premium_studio":
    default:
      body = `
        <defs>
          <radialGradient id="ps" cx="38%" cy="30%" r="72%">
            <stop offset="0%" stop-color="#2F3540"/>
            <stop offset="50%" stop-color="#171A20"/>
            <stop offset="100%" stop-color="#08090B"/>
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#ps)"/>
      `;
      break;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return Buffer.from(svg);
}
