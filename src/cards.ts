import { Resvg, initWasm } from "@resvg/resvg-wasm";
// @ts-expect-error Bundled as WebAssembly.Module by Wrangler and as a file path string in Bun.
import resvgWasmAsset from "@resvg/resvg-wasm/index_bg.wasm";
// @ts-expect-error Bundled as ArrayBuffer by Wrangler (.bin rule) and as a file path string in Bun.
import ibmPlexMonoSemiBoldAsset from "./fonts/IBMPlexMono-SemiBold.ttf.bin";
// @ts-expect-error Bundled as ArrayBuffer by Wrangler (.bin rule) and as a file path string in Bun.
import ibmPlexSansBoldAsset from "./fonts/IBMPlexSans-Bold.ttf.bin";
// @ts-expect-error Bundled as ArrayBuffer by Wrangler (.bin rule) and as a file path string in Bun.
import ibmPlexSansRegularAsset from "./fonts/IBMPlexSans-Regular.ttf.bin";
import { MODELS } from "./config.ts";
import type { ModelPulse, PulseSnapshot, PulseStatus, ReceiptPost } from "./types.ts";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const RECEIPT_BUCKET_PATTERN = /^\d{8}-\d{4}$/;

interface StatusPalette {
  accent: string;
  tint: string;
  ink: string;
  badgeText: string;
}

const STATUS_PALETTE: Record<PulseStatus, StatusPalette> = {
  green: { accent: "#2dd4bf", tint: "#102a2c", ink: "#5eead4", badgeText: "#0b1117" },
  yellow: { accent: "#fbbf24", tint: "#2c2411", ink: "#fde68a", badgeText: "#0b1117" },
  red: { accent: "#fb7185", tint: "#2c151c", ink: "#fda4af", badgeText: "#0b1117" },
  unknown: { accent: "#9eb0c2", tint: "#16212d", ink: "#cbd5e1", badgeText: "#0b1117" },
};

const SLUG_MAP: Record<string, { id: ModelPulse["id"]; redirect?: boolean }> = {
  claude: { id: "claude" },
  chatgpt: { id: "chatgpt" },
  gemini: { id: "gemini" },
  deepseek: { id: "deepseek" },
  codex: { id: "chatgpt", redirect: true },
};

let wasmReadyPromise: Promise<void> | null = null;
let fontBuffersPromise: Promise<Uint8Array[]> | null = null;

export function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(url: string): string {
  const trimmed = String(url || "").trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return "#";
}

function escapeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

export function formatReceiptBucket(date: Date = new Date()): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(Math.floor(date.getUTCMinutes() / 15) * 15).padStart(2, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}`;
}

export function sanitizeReceiptBucket(raw: string | null | undefined, now: Date = new Date()): string {
  if (typeof raw === "string" && RECEIPT_BUCKET_PATTERN.test(raw)) {
    const yyyy = Number(raw.slice(0, 4));
    const mm = Number(raw.slice(4, 6));
    const dd = Number(raw.slice(6, 8));
    const hh = Number(raw.slice(9, 11));
    const min = Number(raw.slice(11, 13));
    if (min % 15 === 0 && min < 60 && hh < 24 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const parsedMs = Date.UTC(yyyy, mm - 1, dd, hh, min);
      const check = new Date(parsedMs);
      const validCalendar =
        check.getUTCFullYear() === yyyy &&
        check.getUTCMonth() === mm - 1 &&
        check.getUTCDate() === dd &&
        check.getUTCHours() === hh &&
        check.getUTCMinutes() === min;
      const nowMs = now.getTime();
      const withinWindow = parsedMs >= nowMs - 24 * 3600 * 1000 && parsedMs <= nowMs + 15 * 60 * 1000;
      if (validCalendar && withinWindow) {
        return raw;
      }
    }
  }
  return formatReceiptBucket(now);
}

export function resolveModelSlug(slug: string): { id: ModelPulse["id"]; redirect?: boolean } | null {
  const key = String(slug || "").trim().toLowerCase();
  const hit = SLUG_MAP[key];
  return hit ? { ...hit } : null;
}

function formatUtcTimestamp(iso: string | undefined): string {
  const parsed = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

function formatRelativeAge(unixSec: number, referenceIso?: string): string {
  const refMs = referenceIso ? Date.parse(referenceIso) : Date.now();
  const refSec = Number.isNaN(refMs) ? Math.floor(Date.now() / 1000) : Math.floor(refMs / 1000);
  const diffSec = Math.max(0, refSec - unixSec);
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function truncateAtWord(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const limit = Math.max(1, maxChars - 3);
  const slice = text.slice(0, limit);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(limit * 0.45) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,.;:-]+$/, "")}...`;
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words.length === 0) return [];

  const lines: string[] = [];
  let current = "";

  for (let i = 0; i < words.length; i++) {
    let word = words[i];
    if (word.length > maxChars) {
      word = `${word.slice(0, Math.max(1, maxChars - 3))}...`;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }

    if (lines.length === maxLines - 1) {
      const remaining = current ? `${current} ${word}` : word;
      lines.push(truncateAtWord(remaining, maxChars));
      return lines;
    }

    if (current) lines.push(current);
    current = word;
  }

  if (current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = last.length + 3 <= maxChars ? `${last}...` : truncateAtWord(last, maxChars);
    }
  }

  return lines.slice(0, maxLines);
}

