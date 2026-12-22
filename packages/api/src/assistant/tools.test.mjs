import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, test } from "node:test";
import { streamAiCompletion } from "./ai.ts";
import { resolveRunModels } from "./models.ts";
import {
  isSameName,
  localNow,
  matchNames,
  nearRange,
  sortByCloseness,
  toIsoDate,
  toMinor,
} from "./search.ts";
import { messageLocale, scrubToolNames, stepCopy } from "./steps.ts";
import { CHAT_READ_TOOLS, CHAT_WRITE_TOOLS } from "./tools.ts";
import { readImagesWithGemini } from "./vision.ts";

const envBefore = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in envBefore)) delete process.env[k];
  Object.assign(process.env, envBefore);
});

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}

const readBody = async (req) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw);
};

describe("model chains", () => {
  test("the chosen model goes first and the rest stay as backup", () => {
    delete process.env.AI_MODEL;
    delete process.env.AI_CHAT_MODELS;
    const chain = resolveRunModels("qwen/qwen4-35b-a3b", false);
    assert.equal(chain[0], "qwen/qwen4-35b-a3b");
    assert.equal(chain.length, 3);
    assert.deepEqual(resolveRunModels("unknown/x", false), resolveRunModels(null, false));
  });

  test("a text-only choice is not used for images", () => {
    delete process.env.AI_VISION_MODELS;
    const chain = resolveRunModels("nvidia/nemotron-3.5-lightning-30b-a3b", true);
    assert.ok(!chain.includes("nvidia/nemotron-3.5-lightning-30b-a3b"));
  });

  test("falls back to the next model when one fails or stays silent", async () => {
    await withServer(
      async (req, res) => {
        const { model } = await readBody(req);
        if (model === "bad") return void res.writeHead(503).end("down");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (model === "silent") return void res.flushHeaders();
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      },
      async (url) => {
        process.env.NVIDIA_API_KEY = "test-key";
        process.env.NVIDIA_API_URL = url;
        const skipped = [];
        const result = await streamAiCompletion({
          messages: [{ role: "user", content: "hi" }],
          models: ["bad", "silent", "good"],
          firstChunkTimeoutMs: 300,
          attemptTimeoutMs: 2_000,
          callbacks: { onModelFallback: (info) => skipped.push(info) },
        });
        assert.equal(result.content, "ok");
        assert.deepEqual(
          skipped.map((x) => [x.toModel, x.reason]),
          [["silent", "error"], ["good", "timeout"]],
        );
      },
    );
  });
});

describe("provider outage", () => {
  const outage = async (recoverAt, check) => {
    let calls = 0;
    await withServer(
      async (req, res) => {
        await readBody(req);
        if (++calls < recoverAt) return void res.writeHead(503).end("busy");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      },
      async (url) => {
        process.env.NVIDIA_API_KEY = "test-key";
        process.env.NVIDIA_API_URL = url;
        const run = () =>
          streamAiCompletion({ messages: [{ role: "user", content: "hi" }], models: ["a", "b"] });
        await check(run, () => calls);
      },
    );
  };

  test("a 503 from every model gets one more round", () =>
    outage(3, async (run) => assert.equal((await run()).content, "ok")));

  test("and only one", () =>
    outage(Infinity, async (run, calls) => {
      await assert.rejects(run, /503/);
      assert.equal(calls(), 4);
    }));
});

describe("Gemini image reading", () => {
  test("walks its chain and returns the transcription", async () => {
    await withServer(
      async (req, res) => {
        await readBody(req);
        if (req.url.includes("first")) return void res.writeHead(500).end("x");
        res.end(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ text: '{"kind":"receipt","text":"Total 5.00"}' }] } },
            ],
          }),
        );
      },
      async (url) => {
        process.env.GEMINI_API_KEY = "test-key";
        process.env.GEMINI_API_URL = url;
        process.env.GEMINI_VISION_MODELS = "first,second";
        delete process.env.GEMINI_VISION_MODEL;
        const { reading, model } = await readImagesWithGemini({
          dataUrls: ["data:image/png;base64,AAAA"],
        });
        assert.equal(model, "second");
        assert.deepEqual(reading, { kind: "receipt", text: "Total 5.00" });
      },
    );
  });
});

describe("record search", () => {
  test("names ignore accents and case, and tolerate typos only as a last resort", () => {
    const items = [{ names: ["Café Central"] }, { names: ["Supermaxi"] }];
    assert.deepEqual(matchNames("cafe", items), { items: [items[0]], fuzzy: false });
    assert.deepEqual(matchNames("supermaxy", items), { items: [items[1]], fuzzy: true });
    assert.deepEqual(matchNames("netflix", items), { items: [], fuzzy: false });
    assert.ok(isSameName("CAFÉ central", "cafe Central"));
  });

  test("amounts: parsing, close range and order", () => {
    assert.equal(toMinor("$1,200.50"), 120050);
    assert.equal(toMinor("abc"), null);
    assert.deepEqual(nearRange(2500), { min: 2250, max: 2750 });
    assert.deepEqual(nearRange(-300), { min: 200, max: 400 });
    assert.deepEqual(
      sortByCloseness([{ amount: -2700 }, { amount: -2490 }, { amount: 2550 }], 2500).map(
        (r) => r.amount,
      ),
      [-2490, 2550, -2700],
    );
  });

  test("dates are real days, and today is the user's", () => {
    assert.equal(toIsoDate("2026-02-30"), null);
    assert.equal(toIsoDate("2026-02-28"), "2026-02-28");
    const now = new Date("2026-12-23T03:00:00Z");
    assert.deepEqual(localNow("America/Guayaquil", now), { date: "2026-12-22", time: "22:00" });
    assert.equal(localNow("Not/AZone", now).date, "2026-12-23");
  });
});

describe("friendly steps", () => {
  test("follow the language of the message when it is clear", () => {
    assert.equal(messageLocale("Esta es la Credisiman, saldo disponible $372.77", "en"), "es");
    assert.equal(messageLocale("How much did I spend this month?", "es"), "en");
    assert.equal(messageLocale("Netflix 12.99", "en"), "en");
    assert.equal(messageLocale("", "es"), "es");
  });

  test("every tool has its own copy in both languages, without its name", () => {
    for (const tool of [...CHAT_READ_TOOLS, ...CHAT_WRITE_TOOLS]) {
      const { name } = tool.function;
      for (const locale of ["es", "en"]) {
        const copy = stepCopy(name, locale);
        assert.notEqual(copy.done, stepCopy("unknown", locale).done, name);
        assert.ok(!`${copy.running}${copy.done}`.includes("_"));
      }
      assert.ok(!scrubToolNames(`Usé \`${name}\` para verlo`).includes(name));
    }
  });
});
