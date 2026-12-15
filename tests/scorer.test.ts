import { describe, expect, test } from "bun:test";
import { MODELS } from "../src/config.ts";
import { buildHeadline, classifyPost, evaluateComments, isAboutModel, scoreModel } from "../src/scorer.ts";
import type { RedditPost } from "../src/types.ts";

const NOW = 1_800_000_000;

function makePost(overrides: Partial<RedditPost> & { id: string; title: string }): RedditPost {
  return {
    subreddit: "ClaudeAI",
    selftext: "",
    createdUtc: NOW - 1800, // 30 mins ago
    score: 12,
    numComments: 4,
    permalink: `/r/ClaudeAI/comments/${overrides.id}/`,
    url: `https://www.reddit.com/r/ClaudeAI/comments/${overrides.id}/`,
    ...overrides,
  };
}

/** Neutral posts so a fixture clears the minimum sample a verdict needs */
function filler(n: number, prefix = "f"): RedditPost[] {
  return Array.from({ length: n }, (_, i) => makePost({ id: `${prefix}${i}`, title: `Question about project setup ${i}` }));
}

describe("classifyPost", () => {
  test("detects nerf and instruction-ignoring complaints", () => {
    const res = classifyPost(
      makePost({
        id: "1",
        title: "Did they nerf Claude today? It keeps ignoring my instructions",
      }),
      NOW,
    );
    expect(res.category).toBe("nerf");
    expect(res.matchedTopics).toContain("nerfs or dumber answers");
    expect(res.matchedTopics).toContain("ignoring instructions");
  });

  test("detects outage / error complaints", () => {
    const res = classifyPost(
      makePost({
        id: "2",
        title: "Is ChatGPT down right now? Getting 503 error on every prompt",
      }),
      NOW,
    );
    expect(res.category).toBe("outage");
    expect(res.matchedTopics).toContain("outages or errors");
  });

  test("detects genuine praise without falling for negation", () => {
    const good = classifyPost(
      makePost({
        id: "3",
        title: "DeepSeek V4 is cooking today — one-shotted my whole refactor",
      }),
      NOW,
    );
    expect(good.category).toBe("praise");

    const negated = classifyPost(
      makePost({
        id: "4",
        title: "Used to be working great, not good anymore",
      }),
      NOW,
    );
    expect(negated.category).toBe("neutral");
  });

  test("ignores self-promo showcase posts", () => {
    const res = classifyPost(
      makePost({
        id: "5",
        title: "I built a tool that prevents hallucinations and laziness",
      }),
      NOW,
    );
    expect(res.category).toBe("neutral");
  });

  test("ignores benchmark/guide posts mentioning slow or 500 in body", () => {
    const res = classifyPost(
      makePost({
        id: "6",
        title: "I benchmarked Claude Code on file jobs with and without a CLI skill: 144/144 correct with it, 7 wrong files out of 96 without",
        selftext: "Tested across 500 file operations; without the skill it was super slow and hit timing out once.",
      }),
      NOW,
    );
    expect(res.category).toBe("neutral");
  });

  test("does not trigger outage on bare number 500 without HTTP/error context", () => {
    const bare = classifyPost(
      makePost({
        id: "7",
        title: "Ran 500 prompts through Claude today",
      }),
      NOW,
    );
    expect(bare.category).toBe("neutral");

    const realErr = classifyPost(
      makePost({
        id: "8",
        title: "Getting HTTP 500 on every Claude request",
      }),
      NOW,
    );
    expect(realErr.category).toBe("outage");
  });

  test("comment corroboration boosts weight and strong dispute downgrades lone-wolf rants", () => {
    const corroborated = evaluateComments([
      "Same here, happening to me all morning",
      "Glad it's not just me, confirmed on Pro",
    ]);
    expect(corroborated.verdict).toBe("corroborated");

    const disputed = evaluateComments([
      "Works fine for me",
      "No issues here, probably a prompt issue",
      "Skill issue honestly, working fine",
    ]);
    expect(disputed.verdict).toBe("disputed");

    const base = classifyPost(makePost({ id: "9", title: "Claude feels nerfed today" }), NOW);
    const boosted = classifyPost(
      makePost({ id: "9b", title: "Claude feels nerfed today", commentConsensus: corroborated }),
      NOW,
    );
    const downgraded = classifyPost(
      makePost({ id: "9c", title: "Claude feels nerfed today", commentConsensus: disputed }),
      NOW,
    );

    expect(boosted.category).toBe("nerf");
    expect(boosted.weight).toBeGreaterThan(base.weight);
    expect(downgraded.category).toBe("neutral");
  });
});