function estimateTextWidth(text: string, charWidth: number): number {
  return Math.ceil(text.length * charWidth);
}

function categoryLabel(cat: ReceiptPost["category"]): string {
  if (cat === "nerf") return "nerf / dumb";
  if (cat === "outage") return "outage / slow";
  return "good vibes";
}

function formatBaselineMetric(baselineRatio: number | null | undefined): string {
  if (typeof baselineRatio === "number" && Number.isFinite(baselineRatio)) {
    return baselineRatio.toFixed(1) + "x 14d baseline";
  }
  return "14d baseline building";
}

function formatOfficialMetric(model: ModelPulse): string {
  if (model.officialStatus && model.officialStatus.description) {
    return `Official: ${model.officialStatus.description}`;
  }
  return "Official status: unavailable";
}

export function renderCardSvg(model: ModelPulse, snapshot: PulseSnapshot): string {
  const palette = STATUS_PALETTE[model.status] ?? STATUS_PALETTE.unknown;
  const totalScanned = model.counts?.totalScanned ?? 0;
  const totalComplaints = (model.counts?.nerfReports ?? 0) + (model.counts?.outageReports ?? 0);
  const sampleText = `n=${totalScanned} posts (24h)`;
  const complaintsText = `${totalComplaints} complaints`;
  const baselineText = formatBaselineMetric(model.baselineRatio);
  const officialFull = formatOfficialMetric(model);
  const officialLines = wrapText(officialFull, 30, 2);

  const verdictText = model.verdict || "Unknown";
  const verdictWidth = Math.min(340, Math.max(168, estimateTextWidth(verdictText, 13.5) + 64));
  const verdictX = 1124 - verdictWidth;

  const showThemes =
    (model.status === "yellow" ||
      model.status === "red" ||
      model.communityStatus === "yellow" ||
      model.communityStatus === "red") &&
    Array.isArray(model.topThemes) &&
    model.topThemes.length > 0;

  let themesSvg = "";
  if (showThemes) {
    let cursorX = 76;
    const maxRight = 1124;
    const pills: string[] = [];
    for (const rawTheme of model.topThemes.slice(0, 3)) {
      const theme = rawTheme.length > 32 ? `${rawTheme.slice(0, 29)}...` : rawTheme;
      const pillW = Math.min(340, estimateTextWidth(theme, 9.2) + 32);
      if (cursorX + pillW > maxRight) break;
      pills.push(
        `<rect x="${cursorX}" y="356" width="${pillW}" height="34" rx="8" fill="#080d12" stroke="#213040" stroke-width="1.5" />` +
          `<text x="${cursorX + 16}" y="378" fill="#cbd5e1" font-family="IBM Plex Mono, monospace" font-size="14" font-weight="600">${escapeXml(theme)}</text>`,
      );
      cursorX += pillW + 12;
    }
    themesSvg = pills.join("\n    ");
  }

  const summaryStartY = showThemes ? 430 : 398;
  const summaryLines = wrapText(model.summary || "", 76, showThemes ? 2 : 3);
  const summarySvg = summaryLines
    .map(
      (line, idx) =>
        `<text x="76" y="${summaryStartY + idx * 34}" fill="#ecf2f8" font-family="IBM Plex Sans, sans-serif" font-size="23" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("\n    ");

  const updatedUtc = formatUtcTimestamp(snapshot?.generatedAt || model.dataAsOf);
  const footerLine1 = `Updated ${updatedUtc} · 24h ${model.source === "hackernews" ? "Hacker News" : "Reddit"} chatter vs 14d baseline · Not a benchmark`;
  const footerLine2 = "isitlobotomized.automadic.ai · Reasonably... cool.";

  const officialValueSvg =
    officialLines.length <= 1
      ? `<text x="844" y="302" fill="#ecf2f8" font-family="IBM Plex Mono, monospace" font-size="15" font-weight="600">${escapeXml(officialLines[0] || officialFull)}</text>`
      : officialLines
          .map(
            (line, i) =>
              `<text x="844" y="${294 + i * 20}" fill="#ecf2f8" font-family="IBM Plex Mono, monospace" font-size="14" font-weight="600">${escapeXml(line)}</text>`,
          )
          .join("\n    ");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${escapeXml(`${model.name} status: ${verdictText}`)}">`,
    `  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#0b1117" />`,
    `  <rect x="36" y="30" width="1128" height="570" rx="16" fill="#111922" stroke="#213040" stroke-width="2" />`,
    `  <rect x="36" y="30" width="8" height="570" rx="4" fill="${palette.accent}" />`,
    ``,
    `  <!-- Header -->`,
    `  <circle cx="84" cy="72" r="5" fill="#FF5A1F" />`,
    `  <text x="100" y="79" fill="#ecf2f8" font-family="IBM Plex Sans, sans-serif" font-size="22" font-weight="700">Is It Lobotomized?</text>`,
    `  <rect x="954" y="54" width="170" height="34" rx="17" fill="#080d12" stroke="#213040" stroke-width="1.5" />`,
    `  <circle cx="976" cy="71" r="5" fill="${palette.accent}" />`,
    `  <text x="992" y="76" fill="#9eb0c2" font-family="IBM Plex Mono, monospace" font-size="13" font-weight="600">LIVE RECEIPT</text>`,
    `  <line x1="76" y1="106" x2="1124" y2="106" stroke="#213040" stroke-width="1.5" />`,
    ``,
    `  <!-- Model identity and verdict -->`,
    `  <text x="76" y="168" fill="#ecf2f8" font-family="IBM Plex Sans, sans-serif" font-size="50" font-weight="700">${escapeXml(model.name)}</text>`,
    `  <text x="76" y="202" fill="#9eb0c2" font-family="IBM Plex Sans, sans-serif" font-size="20" font-weight="400">${escapeXml(model.subtitle)}</text>`,
    `  <rect x="${verdictX}" y="130" width="${verdictWidth}" height="56" rx="10" fill="${palette.tint}" stroke="${palette.accent}" stroke-width="2" />`,
    `  <circle cx="${verdictX + 24}" cy="158" r="6" fill="${palette.accent}" />`,
    `  <text x="${verdictX + 42}" y="166" fill="${palette.ink}" font-family="IBM Plex Sans, sans-serif" font-size="24" font-weight="700">${escapeXml(verdictText)}</text>`,
    ``,
    `  <!-- Proof metrics strip -->`,
    `  <rect x="76" y="232" width="238" height="96" rx="10" fill="#080d12" stroke="#213040" stroke-width="1.5" />`,
    `  <text x="94" y="260" fill="#6f8499" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="600">SAMPLE</text>`,
    `  <text x="94" y="300" fill="#ecf2f8" font-family="IBM Plex Mono, monospace" font-size="16" font-weight="600">${escapeXml(sampleText)}</text>`,
    ``,
    `  <rect x="328" y="232" width="214" height="96" rx="10" fill="#080d12" stroke="#213040" stroke-width="1.5" />`,
    `  <text x="346" y="260" fill="#6f8499" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="600">COMPLAINTS</text>`,
    `  <text x="346" y="300" fill="${totalComplaints > 0 ? palette.ink : "#ecf2f8"}" font-family="IBM Plex Mono, monospace" font-size="17" font-weight="600">${escapeXml(complaintsText)}</text>`,
    ``,
    `  <rect x="556" y="232" width="256" height="96" rx="10" fill="#080d12" stroke="#213040" stroke-width="1.5" />`,
    `  <text x="574" y="260" fill="#6f8499" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="600">14D BASELINE</text>`,
    `  <text x="574" y="300" fill="#ecf2f8" font-family="IBM Plex Mono, monospace" font-size="15" font-weight="600">${escapeXml(baselineText)}</text>`,
    ``,
    `  <rect x="826" y="232" width="298" height="96" rx="10" fill="#080d12" stroke="#213040" stroke-width="1.5" />`,
    `  <text x="844" y="260" fill="#6f8499" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="600">OFFICIAL STATUS</text>`,
    `  ${officialValueSvg}`,
    ``,
    `  <!-- Themes and summary -->`,
    `  ${themesSvg}`,
    `  ${summarySvg}`,
    ``,
    `  <!-- Footer -->`,
    `  <line x1="76" y1="516" x2="1124" y2="516" stroke="#213040" stroke-width="1.5" />`,
    `  <text x="76" y="546" fill="#9eb0c2" font-family="IBM Plex Mono, monospace" font-size="14" font-weight="600">${escapeXml(footerLine1)}</text>`,
    `  <circle cx="81" cy="571" r="4" fill="#FF5A1F" />`,
    `  <text x="94" y="576" fill="#ecf2f8" font-family="IBM Plex Mono, monospace" font-size="14" font-weight="600">${escapeXml(footerLine2)}</text>`,
    `</svg>`,
  ].join("\n");
}

