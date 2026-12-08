export type PulseStatus = "green" | "yellow" | "red";

export type PostCategory = "nerf" | "outage" | "praise" | "neutral";

export interface ModelConfig {
  id: "claude" | "chatgpt" | "gemini" | "deepseek";
  name: string;
  subtitle: string;
  subreddits: string[];
  accentColor: string;
  /** Optional keywords that help confirm a post is about this model family */
  keywords: string[];
}

export interface CommentConsensus {
  corroborated: number;
  disputed: number;
  totalChecked: number;
  verdict: "corroborated" | "disputed" | "mixed" | "none";
}

export interface RedditPost {
  id: string;
  subreddit: string;
  title: string;
  selftext: string;
  createdUtc: number;
  score: number;
  numComments: number;
  permalink: string;
  url: string;
  commentConsensus?: CommentConsensus;
}

export interface ClassifiedPost {
  post: RedditPost;
  category: PostCategory;
  weight: number;
  matchedTopics: string[];
}

export interface ReceiptPost {
  id: string;
  title: string;
  subreddit: string;
  url: string;
  createdUtc: number;
  category: Exclude<PostCategory, "neutral">;
  topics: string[];
  score: number;
  numComments: number;
  commentConsensus?: CommentConsensus;
}

export interface OfficialStatus {
  indicator: "none" | "minor" | "major" | "critical";
  description: string;
  url: string;
}

export interface BaselineInfo {
  avgComplaintRate: number;
  samples: number;
}

export interface ModelPulse {
  id: ModelConfig["id"];
  name: string;
  subtitle: string;
  status: PulseStatus;
  verdict: string;
  summary: string;
  topThemes: string[];
  counts: {
    totalScanned: number;
    nerfReports: number;
    outageReports: number;
    praiseReports: number;
    recentComplaints3h?: number;
    recentComplaints6h: number;
  };
  /** 0 (rough) to 100 (cooking) internal score, kept out of main UI unless needed */
  healthScore: number;
  complaintRate?: number;
  baselineRatio?: number | null;
  officialStatus?: OfficialStatus | null;
  crowdVotes1h?: number;
  subreddits: string[];
  receipts: ReceiptPost[];
  stale: boolean;
}

export interface PulseSnapshot {
  generatedAt: string;
  nextRefreshAt: string;
  windowHours: number;
  headline: string;
  bestPicks: string[];
  avoidList: string[];
  models: ModelPulse[];
  sourceNote: string;
}