describe("scoreModel", () => {
  const claude = MODELS[0];

  test("returns green on a quiet positive day", () => {
    const posts: RedditPost[] = [
      makePost({ id: "a", title: "How do I structure my prompt for SQL?" }),
      makePost({ id: "b", title: "Claude is cooking today, crushed it on my migration" }),
      makePost({ id: "c", title: "Anyone else really impressed with the speed lately?" }),
      makePost({ id: "d", title: "Tips for using MCP servers?" }),
      ...filler(6),
    ];
    const pulse = scoreModel(claude, posts, false, NOW);
    expect(pulse.status).toBe("green");
    expect(pulse.verdict).toBe("Cooking");
  });

  test("returns red when there is a wave of recent nerf complaints", () => {
    const posts: RedditPost[] = [
      makePost({ id: "1", title: "Claude feels totally nerfed today" }),
      makePost({ id: "2", title: "Why is it acting so dumb and forgetting context?" }),
      makePost({ id: "3", title: "Ignoring my instructions on every single turn" }),
      makePost({ id: "4", title: "Feels lobotomized and hallucinating fake APIs" }),
      makePost({ id: "5", title: "Getting super lazy, writing placeholder code" }),
      makePost({ id: "6", title: "Quality dropped off a cliff today, unusable" }),
      makePost({ id: "7", title: "Random question about billing" }),
      ...filler(3),
    ];
    const pulse = scoreModel(claude, posts, false, NOW);
    expect(pulse.status).toBe("red");
    expect(pulse.verdict).toBe("Rough day");
    expect(pulse.receipts.length).toBeGreaterThan(0);
  });

  test("builds clear headline comparing green and red models", () => {
    const greenModel = scoreModel(
      MODELS[2],
      [makePost({ id: "g1", title: "Gemini is working great today!" }), ...filler(9)],
      false,
      NOW,
    );
    const redModel = scoreModel(
      MODELS[0],
      Array.from({ length: 6 }, (_, i) =>
        makePost({ id: `r${i}`, title: "Claude is nerfed and acting dumb today" }),
      ).concat(filler(4)),
      false,
      NOW,
    );
    const { headline, bestPicks, avoidList } = buildHeadline([redModel, greenModel]);
    expect(bestPicks).toEqual(["Gemini"]);
    expect(avoidList).toEqual(["Claude"]);
    expect(headline).toContain("Go with Gemini");
    expect(headline).toContain("Claude");
  });

  test("a full day of normal chatter (2% complaints) stays green", () => {
    const posts = filler(392).map((p, i) => ({ ...p, createdUtc: NOW - i * 220 }));
    for (let i = 0; i < 8; i++) {
      posts.push(makePost({ id: `n${i}`, title: "Claude feels nerfed and dumber lately", createdUtc: NOW - (4 + i * 2) * 3600 }));
    }
    expect(scoreModel(claude, posts, false, NOW).status).toBe("green");
  });

  test("too few posts gives the grey unknown state, not a warning color", () => {
    const pulse = scoreModel(claude, filler(3), false, NOW);
    expect(pulse.status).toBe("unknown");
    expect(pulse.verdict).toBe("Not enough data");
    expect(pulse.summary).toContain("Not enough recent Reddit posts");
  });

  test("an official incident colors the card without inventing Reddit complaints", () => {
    const pulse = scoreModel(claude, filler(20), false, NOW, {
      officialStatus: { indicator: "minor", description: "Partial System Degradation", url: "https://status.anthropic.com" },
    });
    expect(pulse.status).toBe("yellow");
    expect(pulse.summary).toStartWith("Official status: Partial System Degradation.");
    expect(pulse.summary).not.toContain("Mixed reports");
    expect(pulse.summary).toContain("nobody's complaining");
  });

  test("a major incident turns a no-data card red", () => {
    const pulse = scoreModel(claude, [], false, NOW, {
      officialStatus: { indicator: "major", description: "Major Outage", url: "https://status.anthropic.com" },
    });
    expect(pulse.status).toBe("red");
  });

  test("reports how many hours the scanned posts cover", () => {
    const posts = filler(12).map((p, i) => ({ ...p, createdUtc: NOW - i * 3600 }));
    expect(scoreModel(claude, posts, false, NOW).coverageHours).toBe(11);
  });

  test("headline says when there is no data at all", () => {
    const empty = MODELS.map((m) => scoreModel(m, [], false, NOW));
    expect(buildHeadline(empty).headline).toContain("Not enough fresh data");
  });

  test("requires at least 15 scanned posts before baseline ratio escalates status", () => {
    const complaints: RedditPost[] = Array.from({ length: 3 }, (_, i) =>
      makePost({
        id: `b${i}`,
        title: `Thread about Claude response latency ${i}`,
        selftext: "Responses are super slow on my end today.",
        createdUtc: NOW - 16 * 3600,
        score: 0,
        numComments: 0,
      }),
    );
    const baseline = { avgComplaintRate: 0.05, samples: 12 };

    const thin = scoreModel(claude, [...complaints, ...filler(9, "thin")], false, NOW, { baseline });
    expect(thin.counts.totalScanned).toBe(12);
    expect(thin.baselineRatio).toBeGreaterThanOrEqual(2.2);
    expect(thin.status).toBe("green");

    const sufficient = scoreModel(claude, [...complaints, ...filler(12, "suff")], false, NOW, { baseline });
    expect(sufficient.counts.totalScanned).toBe(15);
    expect(sufficient.baselineRatio).toBeGreaterThanOrEqual(2.2);
    expect(sufficient.status).toBe("yellow");
  });
});

describe("isAboutModel", () => {
  test("drops a post about another model family only", () => {
    const post = makePost({ id: "x", subreddit: "ChatGPT", title: "Claude Code feels nerfed today" });
    expect(isAboutModel(post, "chatgpt")).toBe(false);
    expect(isAboutModel(post, "claude")).toBe(true);
  });

  test("keeps comparisons and posts that name no model", () => {
    expect(isAboutModel(makePost({ id: "y", title: "GPT-5 vs Claude for refactors" }), "chatgpt")).toBe(true);
    expect(isAboutModel(makePost({ id: "z", title: "It keeps ignoring my instructions" }), "chatgpt")).toBe(true);
  });
});