export function renderBadgeSvg(model: ModelPulse): string {
  const palette = STATUS_PALETTE[model.status] ?? STATUS_PALETTE.unknown;
  const totalScanned = model.counts?.totalScanned ?? 0;
  const leftText = model.name;
  const rightText = `${model.verdict} · n=${totalScanned}`;
  const fullLabel = `${leftText} | ${rightText}`;

  const leftWidth = Math.max(66, estimateTextWidth(leftText, 7.2) + 22);
  const rightWidth = Math.max(110, estimateTextWidth(rightText, 7.1) + 22);
  const totalWidth = leftWidth + rightWidth;
  const height = 24;

  const leftMid = Math.round(leftWidth / 2);
  const rightMid = Math.round(leftWidth + rightWidth / 2);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${height}" viewBox="0 0 ${totalWidth} ${height}" role="img" aria-label="${escapeXml(fullLabel)}">`,
    `  <title>${escapeXml(fullLabel)}</title>`,
    `  <clipPath id="badge-clip"><rect width="${totalWidth}" height="${height}" rx="4" fill="#fff" /></clipPath>`,
    `  <g clip-path="url(#badge-clip)">`,
    `    <rect width="${leftWidth}" height="${height}" fill="#111922" />`,
    `    <rect x="${leftWidth}" width="${rightWidth}" height="${height}" fill="${palette.accent}" />`,
    `  </g>`,
    `  <rect x="0.5" y="0.5" width="${totalWidth - 1}" height="${height - 1}" rx="3.5" fill="none" stroke="#213040" />`,
    `  <g font-family="IBM Plex Mono, ui-monospace, Menlo, Consolas, monospace" font-size="11" font-weight="600" text-anchor="middle">`,
    `    <text x="${leftMid}" y="16" fill="#ecf2f8">${escapeXml(leftText)}</text>`,
    `    <text x="${rightMid}" y="16" fill="${palette.badgeText}">${escapeXml(rightText)}</text>`,
    `  </g>`,
    `</svg>`,
  ].join("\n");
}

