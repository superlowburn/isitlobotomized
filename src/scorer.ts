import { MIN_POSTS_FOR_VERDICT, MODELS } from "./config.ts";
import type {
  BaselineInfo,
  ClassifiedPost,
  CommentConsensus,
  ModelConfig,
  ModelPulse,
  OfficialStatus,
  PostCategory,
  PulseSnapshot,
  PulseStatus,
  ReceiptPost,
  RedditPost,
} from "./types.ts";

interface TopicRule {
  topic: string;
  patterns: RegExp[];
  weight?: number;
}

const NERF_RULES: TopicRule[] = [
  {
    topic: "nerfs or dumber answers",
    weight: 1.35,
    patterns: [
      /\bnerf(?:ed|ing|s)?\b/i,
      /\blobotomiz(?:ed|ing|ation)\b/i,
      /\blobotomy\b/i,
      /\bquantiz(?:ed|ing|ation)\b/i,
      /\bdumb(?:ed)?\s+down\b/i,
      /\b(?:got|getting|acting|feels?|been|so|really)\s+(?:dumb|dumber|stupid|stupider|braindead|brain\s*dead)\b/i,
      /\b(?:worse|degraded|degradation|regressed|regression|downgraded)\s+(?:lately|today|recently|now|again|after)\b/i,
      /\b(?:quality|intelligence|performance)\s+(?:dropped|tanked|plummeted|degraded|is\s+down|got\s+worse)\b/i,
      /\b(?:is|feels?)\s+(?:completely\s+)?(?:unusable|broken|garbage|trash|terrible|awful)\b/i,
      /\bis\s+cooked\b/i,
      /\bfalling\s+apart\b/i,
    ],
  },
  {
    topic: "ignoring instructions",
    weight: 1.2,
    patterns: [
      /\bignor(?:ing|ed|es)\s+(?:my\s+|the\s+)?(?:instructions?|prompts?|rules?|skills?|constraints?|system\s+prompt)\b/i,
      /\b(?:won't|will\s+not|refuses?\s+to|failing\s+to|failed\s+to|can't|cannot|doesn't|does\s+not)\s+follow\s+(?:my\s+|the\s+)?(?:instructions?|rules?|directions?|prompts?)\b/i,
      /\bnot\s+following\s+(?:my\s+|the\s+)?(?:instructions?|rules?|prompts?)\b/i,
      /\bdeviat(?:es|ing|ed)\s+from\s+(?:the\s+|my\s+)?(?:instructions?|skill|workflow|prompt)\b/i,
      /\b(?:won't|doesn't)\s+listen\b/i,
      /\bdoing\s+(?:its|whatever)\s+own\s+thing\b/i,
    ],
  },
  {
    topic: "hallucinating",
    weight: 1.15,
    patterns: [
      /\bhallucinat(?:ing|ed|es|ions?)\b/i,
      /\bmaking\s+(?:up|things\s+up|stuff\s+up)\b/i,
      /\bconfidently\s+wrong\b/i,
      /\bcompletely\s+wrong\b/i,
      /\binvent(?:ing|ed)\s+(?:fake|non-?existent)\b/i,
    ],
  },
  {
    topic: "forgetting context",
    weight: 1.1,
    patterns: [
      /\bforget(?:ting|s)?\s+(?:the\s+|my\s+)?(?:context|everything|what\s+i|earlier|previous)\b/i,
      /\blos(?:t|ing)\s+(?:the\s+)?context\b/i,
      /\bamnesia\b/i,
      /\bshort[- ]term\s+memory\b/i,
      /\balready\s+ruled\s+out\b/i,
    ],
  },
  {
    topic: "getting lazy",
    weight: 1.05,
    patterns: [
      /\b(?:so|getting|super|being|acting)\s+lazy\b/i,
      /\blaziness\b/i,
      /\bcutting\s+corners\b/i,
      /\bhalf[- ]ass(?:ed|ing)?\b/i,
      /\bgiving\s+up\s+(?:early|immediately)\b/i,
      /\bplaceholder\s+code\b/i,
    ],
  },
  {
    topic: "stuck in loops",
    weight: 1.05,
    patterns: [
      /\bstuck\s+in\s+(?:a|an)\s+(?:infinite\s+)?loop\b/i,
      /\binfinite\s+loop\b/i,
      /\bkeeps?\s+repeating\b/i,
      /\bgoing\s+in\s+circles\b/i,
    ],
  },
  {
    topic: "over-refusing requests",
    weight: 0.95,
    patterns: [
      /\bover[- ]?refus(?:al|als|ing)\b/i,
      /\bfalse\s+refus(?:al|als)\b/i,
      /\brefus(?:ing|es)\s+(?:everything|harmless|normal|basic)\b/i,
      /\bcensor(?:ed|ship)\s+(?:got\s+worse|insane|crazy)\b/i,
    ],
  },
];

const OUTAGE_RULES: TopicRule[] = [
  {
    topic: "outages or errors",
    weight: 1.15,
    patterns: [
      /\bis\s+(?:it|claude|chatgpt|openai|codex|gemini|deepseek)\s+down\b/i,
      /\b(?:down|outage)\s+(?:right\s+now|again|for\s+anyone|for\s+everyone)\b/i,
      /\b(?:(?:http|status|error)\s*(?:500|502|503|504|529)|(?:500|502|503|504|529)\s*(?:error|internal\s+server|bad\s+gateway|service\s+unavailable|overloaded))\b/i,
      /\boverloaded\b/i,
      /\bat\s+capacity\b/i,
      /\bserver\s+error\b/i,
      /\bservice\s+unavailable\b/i,
      /\bnot\s+responding\b/i,
      /\btiming\s+out\b/i,
      /\bnetwork\s+error\b/i,
      /\bcan't\s+(?:connect|load|send\s+messages?)\b/i,
    ],
  },
  {
    topic: "slow responses",
    weight: 0.9,
    patterns: [
      /\b(?:super|really|insanely|painfully|extremely|so)\s+slow\b/i,
      /\btaking\s+forever\b/i,
      /\bcrawling\b/i,
      /\bslow\s+(?:today|lately|right\s+now)\b/i,
    ],
  },
  {
    topic: "tight usage limits",
    weight: 0.85,
    patterns: [
      /\b(?:usage|rate|weekly|message)\s+limits?\s+(?:hit|insane|crazy|tight|shrunk|cut|broken|burning|wasting)\b/i,
      /\bhit\s+(?:my|the)\s+(?:usage|rate|weekly)?\s*limit\b/i,
      /\bburning\s+(?:through\s+)?(?:my\s+)?(?:limits?|tokens?|credits?)\b/i,
    ],
  },
];

const PRAISE_PATTERNS: RegExp[] = [
  /\bis\s+cooking\b/i,
  /\bcooking\s+(?:today|lately|right\s+now)\b/i,
  /\bcrushed\s+it\b/i,
  /\bone[- ]?shotted\b/i,
  /\bnailed\s+it\b/i,
  /\b(?:insanely|shockingly|surprisingly|really|so)\s+good\b/i,
  /\bworking\s+(?:great|amazingly|flawlessly|well)\b/i,
  /\bfeels?\s+(?:smarter|sharper|faster|snappier|way\s+better)\b/i,
  /\bback\s+to\s+normal\b/i,
  /\bblown\s+away\b/i,
  /\bsaved\s+me\s+(?:hours|days)\b/i,
  /\bscored\s+(?:the\s+only\s+)?10\b/i,
  /\bimpressed\b/i,
  /\bworth\s+every\s+penny\b/i,
];

const NEGATION_NEAR_PRAISE = /\b(?:not|never|hardly|barely|no\s+longer|used\s+to\s+be|stopped|far\s+from|isn't|wasn't)\s+(?:\w+\s+){0,2}(?:good|great|amazing|working|impressed|smarter|fixed|cooking|worth)\b/i;

const SELF_PROMO_PATTERN = /^(?:i\s+built|i\s+made|check\s+out\s+my|introducing\s+|launching\s+|showoff|my\s+new\s+(?:app|tool|project))/i;

const BENCHMARK_OR_GUIDE_PATTERN = /\b(?:benchmarked?|benchmarks?|guide|tutorial|how\s+i|workflow|lessons?\s+learned|tips?\s+for|compared?|comparison|experiment|deep\s+dive)\b/i;

const COMMENT_CORROBORATE_PATTERNS: RegExp[] = [
  /\b(?:same\s+here|me\s+too|happening\s+to\s+me|experiencing\s+this|seeing\s+this\s+too|noticed\s+this\s+too|glad\s+it's\s+not\s+just\s+me|not\s+just\s+you|confirmed|can\s+confirm|100%\s+agree|thought\s+i\s+was\s+going\s+crazy)\b/i,
  /\byes[,.!]?\s+(?:it|claude|chatgpt|codex|gemini|deepseek)\s+(?:is|has|feels?|keeps?)\b/i,
];

const COMMENT_DISPUTE_PATTERNS: RegExp[] = [
  /\b(?:works?\s+fine|working\s+fine|no\s+issues?\s+(?:for\s+me|here|on\s+my\s+end)|haven't\s+noticed|not\s+seeing\s+this|skill\s+issue|prompt\s+issue|fine\s+for\s+me|placebo|user\s+error|works?\s+great\s+for\s+me)\b/i,
];

export function evaluateComments(comments: string[]): CommentConsensus {
  let corroborated = 0;
  let disputed = 0;
  for (const body of comments) {
    const isDispute = COMMENT_DISPUTE_PATTERNS.some((re) => re.test(body));
    const isCorroborate = !isDispute && COMMENT_CORROBORATE_PATTERNS.some((re) => re.test(body));
    if (isDispute) disputed++;
    else if (isCorroborate) corroborated++;
  }
  let verdict: CommentConsensus["verdict"] = "none";
  if (corroborated >= 2 && corroborated > disputed) verdict = "corroborated";
  else if (disputed >= 2 && disputed > corroborated) verdict = "disputed";
  else if (corroborated > 0 && disputed > 0) verdict = "mixed";
  return { corroborated, disputed, totalChecked: comments.length, verdict };
}

function matchRules(text: string, rules: TopicRule[]): { topics: string[]; weight: number } {
  const topics: string[] = [];
  let weight = 0;

  for (const rule of rules) {
    if (rule.patterns.some((re) => re.test(text))) {
      topics.push(rule.topic);
      weight += rule.weight ?? 1;
    }
  }

  return { topics, weight };
}

function namePattern(keywords: string[]): RegExp {
  return new RegExp(`\\b(?:${keywords.map((k) => k.replace(/\s+/g, "\\s+")).join("|")})\\b`, "i");
}

const NAME_PATTERNS = new Map(MODELS.map((m) => [m.id, namePattern(m.keywords)]));

/** False when a post names another model family but never this one, e.g. a Claude complaint in r/ChatGPT. */
export function isAboutModel(post: RedditPost, modelId: ModelConfig["id"]): boolean {
  const text = `${post.title}\n${post.selftext}`;
  if (NAME_PATTERNS.get(modelId)!.test(text)) return true;
  for (const [id, re] of NAME_PATTERNS) {
    if (id !== modelId && re.test(text)) return false;
  }
  return true;
}

export function classifyPost(post: RedditPost, nowSec = Math.floor(Date.now() / 1000)): ClassifiedPost {
  const titleText = post.title;
  const fullText = `${post.title}\n${post.selftext}`;

  // Self-promo / showcase posts ("I built X") are almost always neutral noise
  if (SELF_PROMO_PATTERN.test(titleText.trim())) {
    return { post, category: "neutral", weight: 0, matchedTopics: [] };
  }

  // Title matches carry extra confidence over buried body mentions
  const titleNerf = matchRules(titleText, NERF_RULES);
  const fullNerf = matchRules(fullText, NERF_RULES);
  const titleOutage = matchRules(titleText, OUTAGE_RULES);
  const fullOutage = matchRules(fullText, OUTAGE_RULES);

  // Benchmark/guide/tutorial posts shouldn't trigger nerf/outage from casual body mentions alone
  const isGuideOrBenchmark = BENCHMARK_OR_GUIDE_PATTERN.test(titleText);
  const hasTitleComplaint = titleNerf.weight > 0 || titleOutage.weight > 0;
  if (isGuideOrBenchmark && !hasTitleComplaint) {
    return { post, category: "neutral", weight: 0, matchedTopics: [] };
  }

  const nerfScore = titleNerf.weight * 1.4 + fullNerf.weight;
  const outageScore = titleOutage.weight * 1.3 + fullOutage.weight;

  const hasPraise =
    PRAISE_PATTERNS.some((re) => re.test(fullText)) && !NEGATION_NEAR_PRAISE.test(fullText);

  // Recency multiplier: last 6 hours matters most
  const ageHours = Math.max(0, (nowSec - post.createdUtc) / 3600);
  const recencyMultiplier = ageHours <= 6 ? 1.45 : ageHours <= 12 ? 1.15 : 0.85;

  // Mild engagement boost (capped so fresh posts with score=1 still count)
  const engagement = Math.max(0, post.score) + Math.max(0, post.numComments) * 2;
  const engagementMultiplier = 1 + Math.min(Math.log10(1 + engagement) * 0.3, 0.75);

  let category: PostCategory = "neutral";
  let matchedTopics: string[] = [];
  let baseWeight = 0;

  if (nerfScore > 0 && nerfScore >= outageScore) {
    category = "nerf";
    matchedTopics = fullNerf.topics;
    baseWeight = Math.min(nerfScore, 2.5);
  } else if (outageScore > 0) {
    category = "outage";
    matchedTopics = fullOutage.topics;
    baseWeight = Math.min(outageScore, 2.2);
  } else if (hasPraise) {
    category = "praise";
    matchedTopics = ["positive vibes"];
    baseWeight = 1;
  }

  let consensusMultiplier = 1;
  if (category === "nerf" || category === "outage") {
    const cc = post.commentConsensus;
    if (cc) {
      if (cc.verdict === "corroborated") {
        consensusMultiplier = 1.25;
      } else if (cc.verdict === "disputed") {
        if (cc.disputed >= 3 && cc.corroborated === 0) {
          return { post, category: "neutral", weight: 0, matchedTopics: [] };
        }
        consensusMultiplier = 0.4;
      }
    }
  }

  return {
    post,
    category,
    weight: baseWeight * recencyMultiplier * engagementMultiplier * consensusMultiplier,
    matchedTopics,
  };
}

function buildPlainSummary(
  modelName: string,
  status: PulseStatus,
  topThemes: string[],
  counts: ModelPulse["counts"],
): string {
  if (status === "unknown") {
    return `Not enough recent Reddit posts about ${modelName} to call it right now.`;
  }

  const totalComplaints = counts.nerfReports + counts.outageReports;

  if (status === "green") {
    if (counts.praiseReports >= 2 && totalComplaints <= 2) {
      return `People are happy today — good vibes and almost no complaints.`;
    }
    if (totalComplaints === 0) {
      return `All quiet in the last 24h — nobody's complaining about it acting dumb.`;
    }
    return `Mostly smooth sailing — just a couple isolated gripes, nothing unusual.`;
  }

  const themePhrase =
    topThemes.length >= 2
      ? `${topThemes[0]} and ${topThemes[1]}`
      : topThemes[0] || "acting flaky";

  if (status === "yellow") {
    return `Mixed reports today — some folks are running into ${themePhrase}.`;
  }

  return `Lots of grumbling right now — people are reporting ${themePhrase}.`;
}

function getVerdict(status: PulseStatus, communityStatus: PulseStatus, counts: ModelPulse["counts"]): string {
  if (status !== communityStatus) return "Official incident";
  if (status === "unknown") return "Not enough data";
  if (status === "green") {
    return counts.praiseReports >= 2 ? "Cooking" : "Looking solid";
  }
  if (status === "yellow") return "Hit or miss";
  return "Rough day";
}

/** An official incident sets a floor on the Reddit-only status: major or critical is red, minor at least yellow. */
function fuseOfficialStatus(communityStatus: PulseStatus, official: OfficialStatus | null): PulseStatus {
  if (official?.indicator === "major" || official?.indicator === "critical") return "red";
  if (official?.indicator === "minor" && (communityStatus === "green" || communityStatus === "unknown")) return "yellow";
  return communityStatus;
}

/** Final color, verdict and summary. Reddit is described by its own color, so an incident never invents complaints. */
export function presentModel(
  modelName: string,
  communityStatus: PulseStatus,
  topThemes: string[],
  counts: ModelPulse["counts"],
  official: OfficialStatus | null,
): Pick<ModelPulse, "status" | "verdict" | "summary"> {
  const status = fuseOfficialStatus(communityStatus, official);
  const base = buildPlainSummary(modelName, communityStatus, topThemes, counts);
  return {
    status,
    verdict: getVerdict(status, communityStatus, counts),
    summary: official && official.indicator !== "none" ? `Official status: ${official.description}. ${base}` : base,
  };
}

export function scoreModel(
  model: ModelConfig,
  posts: RedditPost[],
  stale: boolean,
  nowSec = Math.floor(Date.now() / 1000),
  extras?: { officialStatus?: OfficialStatus | null; baseline?: BaselineInfo | null; windowHours?: number },
): ModelPulse {
  // Deduplicate by post id; drop posts that are about another model family
  const uniqueMap = new Map<string, RedditPost>();
  for (const p of posts) {
    if (!uniqueMap.has(p.id) && isAboutModel(p, model.id)) uniqueMap.set(p.id, p);
  }
  const uniquePosts = Array.from(uniqueMap.values());

  const classified = uniquePosts.map((p) => classifyPost(p, nowSec));

  let nerfReports = 0;
  let outageReports = 0;
  let praiseReports = 0;
  let recentComplaints3h = 0;
  let recentComplaints6h = 0;

  let nerfWeight = 0;
  let outageWeight = 0;
  let praiseWeight = 0;

  const themeCounts = new Map<string, number>();

  for (const item of classified) {
    const ageSec = nowSec - item.post.createdUtc;
    const isRecent3h = ageSec <= 3 * 3600;
    const isRecent6h = ageSec <= 6 * 3600;
    const engagementBoost =
      1 + Math.min(Math.log1p(Math.max(0, item.post.score) + Math.max(0, item.post.numComments)) * 0.22, 1.15);
    const velocityBoost = isRecent3h ? 1.25 : 1;
    const effectiveWeight = item.weight * engagementBoost * velocityBoost;

    if (item.category === "nerf") {
      nerfReports++;
      nerfWeight += effectiveWeight;
      if (isRecent3h) recentComplaints3h++;
      if (isRecent6h) recentComplaints6h++;
      for (const t of item.matchedTopics) {
        themeCounts.set(t, (themeCounts.get(t) ?? 0) + effectiveWeight);
      }
    } else if (item.category === "outage") {
      outageReports++;
      outageWeight += effectiveWeight;
      if (isRecent3h) recentComplaints3h++;
      if (isRecent6h) recentComplaints6h++;
      for (const t of item.matchedTopics) {
        themeCounts.set(t, (themeCounts.get(t) ?? 0) + effectiveWeight * 0.85);
      }
    } else if (item.category === "praise") {
      praiseReports++;
      praiseWeight += item.weight * engagementBoost;
    }
  }

  const totalScanned = uniquePosts.length;
  const totalComplaints = nerfReports + outageReports;

  // Use a smoothed denominator (min 15) so tiny subreddits don't spike to RED from 1-2 posts
  const denom = Math.max(totalScanned, 15);
  const complaintRate = Number((totalComplaints / denom).toFixed(4));
  const complaintIntensity = (nerfWeight + outageWeight * 0.8) / denom;
  const praiseOffset = Math.min((praiseWeight / denom) * 0.35, 0.12);
  const velocityPenalty = recentComplaints3h >= 3 ? Math.min((recentComplaints3h - 2) * 0.04, 0.12) : 0;
  const netPressure = Math.max(0, complaintIntensity + velocityPenalty - praiseOffset);

  const baseline = extras?.baseline ?? null;
  const baselineRatio =
    baseline && (baseline.samples >= 6 || (baseline.days ?? 0) >= 3) && baseline.avgComplaintRate > 0.005
      ? Number((complaintRate / baseline.avgComplaintRate).toFixed(2))
      : null;

  const healthScore = Math.max(5, Math.min(100, Math.round(100 - netPressure * 165)));

  // Whole-day count thresholds were tuned on 65-post samples (about 3h of a busy subreddit).
  // Scale them with the sample so a full 24h of normal chatter does not read as a bad day.
  const sampleScale = Math.max(1, totalScanned / 65);

  let status: PulseStatus = "green";
  if (totalScanned < MIN_POSTS_FOR_VERDICT) {
    status = "unknown";
  } else if (
    (healthScore < 50 && totalComplaints >= 4) ||
    (nerfReports >= 6 * sampleScale && recentComplaints6h >= 3) ||
    (recentComplaints3h >= 4 && nerfReports >= 4)
  ) {
    status = "red";
  } else if (
    (healthScore < 76 && totalComplaints >= 2) ||
    (totalComplaints >= 4 * sampleScale && recentComplaints6h >= 2) ||
    (recentComplaints3h >= 3)
  ) {
    status = "yellow";
  }

  // 14-day rolling baseline spike elevation (only when enough baseline history and sample volume exist)
  if (status !== "unknown" && totalScanned >= 15 && baselineRatio !== null && baselineRatio >= 2.2 && totalComplaints >= 3) {
    if (status === "green") status = "yellow";
    else if (status === "yellow" && baselineRatio >= 3.0 && totalComplaints >= 5) status = "red";
  }

  const communityStatus = status;
  const officialStatus = extras?.officialStatus ?? null;
  status = fuseOfficialStatus(communityStatus, officialStatus);

  const topThemes = Array.from(themeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([topic]) => topic);

  const counts = {
    totalScanned,
    nerfReports,
    outageReports,
    praiseReports,
    recentComplaints3h,
    recentComplaints6h,
  };

  // Pick top 5 most relevant non-neutral threads as "receipts"
  const receipts: ReceiptPost[] = classified
    .filter((c): c is ClassifiedPost & { category: Exclude<PostCategory, "neutral"> } => c.category !== "neutral")
    .sort((a, b) => {
      // Prioritize complaints when yellow/red, or strongest signals overall
      const catBoostA = status !== "green" && a.category !== "praise" ? 1.4 : 1;
      const catBoostB = status !== "green" && b.category !== "praise" ? 1.4 : 1;
      return b.weight * catBoostB - a.weight * catBoostA;
    })
    .slice(0, 5)
    .map((c) => ({
      id: c.post.id,
      title: c.post.title,
      subreddit: c.post.subreddit,
      url: c.post.url,
      createdUtc: c.post.createdUtc,
      category: c.category,
      topics: c.matchedTopics,
      score: c.post.score,
      numComments: c.post.numComments,
      ...(c.post.commentConsensus && c.post.commentConsensus.totalChecked > 0
        ? { commentConsensus: c.post.commentConsensus }
        : {}),
    }));

  const windowHours = extras?.windowHours ?? 24;
  const oldest = uniquePosts.reduce((min, p) => Math.min(min, p.createdUtc), nowSec);
  const coverageHours = Math.min(windowHours, Math.round(((nowSec - oldest) / 3600) * 10) / 10);

  return {
    id: model.id,
    name: model.name,
    subtitle: model.subtitle,
    ...presentModel(model.name, communityStatus, topThemes, counts, officialStatus),
    communityStatus,
    topThemes,
    counts,
    healthScore,
    complaintRate,
    baselineRatio,
    officialStatus,
    subreddits: model.subreddits,
    receipts,
    coverageHours,
    dataAsOf: new Date(nowSec * 1000).toISOString(),
    stale,
  };
}

function joinNames(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export function buildHeadline(models: ModelPulse[]): {
  headline: string;
  bestPicks: string[];
  avoidList: string[];
} {
  const unknownNames = models.filter((m) => m.status === "unknown").map((m) => m.name);
  const unknownNote = unknownNames.length > 0 ? ` Not enough data on ${joinNames(unknownNames)} right now.` : "";
  const greens = models.filter((m) => m.status === "green");
  const yellows = models.filter((m) => m.status === "yellow");
  const reds = models.filter((m) => m.status === "red");

  const bestPicks = greens.map((m) => m.name);
  const avoidList = reds.map((m) => m.name);

  if (greens.length + yellows.length + reds.length === 0) {
    return { headline: "Not enough fresh data right now. Check back shortly.", bestPicks, avoidList };
  }

  if (reds.length === 0 && yellows.length === 0) {
    return {
      headline:
        unknownNames.length > 0
          ? `${joinNames(bestPicks)} ${greens.length === 1 ? "looks" : "look"} solid right now.${unknownNote}`
          : "Everyone looks solid right now — pick your favorite.",
      bestPicks,
      avoidList,
    };
  }

  if (greens.length === 0 && reds.length > 0) {
    return {
      headline: `Rough day across the board — ${joinNames(avoidList)} getting the most heat.`,
      bestPicks,
      avoidList,
    };
  }

  if (greens.length > 0 && reds.length > 0) {
    return {
      headline: `Go with ${joinNames(bestPicks)} right now. ${joinNames(avoidList)} ${reds.length === 1 ? "is" : "are"} having a rough day.`,
      bestPicks,
      avoidList,
    };
  }

  if (greens.length > 0 && yellows.length > 0) {
    const yellowNames = yellows.map((m) => m.name);
    return {
      headline: `${joinNames(bestPicks)} ${greens.length === 1 ? "looks" : "look"} solid today. ${joinNames(yellowNames)} ${yellows.length === 1 ? "is" : "are"} a bit hit or miss.`,
      bestPicks,
      avoidList,
    };
  }

  return {
    headline: "Mixed vibes across the models today — check the cards below.",
    bestPicks,
    avoidList,
  };
}

export function buildPulseSnapshot(
  models: ModelPulse[],
  windowHours: number,
  cacheTtlMs: number,
  now = new Date(),
): PulseSnapshot {
  const { headline, bestPicks, avoidList } = buildHeadline(models);
  const nextRefresh = new Date(now.getTime() + cacheTtlMs);

  return {
    generatedAt: now.toISOString(),
    nextRefreshAt: nextRefresh.toISOString(),
    windowHours,
    headline,
    bestPicks,
    avoidList,
    models,
    sourceNote: models.some((m) => m.source === "hackernews")
      ? (models.every((m) => m.source === "hackernews")
          ? "Reddit data is unavailable. Showing Hacker News discussions from the last 24 hours. Updated every 15 minutes."
          : "Some Reddit data is unavailable. Showing Reddit and Hacker News discussions from the last 24 hours. Updated every 15 minutes.")
      : "Live pulse from Reddit communities (last 24 hours). Updated every 15 minutes.",
  };
}
