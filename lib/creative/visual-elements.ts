import { svgTextPath } from "@/lib/creative/fonts";

export type VisualTopicId =
  | "fleet_commercial"
  | "battery_health"
  | "heat_climate"
  | "short_trips"
  | "terminals_maintenance"
  | "solar_power"
  | "road_readiness"
  | "seasonal_festive";

/**
 * Select the most relevant meaningful visual topic for a concept or slide
 * based on its actual marketing copy (never arbitrary decorative shapes).
 */
export function selectVisualTopic(text: string): VisualTopicId {
  const lower = text.toLowerCase();
  if (
    /\b(fleet|commercial|truck|van|logistics|delivery|depot|downtime|b2b|dispatch|uptime)\b/.test(
      lower
    )
  ) {
    return "fleet_commercial";
  }
  if (
    /\b(solar|inverter|backup|outage|grid|panel|home power|generator)\b/.test(
      lower
    )
  ) {
    return "solar_power";
  }
  if (
    /\b(heat|tropical|temperature|hot|summer|evaporat|sun|climate|hood heat)\b/.test(
      lower
    )
  ) {
    return "heat_climate";
  }
  if (
    /\b(short trip|short-trip|commute|stop[- ]and[- ]go|alternator|recharge|idling|city driving)\b/.test(
      lower
    )
  ) {
    return "short_trips";
  }
  if (
    /\b(terminal|corrosion|cable|clamp|clean|inspect|check|maintenance|mechanic|service|fluid|brake|oil)\b/.test(
      lower
    )
  ) {
    return "terminals_maintenance";
  }
  if (
    /\b(christmas|grand market|holiday|festive|season|celebrat|new year|gift)\b/.test(
      lower
    )
  ) {
    return "seasonal_festive";
  }
  if (
    /\b(road|highway|trip|drive|driver|journey|travel|morning start|ignition)\b/.test(
      lower
    )
  ) {
    return "road_readiness";
  }
  return "battery_health";
}

export type MiniIconKind =
  | "bolt"
  | "thermo"
  | "wrench"
  | "shield"
  | "truck"
  | "gauge"
  | "route"
  | "sun";

export function selectMiniIconForTip(tip: string, fallbackIndex: number): MiniIconKind {
  const lower = tip.toLowerCase();
  if (/\b(fleet|truck|van|commercial|depot)\b/.test(lower)) return "truck";
  if (/\b(heat|hot|temp|sun|climate|tropical)\b/.test(lower)) return "thermo";
  if (/\b(terminal|clean|corros|cable|wrench|fluid|service|inspect)\b/.test(lower)) {
    return "wrench";
  }
  if (/\b(trip|road|drive|commute|route|highway)\b/.test(lower)) return "route";
  if (/\b(volt|test|gauge|meter|cca|crank|check)\b/.test(lower)) return "gauge";
  if (/\b(solar|panel|inverter|sunlight)\b/.test(lower)) return "sun";
  if (/\b(power|charge|battery|start|alternator|energy)\b/.test(lower)) return "bolt";
  const cycle: MiniIconKind[] = ["bolt", "shield", "gauge", "wrench"];
  return cycle[fallbackIndex % cycle.length]!;
}

/**
 * Crisp 24x24-normalized vector icon centered at (cx, cy) with radius `r`.
 * Pure SVG paths — zero OS font dependencies.
 */