async function loadBinaryAsset(asset: unknown): Promise<Uint8Array> {
  if (asset instanceof Uint8Array) return asset;
  if (asset instanceof ArrayBuffer) return new Uint8Array(asset);
  if (ArrayBuffer.isView(asset)) {
    return new Uint8Array(asset.buffer, asset.byteOffset, asset.byteLength);
  }
  if (typeof asset === "string") {
    const bunGlobal = (globalThis as unknown as { Bun?: { file(path: string): { arrayBuffer(): Promise<ArrayBuffer> } } }).Bun;
    if (bunGlobal && typeof bunGlobal.file === "function") {
      return new Uint8Array(await bunGlobal.file(asset).arrayBuffer());
    }
  }
  throw new Error("Unsupported bundled binary asset format");
}

async function ensureResvgInitialized(): Promise<Uint8Array[]> {
  if (!wasmReadyPromise) {
    wasmReadyPromise = (async () => {
      if (resvgWasmAsset instanceof WebAssembly.Module) {
        await initWasm(resvgWasmAsset);
      } else {
        await initWasm(await loadBinaryAsset(resvgWasmAsset));
      }
    })().catch((err) => {
      wasmReadyPromise = null;
      throw err;
    });
  }

  if (!fontBuffersPromise) {
    fontBuffersPromise = Promise.all([
      loadBinaryAsset(ibmPlexSansRegularAsset),
      loadBinaryAsset(ibmPlexSansBoldAsset),
      loadBinaryAsset(ibmPlexMonoSemiBoldAsset),
    ]).catch((err) => {
      fontBuffersPromise = null;
      throw err;
    });
  }

  const [, fonts] = await Promise.all([wasmReadyPromise, fontBuffersPromise]);
  return fonts;
}

