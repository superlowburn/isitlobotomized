import { describe, expect, test } from "bun:test";
import { MODELS } from "../src/config.ts";
import { buildHeadline, classifyPost, scoreModel } from "../src/scorer.ts";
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
});

describe("scoreModel", () => {
  const claude = MODELS[0];

  test("returns green on a quiet positive day", () => {
    const posts: RedditPost[] = [
      makePost({ id: "a", title: "How do I structure my prompt for SQL?" }),
      makePost({ id: "b", title: "Claude is cooking today, crushed it on my migration" }),
      makePost({ id: "c", title: "Anyone else really impressed with the speed lately?" }),
      makePost({ id: "d", title: "Tips for using MCP servers?" }),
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
    ];
    const pulse = scoreModel(claude, posts, false, NOW);
    expect(pulse.status).toBe("red");
    expect(pulse.verdict).toBe("Rough day");
    expect(pulse.receipts.length).toBeGreaterThan(0);
  });

  test("builds clear headline comparing green and red models", () => {
    const greenModel = scoreModel(
      MODELS[2],
      [makePost({ id: "g1", title: "Gemini is working great today!" })],
      false,
      NOW,
    );
    const redModel = scoreModel(
      MODELS[0],
      Array.from({ length: 6 }, (_, i) =>
        makePost({ id: `r${i}`, title: "Claude is nerfed and acting dumb today" }),
      ),
      false,
      NOW,
    );
    const { headline, bestPicks, avoidList } = buildHeadline([redModel, greenModel]);
    expect(bestPicks).toEqual(["Gemini"]);
    expect(avoidList).toEqual(["Claude"]);
    expect(headline).toContain("Go with Gemini");
    expect(headline).toContain("Claude");
  });
});