export function renderMiniIconSvg(params: {
  kind: MiniIconKind;
  cx: number;
  cy: number;
  r: number;
  stroke: string;
}): string {
  const { cx, cy, r, stroke } = params;
  const s = r * 0.58;
  switch (params.kind) {
    case "bolt":
      return `<path d="M ${cx + s * 0.15} ${cy - s} L ${cx - s * 0.65} ${cy + s * 0.1} L ${cx - s * 0.05} ${cy + s * 0.1} L ${cx - s * 0.25} ${cy + s} L ${cx + s * 0.65} ${cy - s * 0.12} L ${cx + s * 0.05} ${cy - s * 0.12} Z" fill="${stroke}"/>`;
    case "thermo":
      return `<rect x="${cx - s * 0.22}" y="${cy - s * 0.95}" width="${s * 0.44}" height="${s * 1.25}" rx="${s * 0.22}" fill="none" stroke="${stroke}" stroke-width="2.4"/>
        <circle cx="${cx}" cy="${cy + s * 0.55}" r="${s * 0.42}" fill="${stroke}"/>
        <line x1="${cx}" y1="${cy - s * 0.35}" x2="${cx}" y2="${cy + s * 0.35}" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round"/>`;
    case "wrench":
      return `<path d="M ${cx - s * 0.75} ${cy + s * 0.75} L ${cx + s * 0.18} ${cy - s * 0.18}" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="${cx + s * 0.42}" cy="${cy - s * 0.42}" r="${s * 0.42}" fill="none" stroke="${stroke}" stroke-width="2.5"/>`;
    case "truck":
      return `<rect x="${cx - s * 0.95}" y="${cy - s * 0.45}" width="${s * 1.2}" height="${s * 0.85}" rx="2.5" fill="none" stroke="${stroke}" stroke-width="2.3"/>
        <path d="M ${cx + s * 0.25} ${cy - s * 0.2} L ${cx + s * 0.75} ${cy - s * 0.2} L ${cx + s * 0.95} ${cy + s * 0.12} L ${cx + s * 0.95} ${cy + s * 0.4} L ${cx + s * 0.25} ${cy + s * 0.4} Z" fill="none" stroke="${stroke}" stroke-width="2.3" stroke-linejoin="round"/>
        <circle cx="${cx - s * 0.5}" cy="${cy + s * 0.52}" r="${s * 0.22}" fill="${stroke}"/>
        <circle cx="${cx + s * 0.58}" cy="${cy + s * 0.52}" r="${s * 0.22}" fill="${stroke}"/>`;
    case "gauge":
      return `<path d="M ${cx - s * 0.85} ${cy + s * 0.35} A ${s * 0.88} ${s * 0.88} 0 1 1 ${cx + s * 0.85} ${cy + s * 0.35}" fill="none" stroke="${stroke}" stroke-width="2.6" stroke-linecap="round"/>
        <line x1="${cx}" y1="${cy + s * 0.25}" x2="${cx + s * 0.52}" y2="${cy - s * 0.35}" stroke="${stroke}" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="${cx}" cy="${cy + s * 0.28}" r="${s * 0.18}" fill="${stroke}"/>`;
    case "route":
      return `<path d="M ${cx - s * 0.75} ${cy + s * 0.55} C ${cx - s * 0.75} ${cy - s * 0.45}, ${cx + s * 0.75} ${cy + s * 0.45}, ${cx + s * 0.75} ${cy - s * 0.55}" fill="none" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round"/>
        <circle cx="${cx - s * 0.75}" cy="${cy + s * 0.55}" r="${s * 0.22}" fill="${stroke}"/>
        <circle cx="${cx + s * 0.75}" cy="${cy - s * 0.55}" r="${s * 0.22}" fill="${stroke}"/>`;
    case "sun":
      return `<circle cx="${cx}" cy="${cy}" r="${s * 0.42}" fill="${stroke}"/>
        <path d="M ${cx} ${cy - s * 0.92} V ${cy - s * 0.65} M ${cx} ${cy + s * 0.65} V ${cy + s * 0.92} M ${cx - s * 0.92} ${cy} H ${cx - s * 0.65} M ${cx + s * 0.65} ${cy} H ${cx + s * 0.92}" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round"/>`;
    case "shield":
    default:
      return `<path d="M ${cx} ${cy - s * 0.9} L ${cx + s * 0.75} ${cy - s * 0.55} V ${cy + s * 0.1} C ${cx + s * 0.75} ${cy + s * 0.58}, ${cx + s * 0.35} ${cy + s * 0.82}, ${cx} ${cy + s * 0.95} C ${cx - s * 0.35} ${cy + s * 0.82}, ${cx - s * 0.75} ${cy + s * 0.58}, ${cx - s * 0.75} ${cy + s * 0.1} V ${cy - s * 0.55} Z" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M ${cx - s * 0.32} ${cy + s * 0.02} L ${cx - s * 0.06} ${cy + s * 0.28} L ${cx + s * 0.38} ${cy - s * 0.24}" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
}

/**
 * Render a rich, concept-relevant vector illustration / technical diagram inside
 * the specified rectangle `(x, y, w, h)` for educational and carousel slides.
 * Uses pure SVG paths + bundled Roboto vector paths (zero OS fonts).
 */
export function renderTopicIllustrationSvg(params: {
  topic: VisualTopicId;
  box: { x: number; y: number; w: number; h: number };
  primary: string;
  accent: string;
}): string {
  const { box, primary, accent } = params;
  const cx = Math.round(box.x + box.w / 2);
  const cy = Math.round(box.y + box.h / 2);
  const unit = Math.min(box.w, box.h);

  // Subtle architectural framing card with soft inner glow
  const card = `
    <rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="28" fill="#131924" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.11" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="${Math.round(unit * 0.38)}" fill="${primary}" fill-opacity="0.11"/>
  `;

  switch (params.topic) {
    case "fleet_commercial": {
      const truckW = Math.round(box.w * 0.54);
      const truckH = Math.round(box.h * 0.34);
      const tx = cx - Math.round(truckW * 0.52);
      const ty = cy - Math.round(truckH * 0.55);
      const cabW = Math.round(truckW * 0.28);
      const boxW = truckW - cabW - 10;
      const wheelR = Math.round(unit * 0.07);
      const barY = ty + truckH + Math.round(box.h * 0.14);
      const barW = Math.round(box.w * 0.72);
      const barX = cx - Math.round(barW / 2);
      return `${card}
        <!-- Commercial box truck silhouette -->
        <rect x="${tx}" y="${ty}" width="${boxW}" height="${truckH}" rx="12" fill="#1F2937" stroke="#E2E8F0" stroke-width="3.5"/>
        <rect x="${tx + 18}" y="${ty + 18}" width="${Math.round(boxW * 0.42)}" height="10" rx="5" fill="${primary}"/>
        <rect x="${tx + 18}" y="${ty + 38}" width="${Math.round(boxW * 0.28)}" height="6" rx="3" fill="${accent}" fill-opacity="0.85"/>
        <path d="M ${tx + boxW + 10} ${ty + Math.round(truckH * 0.24)} L ${tx + boxW + Math.round(cabW * 0.68)} ${ty + Math.round(truckH * 0.24)} L ${tx + boxW + cabW + 10} ${ty + Math.round(truckH * 0.56)} L ${tx + boxW + cabW + 10} ${ty + truckH} L ${tx + boxW + 10} ${ty + truckH} Z" fill="#273244" stroke="#E2E8F0" stroke-width="3.5" stroke-linejoin="round"/>
        <path d="M ${tx + boxW + 22} ${ty + Math.round(truckH * 0.34)} L ${tx + boxW + Math.round(cabW * 0.62)} ${ty + Math.round(truckH * 0.34)} L ${tx + boxW + cabW - 2} ${ty + Math.round(truckH * 0.56)} L ${tx + boxW + 22} ${ty + Math.round(truckH * 0.56)} Z" fill="${accent}" fill-opacity="0.32"/>
        <circle cx="${tx + Math.round(boxW * 0.24)}" cy="${ty + truckH + 4}" r="${wheelR}" fill="#0B0F17" stroke="#E2E8F0" stroke-width="4"/>
        <circle cx="${tx + Math.round(boxW * 0.24)}" cy="${ty + truckH + 4}" r="${Math.round(wheelR * 0.4)}" fill="${primary}"/>
        <circle cx="${tx + boxW + Math.round(cabW * 0.55)}" cy="${ty + truckH + 4}" r="${wheelR}" fill="#0B0F17" stroke="#E2E8F0" stroke-width="4"/>
        <circle cx="${tx + boxW + Math.round(cabW * 0.55)}" cy="${ty + truckH + 4}" r="${Math.round(wheelR * 0.4)}" fill="${primary}"/>
        <!-- Uptime readiness meter -->
        <rect x="${barX}" y="${barY}" width="${barW}" height="14" rx="7" fill="#1F2937"/>
        <rect x="${barX}" y="${barY}" width="${Math.round(barW * 0.86)}" height="14" rx="7" fill="${primary}"/>
        ${svgTextPath({
          text: "FLEET UPTIME CHECK",
          x: cx,
          y: barY + 42,
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "heat_climate": {
      const sunX = cx - Math.round(box.w * 0.16);
      const sunY = cy - Math.round(box.h * 0.08);
      const sunR = Math.round(unit * 0.14);
      const batX = cx + Math.round(box.w * 0.06);
      const batY = cy - Math.round(unit * 0.15);
      const batW = Math.round(unit * 0.34);
      const batH = Math.round(unit * 0.28);
      return `${card}
        <!-- Tropical heat sun + rays -->
        <circle cx="${sunX}" cy="${sunY}" r="${Math.round(sunR * 1.45)}" fill="${accent}" fill-opacity="0.16"/>
        <circle cx="${sunX}" cy="${sunY}" r="${sunR}" fill="${accent}"/>
        ${Array.from({ length: 8 })
          .map((_, idx) => {
            const ang = (idx * Math.PI) / 4;
            const x1 = sunX + Math.round(Math.cos(ang) * (sunR + 10));
            const y1 = sunY + Math.round(Math.sin(ang) * (sunR + 10));
            const x2 = sunX + Math.round(Math.cos(ang) * (sunR + 24));
            const y2 = sunY + Math.round(Math.sin(ang) * (sunR + 24));
            return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${accent}" stroke-width="4" stroke-linecap="round"/>`;
          })
          .join("")}
        <!-- Heat stress wave into battery housing -->
        <path d="M ${sunX + sunR + 30} ${sunY - 12} Q ${cx - 8} ${sunY - 26}, ${batX - 12} ${sunY - 8}" fill="none" stroke="${primary}" stroke-width="4" stroke-linecap="round"/>
        <path d="M ${sunX + sunR + 30} ${sunY + 12} Q ${cx - 8} ${sunY - 2}, ${batX - 12} ${sunY + 16}" fill="none" stroke="${accent}" stroke-width="4" stroke-linecap="round"/>
        <!-- Battery schematic -->
        <rect x="${batX + 20}" y="${batY - 14}" width="26" height="14" rx="4" fill="#94A3B8"/>
        <rect x="${batX + batW - 46}" y="${batY - 14}" width="26" height="14" rx="4" fill="${primary}"/>
        <rect x="${batX}" y="${batY}" width="${batW}" height="${batH}" rx="14" fill="#1E293B" stroke="#E2E8F0" stroke-width="3.5"/>
        <rect x="${batX + 16}" y="${batY + Math.round(batH * 0.56)}" width="${batW - 32}" height="${Math.round(batH * 0.28)}" rx="8" fill="${primary}" fill-opacity="0.88"/>
        ${svgTextPath({
          text: "HEAT STRESS IMPACT",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "short_trips": {
      const leftX = box.x + Math.round(box.w * 0.18);
      const rightX = box.x + Math.round(box.w * 0.82);
      const trackY = cy - Math.round(box.h * 0.05);
      return `${card}
        <!-- Stop-and-go short route diagram -->
        <path d="M ${leftX} ${trackY + 34} C ${leftX + 80} ${trackY - 70}, ${rightX - 80} ${trackY + 90}, ${rightX} ${trackY - 24}" fill="none" stroke="#334155" stroke-width="10" stroke-linecap="round"/>
        <path d="M ${leftX} ${trackY + 34} C ${leftX + 80} ${trackY - 70}, ${rightX - 80} ${trackY + 90}, ${rightX} ${trackY - 24}" fill="none" stroke="${accent}" stroke-width="4" stroke-dasharray="14 12" stroke-linecap="round"/>
        <circle cx="${leftX}" cy="${trackY + 34}" r="18" fill="${primary}" stroke="#FFFFFF" stroke-width="3"/>
        <circle cx="${cx}" cy="${trackY + 6}" r="16" fill="#1E293B" stroke="${accent}" stroke-width="4"/>
        <circle cx="${rightX}" cy="${trackY - 24}" r="18" fill="#22C55E" stroke="#FFFFFF" stroke-width="3"/>
        ${renderMiniIconSvg({ kind: "bolt", cx, cy: trackY + 6, r: 16, stroke: accent })}
        ${svgTextPath({
          text: "SHORT TRIPS  ·  RECHARGE CYCLE",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(14, Math.round(unit * 0.048)),
          fontWeight: 700,
          letterSpacing: 1.8,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "terminals_maintenance": {
      const bw = Math.round(unit * 0.56);
      const bh = Math.round(unit * 0.34);
      const bx = cx - Math.round(bw / 2);
      const by = cy - Math.round(bh * 0.45);
      return `${card}
        <!-- Battery top + terminal inspection posts -->
        <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="18" fill="#1E293B" stroke="#E2E8F0" stroke-width="3.5"/>
        <circle cx="${bx + Math.round(bw * 0.25)}" cy="${by - 20}" r="22" fill="${primary}" stroke="#FFFFFF" stroke-width="3"/>
        <circle cx="${bx + Math.round(bw * 0.75)}" cy="${by - 20}" r="22" fill="#334155" stroke="#E2E8F0" stroke-width="3"/>
        ${svgTextPath({
          text: "+",
          x: bx + Math.round(bw * 0.25),
          y: by - 11,
          fontSize: 28,
          fontWeight: 800,
          fill: "#FFFFFF",
          anchor: "middle",
        })}
        ${svgTextPath({
          text: "−",
          x: bx + Math.round(bw * 0.75),
          y: by - 11,
          fontSize: 28,
          fontWeight: 800,
          fill: "#FFFFFF",
          anchor: "middle",
        })}
        <!-- Clean check indicator -->
        <circle cx="${cx}" cy="${by + Math.round(bh / 2)}" r="34" fill="#22C55E" fill-opacity="0.18" stroke="#22C55E" stroke-width="3"/>
        <path d="M ${cx - 14} ${by + Math.round(bh / 2)} L ${cx - 3} ${by + Math.round(bh / 2) + 12} L ${cx + 16} ${by + Math.round(bh / 2) - 12}" fill="none" stroke="#22C55E" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
        ${svgTextPath({
          text: "CLEAN TERMINALS & CHECK",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.05)),
          fontWeight: 700,
          letterSpacing: 2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "solar_power": {
      const pw = Math.round(unit * 0.56);
      const ph = Math.round(unit * 0.32);
      const px = cx - Math.round(pw / 2);
      const py = cy - Math.round(ph * 0.6);
      return `${card}
        <!-- Solar panel grid -->
        <polygon points="${px + 24},${py} ${px + pw - 24},${py} ${px + pw},${py + ph} ${px},${py + ph}" fill="#1E3A5F" stroke="#93C5FD" stroke-width="3.5" stroke-linejoin="round"/>
        <line x1="${cx}" y1="${py}" x2="${cx}" y2="${py + ph}" stroke="#93C5FD" stroke-opacity="0.55" stroke-width="2.5"/>
        <line x1="${px + 12}" y1="${py + Math.round(ph / 2)}" x2="${px + pw - 12}" y2="${py + Math.round(ph / 2)}" stroke="#93C5FD" stroke-opacity="0.55" stroke-width="2.5"/>
        <circle cx="${px + pw - 12}" cy="${py - 28}" r="22" fill="${accent}"/>
        ${svgTextPath({
          text: "CLEAN BACKUP POWER",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "road_readiness": {
      const rw = Math.round(box.w * 0.68);
      const rx = cx - Math.round(rw / 2);
      const topY = cy - Math.round(box.h * 0.24);
      const botY = cy + Math.round(box.h * 0.2);
      return `${card}
        <!-- Perspective highway + readiness beacon -->
        <path d="M ${cx - 38} ${topY} L ${cx + 38} ${topY} L ${rx + rw} ${botY} L ${rx} ${botY} Z" fill="#1E293B" stroke="#475569" stroke-width="2.5"/>
        <line x1="${cx}" y1="${topY + 12}" x2="${cx}" y2="${botY - 10}" stroke="${accent}" stroke-width="5" stroke-dasharray="16 14" stroke-linecap="round"/>
        <circle cx="${cx}" cy="${topY - 22}" r="26" fill="${primary}" fill-opacity="0.22" stroke="${primary}" stroke-width="3"/>
        ${renderMiniIconSvg({ kind: "shield", cx, cy: topY - 22, r: 22, stroke: "#FFFFFF" })}
        ${svgTextPath({
          text: "ROAD-READY CONFIDENCE",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "seasonal_festive": {
      const rOuter = Math.round(unit * 0.24);
      return `${card}
        <circle cx="${cx}" cy="${cy - 18}" r="${rOuter}" fill="${primary}" fill-opacity="0.2" stroke="${accent}" stroke-width="3" stroke-opacity="0.75"/>
        <circle cx="${cx}" cy="${cy - 18}" r="${Math.round(rOuter * 0.65)}" fill="#1B2230" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="2"/>
        ${renderMiniIconSvg({ kind: "bolt", cx, cy: cy - 18, r: Math.round(rOuter * 0.55), stroke: accent })}
        ${svgTextPath({
          text: "POWER THE SEASON",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }

    case "battery_health":
    default: {
      const radius = Math.round(unit * 0.26);
      const gaugeCy = cy + 12;
      return `${card}
        <!-- Voltage / battery health arc gauge -->
        <path d="M ${cx - radius} ${gaugeCy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${gaugeCy}" fill="none" stroke="#1F2937" stroke-width="18" stroke-linecap="round"/>
        <path d="M ${cx - radius} ${gaugeCy} A ${radius} ${radius} 0 0 1 ${cx + Math.round(radius * 0.58)} ${gaugeCy - Math.round(radius * 0.81)}" fill="none" stroke="${primary}" stroke-width="18" stroke-linecap="round"/>
        <path d="M ${cx + Math.round(radius * 0.66)} ${gaugeCy - Math.round(radius * 0.75)} A ${radius} ${radius} 0 0 1 ${cx + radius} ${gaugeCy}" fill="none" stroke="#22C55E" stroke-width="18" stroke-linecap="round"/>
        <line x1="${cx}" y1="${gaugeCy}" x2="${cx + Math.round(radius * 0.52)}" y2="${gaugeCy - Math.round(radius * 0.52)}" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"/>
        <circle cx="${cx}" cy="${gaugeCy}" r="11" fill="${accent}"/>
        ${svgTextPath({
          text: "BATTERY HEALTH CHECK",
          x: cx,
          y: box.y + box.h - Math.round(box.h * 0.14),
          fontSize: Math.max(15, Math.round(unit * 0.052)),
          fontWeight: 700,
          letterSpacing: 2.2,
          fill: "#CBD5E1",
          anchor: "middle",
        })}
      `;
    }
  }
}

/**
 * Render a subtle, consistent carousel progress + swipe indicator bar at the
 * bottom of carousel slides (omitting the swipe arrow on the final CTA slide).
 */
export function renderCarouselNavigationFooterSvg(params: {
  width: number;
  height: number;
  slideIndex: number;
  totalSlides: number;
  primary: string;
  showSwipeCue: boolean;
}): string {
  const { width, height, slideIndex, totalSlides, primary, showSwipeCue } = params;
  const safeBottom = Math.round(height * 0.048);
  const y = height - safeBottom;
  const count = Math.max(2, Math.min(10, totalSlides));
  const dotSpacing = 22;
  const startX = Math.round(width * 0.075);

  const dots = Array.from({ length: count })
    .map((_, idx) => {
      const isActive = idx === slideIndex;
      const cx = startX + idx * dotSpacing;
      return isActive
        ? `<rect x="${cx - 10}" y="${y - 4}" width="20" height="8" rx="4" fill="${primary}"/>`
        : `<circle cx="${cx}" cy="${y}" r="4" fill="#FFFFFF" fill-opacity="0.34"/>`;
    })
    .join("");

  if (!showSwipeCue) {
    return dots;
  }

  const pillW = 148;
  const pillH = 38;
  const pillX = width - Math.round(width * 0.075) - pillW;
  const pillY = y - Math.round(pillH / 2);
  const labelPath = svgTextPath({
    text: "SWIPE",
    x: pillX + 24,
    y: pillY + 25,
    fontSize: 16,
    fontWeight: 700,
    letterSpacing: 2,
    fill: "#F8FAFC",
    anchor: "start",
  });

  return `${dots}
    <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="19" fill="#0F172A" fill-opacity="0.72" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="1.5"/>
    ${labelPath}
    <path d="M ${pillX + pillW - 36} ${y} L ${pillX + pillW - 20} ${y} M ${pillX + pillW - 26} ${y - 6} L ${pillX + pillW - 19} ${y} L ${pillX + pillW - 26} ${y + 6}" fill="none" stroke="${primary}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  `;
}
