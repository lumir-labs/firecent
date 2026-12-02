import assert from "node:assert/strict";
import http from "node:http";
import { describe, test } from "node:test";
import {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_FALLBACK_MODEL,
  streamAiCompletion,
} from "./ai.ts";

describe("AI native HTTP/HTTPS SSE client", () => {
  test("defaults to 10-minute timeout and MiniMax fallback model", () => {
    assert.equal(DEFAULT_AI_TIMEOUT_MS, 600_000);
    assert.equal(DEFAULT_FALLBACK_MODEL, "minimaxai/minimax-m3.1-flash");
  });

  test("streams reasoning, text, tool_calls, and enforces custom timeout", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/slow") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        // Never ends -> triggers TimeoutError
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "think" } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hola" } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "list_unmatched_transfers", arguments: "{}" } }] } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const prevKey = process.env.NVIDIA_API_KEY;
    const prevUrl = process.env.NVIDIA_API_URL;
    process.env.NVIDIA_API_KEY = "test-key";

    try {
      process.env.NVIDIA_API_URL = `http://127.0.0.1:${port}/fast`;
      const result = await streamAiCompletion({
        messages: [{ role: "user", content: "hi" }],
        timeoutMs: 5_000,
      });
      assert.equal(result.reasoningContent, "think");
      assert.equal(result.content, "Hola");
      assert.equal(result.toolCalls.length, 1);
      assert.equal(result.toolCalls[0]?.function.name, "list_unmatched_transfers");
      assert.equal(result.usage.totalTokens, 15);

      process.env.NVIDIA_API_URL = `http://127.0.0.1:${port}/slow`;
      await assert.rejects(
        () =>
          streamAiCompletion({
            messages: [{ role: "user", content: "slow" }],
            timeoutMs: 120,
          }),
        (err) => err instanceof Error && err.name === "TimeoutError",
      );
    } finally {
      if (prevKey === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevKey;
      if (prevUrl === undefined) delete process.env.NVIDIA_API_URL;
      else process.env.NVIDIA_API_URL = prevUrl;
      server.close();
    }
  });

  test("retries overload responses, then gives up or honors the timeout", async () => {
    const hits = {};
    const server = http.createServer((req, res) => {
      hits[req.url] = (hits[req.url] ?? 0) + 1;
      if (req.url === "/recovers" && hits[req.url] === 3) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
        );
        return;
      }
      if (req.url === "/bad-request") {
        res.writeHead(400).end("bad");
        return;
      }
      res
        .writeHead(529, { "Retry-After": req.url === "/waits" ? "30" : "0" })
        .end("overloaded");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    const prevKey = process.env.NVIDIA_API_KEY;
    const prevUrl = process.env.NVIDIA_API_URL;
    process.env.NVIDIA_API_KEY = "test-key";

    const call = (path, timeoutMs = 5_000, extra = {}) => {
      process.env.NVIDIA_API_URL = `${base}${path}`;
      return streamAiCompletion({
        messages: [{ role: "user", content: "hi" }],
        timeoutMs,
        fallbackModel: null,
        ...extra,
      });
    };

    try {
      assert.equal((await call("/recovers")).content, "ok");
      assert.equal(hits["/recovers"], 3);

      await assert.rejects(() => call("/down"), /AI API error \(529\)/);
      assert.equal(hits["/down"], 4);

      await assert.rejects(() => call("/bad-request"), /AI API error \(400\)/);
      assert.equal(hits["/bad-request"], 1);

      await assert.rejects(
        () => call("/waits", 150),
        (err) => err instanceof Error && err.name === "TimeoutError",
      );
      assert.equal(hits["/waits"], 1);
    } finally {
      if (prevKey === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevKey;
      if (prevUrl === undefined) delete process.env.NVIDIA_API_URL;
      else process.env.NVIDIA_API_URL = prevUrl;
      server.close();
    }
  });

  test("falls back to minimaxai/minimax-m3.1-flash with MiniMax params when Kimi fails or hangs", async () => {
    const requests = [];
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      requests.push(parsed);

      if (req.url === "/hang-primary" && parsed.model === "moonshotai/kimi-k3.1-pro") {
        // Primary hangs without sending headers -> triggers primary timeout and falls back
        return;
      }
      if (req.url === "/fail-primary" && parsed.model === "moonshotai/kimi-k3.1-pro") {
        res.writeHead(500).end("primary model error");
        return;
      }

      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Fallback OK" } }] })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const prevKey = process.env.NVIDIA_API_KEY;
    const prevUrl = process.env.NVIDIA_API_URL;
    process.env.NVIDIA_API_KEY = "test-key";

    try {
      // 1) Primary returns 500 -> switches immediately to MiniMax
      process.env.NVIDIA_API_URL = `${base}/fail-primary`;
      const fallbackEvents = [];
      const res1 = await streamAiCompletion({
        messages: [{ role: "user", content: "hola" }],
        timeoutMs: 5_000,
        callbacks: {
          onModelFallback: (info) => fallbackEvents.push(info),
        },
      });
      assert.equal(res1.content, "Fallback OK");
      assert.equal(res1.modelUsed, "minimaxai/minimax-m3.1-flash");
      assert.equal(fallbackEvents.length, 1);
      assert.equal(fallbackEvents[0].fromModel, "moonshotai/kimi-k3.1-pro");
      assert.equal(fallbackEvents[0].toModel, "minimaxai/minimax-m3.1-flash");

      // Verify MiniMax request omits reasoning_effort and sends temperature/top_p/seed
      const minimaxReq = requests.find(
        (r) => r.model === "minimaxai/minimax-m3.1-flash",
      );
      assert.ok(minimaxReq);
      assert.equal("reasoning_effort" in minimaxReq, false);
      assert.equal(minimaxReq.temperature, 1);
      assert.equal(minimaxReq.top_p, 0.95);
      assert.equal(minimaxReq.seed, 0);

      // 2) Primary hangs silently -> switches to MiniMax within total timeout budget
      process.env.NVIDIA_API_URL = `${base}/hang-primary`;
      const res2 = await streamAiCompletion({
        messages: [{ role: "user", content: "hola" }],
        timeoutMs: 400,
      });
      assert.equal(res2.content, "Fallback OK");
      assert.equal(res2.modelUsed, "minimaxai/minimax-m3.1-flash");
    } finally {
      if (prevKey === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevKey;
      if (prevUrl === undefined) delete process.env.NVIDIA_API_URL;
      else process.env.NVIDIA_API_URL = prevUrl;
      server.close();
    }
  });
});