export async function renderCardPng(model: ModelPulse, snapshot: PulseSnapshot): Promise<Uint8Array> {
  const fontBuffers = await ensureResvgInitialized();
  const svg = renderCardSvg(model, snapshot);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: {
      fontBuffers,
      defaultFontFamily: "IBM Plex Sans",
      sansSerifFamily: "IBM Plex Sans",
      monospaceFamily: "IBM Plex Mono",
    },
  });
  try {
    const rendered = resvg.render();
    try {
      return rendered.asPng();
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}

export function renderModelPageHtml(
  model: ModelPulse,
  snapshot: PulseSnapshot,
  origin: string,
  bucket: string,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const refDate = snapshot?.generatedAt && !Number.isNaN(Date.parse(snapshot.generatedAt))
    ? new Date(snapshot.generatedAt)
    : new Date();
  const safeBucket = sanitizeReceiptBucket(bucket, refDate);
  const totalScanned = model.counts?.totalScanned ?? 0;
  const nerfReports = model.counts?.nerfReports ?? 0;
  const outageReports = model.counts?.outageReports ?? 0;
  const totalComplaints = nerfReports + outageReports;
  const updatedUtc = formatUtcTimestamp(snapshot?.generatedAt || model.dataAsOf);

  const canonicalUrl = `${cleanOrigin}/${model.id}`;
  const shareUrl = `${canonicalUrl}?t=${safeBucket}`;
  const ogImageUrl = `${cleanOrigin}/og/${model.id}.png?t=${safeBucket}`;
  const cardPreviewUrl = `/og/${model.id}.png?t=${safeBucket}`;
  const badgeMarkdown = `[![${model.name} status](${cleanOrigin}/badge/${model.id}.svg)](${canonicalUrl})`;

  const pageTitle = `Is ${model.name} Lobotomized Today? · Live Status`;
  const ogTitle = `Is ${model.name} Lobotomized Today? · ${model.verdict}`;
  const metaDescription = `${model.name} live status: ${model.verdict}. ${totalComplaints} complaints across n=${totalScanned} ${model.source === "hackernews" ? "Hacker News" : "Reddit"} posts in the last 24h. Updated ${updatedUtc}.`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: pageTitle,
    url: canonicalUrl,
    description: metaDescription,
    dateModified: snapshot?.generatedAt || model.dataAsOf,
    isPartOf: {
      "@type": "WebSite",
      name: "Is It Lobotomized?",
      url: `${cleanOrigin}/`,
    },
  };

  const modelPillsHtml = MODELS.map((m) => {
    const isActive = m.id === model.id;
    return `<a class="model-pill${isActive ? " active" : ""}" href="/${escapeXml(m.id)}"${isActive ? ' aria-current="page"' : ""}>${escapeXml(m.name)}</a>`;
  }).join("");

  const officialPill =
    model.officialStatus && model.officialStatus.indicator !== "none"
      ? `<a class="signal-pill signal-official" href="${escapeXml(safeHref(model.officialStatus.url))}" target="_blank" rel="noopener noreferrer">Official: ${escapeXml(model.officialStatus.description)}</a>`
      : "";
  const baselinePill =
    typeof model.baselineRatio === "number" && model.baselineRatio >= 1.5
      ? `<span class="signal-pill signal-spike">${model.baselineRatio.toFixed(1)}x normal</span>`
      : "";
  const signalsHtml = officialPill || baselinePill ? `<div class="signals-row">${officialPill}${baselinePill}</div>` : "";

  const showThemes =
    Array.isArray(model.topThemes) &&
    model.topThemes.length > 0 &&
    (model.communityStatus === "yellow" || model.communityStatus === "red" || model.status === "yellow" || model.status === "red");
  const themesHtml = showThemes
    ? `<div class="themes">${model.topThemes.map((t) => `<span class="theme-tag">${escapeXml(t)}</span>`).join("")}</div>`
    : "";

  const baselineDisplay = formatBaselineMetric(model.baselineRatio);
  const officialDisplay = model.officialStatus?.description
    ? model.officialStatus.url
      ? `<a href="${escapeXml(safeHref(model.officialStatus.url))}" target="_blank" rel="noopener noreferrer">${escapeXml(model.officialStatus.description)}</a>`
      : escapeXml(model.officialStatus.description)
    : "Unavailable";

  const voteCount = Number(model.crowdVotes1h) || 0;
  const voteCountLabel = voteCount === 1 ? "1 person felt this (1h)" : `${voteCount} felt this (1h)`;

  const receiptsHtml =
    Array.isArray(model.receipts) && model.receipts.length > 0
      ? `<ul class="receipts-list">
          ${model.receipts
            .map(
              (r) => `
            <li class="receipt-item">
              <a class="receipt-link" href="${escapeXml(safeHref(r.url))}" target="_blank" rel="noopener noreferrer">${escapeXml(r.title)}</a>
              <div class="receipt-meta">
                <span class="badge badge-${escapeXml(r.category)}">${categoryLabel(r.category)}</span>
                <span>${escapeXml(r.subreddit === "Hacker News" ? r.subreddit : "r/" + r.subreddit)}</span>
                <span>${escapeXml(formatRelativeAge(r.createdUtc, snapshot?.generatedAt))}</span>
              </div>
            </li>`,
            )
            .join("")}
        </ul>`
      : `<p class="footnote">No flagged complaint or praise threads in this 24h window.</p>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeXml(pageTitle)}</title>
    <link rel="canonical" href="${escapeXml(canonicalUrl)}" />
    <meta name="description" content="${escapeXml(metaDescription)}" />
    <meta property="og:title" content="${escapeXml(ogTitle)}" />
    <meta property="og:description" content="${escapeXml(metaDescription)}" />
    <meta property="og:url" content="${escapeXml(canonicalUrl)}" />
    <meta property="og:type" content="website" />
    <meta property="og:image" content="${escapeXml(ogImageUrl)}" />
    <meta property="og:image:width" content="${CARD_WIDTH}" />
    <meta property="og:image:height" content="${CARD_HEIGHT}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeXml(ogTitle)}" />
    <meta name="twitter:description" content="${escapeXml(metaDescription)}" />
    <meta name="twitter:image" content="${escapeXml(ogImageUrl)}" />
    <script type="application/ld+json">${escapeJsonLd(jsonLd)}</script>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <a class="skip-link" href="#main-content">Skip to status</a>
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <a href="/" style="display:inline-flex;align-items:center;gap:10px;text-decoration:none;">
            <img src="/icon.svg" alt="" class="brand-icon" width="28" height="28" />
            <span class="brand-name">Is It Lobotomized?</span>
          </a>
          <span class="live-tag" aria-label="Live telemetry">
            <span class="live-dot" aria-hidden="true"></span>
            Live
          </span>
        </div>
        <div class="topbar-actions">
          <span class="updated-label">Updated ${escapeXml(updatedUtc)}</span>
        </div>
      </header>

      <main id="main-content">
        <nav class="model-page-nav" aria-label="Model navigation">
          <a class="model-back-link" href="/">← All 4 models</a>
          <div class="model-pills">${modelPillsHtml}</div>
        </nav>

        <article class="card status-${escapeXml(model.status)}">
          <div class="card-head">
            <div>
              <h1 class="model-title">${escapeXml(model.name)}</h1>
              <p class="model-subtitle">${escapeXml(model.subtitle)}</p>
            </div>
            <span class="verdict-pill ${escapeXml(model.status)}">
              <i class="dot dot-${escapeXml(model.status)}"></i>
              ${escapeXml(model.verdict)}
            </span>
          </div>
          ${signalsHtml}
          <p class="card-summary">${escapeXml(model.summary)}</p>
          ${themesHtml}
        </article>

        <section class="metrics-strip" aria-label="Live metrics">
          <div class="metric-box">
            <span class="metric-label">Sample (24h)</span>
            <strong class="metric-value">n=${totalScanned} posts</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">Complaints</span>
            <strong class="metric-value">${totalComplaints} (${nerfReports} nerf, ${outageReports} outage)</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">14d Baseline</span>
            <strong class="metric-value">${escapeXml(baselineDisplay)}</strong>
          </div>
          <div class="metric-box">
            <span class="metric-label">Official Status</span>
            <strong class="metric-value">${officialDisplay}</strong>
          </div>
        </section>

        <div class="receipt-preview-frame">
          <img src="${escapeXml(cardPreviewUrl)}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" alt="${escapeXml(`${model.name} live status receipt card: ${model.verdict}`)}" />
        </div>

        <div class="share-bar">
          <button class="share-btn share-btn-primary" id="copy-receipt-btn" type="button" data-copy-url="${escapeXml(shareUrl)}">Copy receipt link</button>
          <a class="share-btn" href="/og/${escapeXml(model.id)}.png?t=${escapeXml(safeBucket)}" download="isitlobotomized-${escapeXml(model.id)}.png">Download PNG card</a>
          <button class="share-btn" id="copy-badge-btn" type="button" data-copy-badge="${escapeXml(badgeMarkdown)}">Copy README badge</button>
          <span class="share-feedback" id="share-feedback" aria-live="polite"></span>
        </div>

        <section class="card status-${escapeXml(model.status)}" aria-label="Crowd reports and receipts">
          <div class="vote-row">
            <button class="vote-btn" type="button" data-vote-model="${escapeXml(model.id)}">Feels lobotomized for me too</button>
            <span class="vote-count" id="vote-count">${escapeXml(voteCountLabel)}</span>
          </div>
          ${receiptsHtml}
        </section>

        <section class="companion-bay" aria-labelledby="usagebar-heading">
          <div class="companion-copy">
            <span class="companion-tag">Free Apple Silicon Mac menu bar app</span>
            <h2 id="usagebar-heading">Put these warnings in your Mac menu bar</h2>
            <p>
              If you use a Mac, UsageBar puts these warnings in your menu bar beside your remaining AI limits so you
              do not have to keep this tab open.
            </p>
          </div>
          <div class="companion-actions">
            <a class="companion-btn" href="https://automadic.ai/usagebar/?ref=isitlobotomized-${escapeXml(model.id)}" target="_blank" rel="noopener noreferrer">Get UsageBar for Mac</a>
            <a class="companion-link" href="https://github.com/superlowburn/usagebar" target="_blank" rel="noopener noreferrer">GitHub (MIT)</a>
          </div>
        </section>
      </main>

      <footer class="footer">
        <div class="legend" aria-label="Status key">
          <span><i class="dot dot-green"></i> Cooking / solid</span>
          <span><i class="dot dot-yellow"></i> Hit or miss</span>
          <span><i class="dot dot-red"></i> Lobotomized / nerfed</span>
        </div>
        <p class="footnote">
          Source for this reading: ${model.source === 'hackernews' ? 'Hacker News' : 'Reddit'} .
          ${escapeXml(model.baselineNote ?? '')}
          Combined with official status pages.
          <a href="/api/pulse">JSON API</a>
          <span class="sep" aria-hidden="true">/</span>
          <a href="https://automadic.ai/usagebar/?ref=isitlobotomized-${escapeXml(model.id)}" target="_blank" rel="noopener noreferrer">UsageBar for Mac</a>
          <span class="sep" aria-hidden="true">/</span>
          <a href="https://automadic.ai">Automadic</a>
          <span class="sep" aria-hidden="true">/</span>
          <a href="https://automadic.ai/extensions/?utm_source=isitlobotomized&utm_medium=site&utm_campaign=more-from-automadic">More from Automadic</a>
          <span class="sep" aria-hidden="true">/</span>
          <a href="https://agentrank-ai.com">AgentRank</a>
          <span class="sep" aria-hidden="true">/</span>
          <span>Reasonably... cool.</span>
        </p>
      </footer>
    </div>

    <script>
      (function () {
        const feedbackEl = document.getElementById("share-feedback");
        let feedbackTimer = null;

        function showFeedback(text) {
          if (!feedbackEl) return;
          feedbackEl.textContent = text;
          if (feedbackTimer) clearTimeout(feedbackTimer);
          feedbackTimer = setTimeout(function () {
            feedbackEl.textContent = "";
          }, 2200);
        }

        async function copyText(text) {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            try {
              await navigator.clipboard.writeText(text);
              return true;
            } catch (_) {}
          }
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          let ok = false;
          try {
            ok = document.execCommand("copy");
          } catch (_) {}
          document.body.removeChild(ta);
          return ok;
        }

        const copyReceiptBtn = document.getElementById("copy-receipt-btn");
        if (copyReceiptBtn) {
          copyReceiptBtn.addEventListener("click", async function () {
            const url = copyReceiptBtn.getAttribute("data-copy-url") || window.location.href;
            const ok = await copyText(url);
            showFeedback(ok ? "Receipt link copied" : "Copy failed");
          });
        }

        const copyBadgeBtn = document.getElementById("copy-badge-btn");
        if (copyBadgeBtn) {
          copyBadgeBtn.addEventListener("click", async function () {
            const md = copyBadgeBtn.getAttribute("data-copy-badge") || "";
            const ok = await copyText(md);
            showFeedback(ok ? "README badge copied" : "Copy failed");
          });
        }

        const voteBtn = document.querySelector(".vote-btn");
        const voteCountEl = document.getElementById("vote-count");
        if (voteBtn) {
          const modelId = voteBtn.getAttribute("data-vote-model") || "";
          const hourKey = "lobo_voted_" + modelId + "_" + new Date().toISOString().slice(0, 13);
          function markVoted() {
            voteBtn.disabled = true;
            voteBtn.classList.add("voted");
            voteBtn.textContent = "✓ Logged for this hour";
          }
          try {
            if (localStorage.getItem(hourKey)) markVoted();
          } catch (_) {}

          voteBtn.addEventListener("click", async function () {
            if (!modelId || voteBtn.disabled) return;
            voteBtn.disabled = true;
            voteBtn.textContent = "Logging...";
            try {
              const res = await fetch("/api/vote", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ modelId: modelId }),
              });
              const data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                try { localStorage.setItem(hourKey, "1"); } catch (_) {}
                if (voteCountEl && typeof data.count1h === "number") {
                  voteCountEl.textContent = data.count1h === 1 ? "1 person felt this (1h)" : data.count1h + " felt this (1h)";
                }
                markVoted();
                return;
              }
            } catch (_) {}
            voteBtn.disabled = false;
            voteBtn.textContent = "Feels lobotomized for me too";
          });
        }
      })();
    </script>
  </body>
</html>`;
}
