# Real-Time AI Inference Serving System

An HTTP layer that sits in front of an AI model and keeps it fast and available under load. It batches requests, reuses answers for prompts with the same meaning, stops calling a model that is failing, and reports what it is doing.

Built with Node.js and Express. The batching, the cache and the circuit breaker are written from scratch.

**Main result:** with 64 concurrent users, batching raises throughput from 11.5 to 99.2 requests per second and cuts the median latency from 5.5s to 0.65s.

## Contents

- [Quick start](#quick-start)
- [How a request flows](#how-a-request-flows)
- [Batching](#batching)
- [Semantic cache](#semantic-cache)
- [Circuit breaker](#circuit-breaker)
- [Metrics and logs](#metrics-and-logs)
- [Configuration](#configuration)
- [Development](#development)
- [Limitations and scaling](#limitations-and-scaling)

## Quick start

You only need Docker:

```bash
docker compose up --build
```

This starts the gateway on port 3000 and the model backend on port 4000. The embedding model is downloaded while the image is built, so the gateway itself needs no internet access.

```bash
curl -i http://localhost:3000/infer \
  -H "Content-Type: application/json" \
  -d '{"prompt": "How do I reset my password?"}'
```

```json
{ "requestId": "adae90ed-...", "output": "Simulated answer to: How do I reset my password?" }
```

| Endpoint | Purpose |
| --- | --- |
| `POST /infer` | Answers `{ "prompt": "..." }` (up to 8,000 characters) |
| `GET /metrics` | Numbers about traffic, latency, batches, cache and circuit breaker |
| `GET /health` | Tells whether the gateway is up |

Every response has an `X-Request-Id` header, which matches the log line. Once the cache has been checked, `X-Cache` says `hit`, `miss`, `stale` or `bypass`.

| Status | Error code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | The prompt is missing, empty or too long, or the JSON is malformed |
| 502 | `MODEL_FAILURE`, `MODEL_UNAVAILABLE` | The model answered with an error, or could not be reached |
| 503 | `CIRCUIT_OPEN` | The model is having problems and was not called. `Retry-After` says when to retry |
| 504 | `MODEL_TIMEOUT` | The model did not answer in time |

### The model is a stub

The model backend simulates one GPU. It processes one batch at a time, and a batch takes `80ms + 5ms per prompt`, varied by ±15%. It can be broken on purpose while running:

```bash
# Every call fails
curl -X PATCH http://localhost:4000/admin/faults -H "Content-Type: application/json" -d '{"failureRate": 1}'

# Every call takes 2.5 seconds longer
curl -X PATCH http://localhost:4000/admin/faults -H "Content-Type: application/json" -d '{"extraLatencyMs": 2500}'

# Back to normal
curl -X PATCH http://localhost:4000/admin/faults -H "Content-Type: application/json" -d '{"failureRate": 0, "extraLatencyMs": 0}'
```

## How a request flows

```mermaid
flowchart LR
  client([Client]) --> cache{Similar prompt<br/>in the cache?}
  cache -- yes --> answer([Answer])
  cache -- no --> breaker{Circuit<br/>breaker}
  breaker -- closed --> batcher[Batcher]
  breaker -- open --> stale{Expired answer<br/>in the cache?}
  stale -- yes --> answer
  stale -- no --> error([503])
  batcher -- one batch --> model[Model backend]
  model --> answer
```

The cache comes first, so cached answers keep working while the model is down.

## Batching

A batch is sent when one of these happens:

1. **It is full** (16 requests). It goes out immediately, without waiting for the window.
2. **Its 50ms window has closed and the model is free.** The window starts with the first request in the batch.

If the window closes while the model is still working on an earlier batch, the batch keeps filling instead of waiting in a queue at the model. The model couldn't start it any sooner, so waiting costs nothing and the next batch gets bigger.

**A request that arrives while a batch is at the model** joins the next batch. It never changes the batch that is already running. The next batch leaves when it is full, or when its window has closed and the model is free again.

Every prompt is sent with its request ID and the model returns the same ID with each output. Outputs are matched by ID, not by position. The response never mentions batches.

### Results

10 seconds per row, in Docker, with the cache off so that every request reaches the model. Each user sends its next request as soon as the last one is answered.

| Users | Batching | Requests/s | p50 | p95 | p99 | Average batch |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | off | 11.3 | 89ms | 99ms | 100ms | 1 |
| 1 | on | 7.1 | 139ms | 151ms | 152ms | 1 |
| 8 | off | 11.8 | 673ms | 703ms | 712ms | 1 |
| 8 | on | **45.6** | **177ms** | 190ms | 192ms | 8 |
| 32 | off | 11.6 | 2719ms | 2815ms | 2824ms | 1 |
| 32 | on | **99.2** | **321ms** | 359ms | 361ms | 16 |
| 64 | off | 11.5 | 5516ms | 5548ms | 5555ms | 1 |
| 64 | on | **99.2** | **647ms** | 685ms | 701ms | 16 |

No request failed, and the test checks that every user got the answer to their own prompt.

- **Why it helps:** one prompt takes 85ms, so the model can do about 12 per second. A batch of 16 takes 160ms, which is about 100 per second. Without batching, extra users only make the queue longer.
- **What it costs:** a lone user waits for the full window, so a single request takes 50ms longer (139ms instead of 89ms).
- **Where it stops:** throughput levels off at about 100 per second because batches are limited to 16. A higher `BATCH_MAX_SIZE` raises the limit but makes every batch slower.

The size of the gain depends on the simulated latency. A real model shows the same pattern with different numbers.

### Run the load test

It takes 2 to 3 minutes and runs next to the normal setup without touching it:

```bash
docker compose -f docker-compose.load-test.yml run --rm --build load-test
docker compose -f docker-compose.load-test.yml down
```

Without Docker, after `npm install` in both `gateway` and `model-backend`:

```bash
cd gateway
npm run load-test
```

`USER_COUNTS` (default `1,8,32,64`) and `DURATION_SECONDS` (default `10`) change the load.

## Semantic cache

Each prompt is turned into a vector (an embedding) by `all-MiniLM-L6-v2`, a 23MB model that runs inside the gateway. Prompts with a similar meaning get similar vectors. To be a hit, a cached prompt must:

1. have a cosine similarity of at least **0.85**, and
2. pass the **prompt guard**, which rejects pairs that look alike but need different answers.

The guard is needed because embeddings mostly capture the topic and miss small words that change the answer:

| Prompt A | Prompt B | Similarity | Guard |
| --- | --- | --- | --- |
| How do I install Node.js on Windows? | Steps for installing Node.js on a Windows machine | 0.92 | allows it |
| Convert dollars to rupees | Convert rupees to dollars | 0.98 | rejects: word order |
| Why should I use TypeScript? | Why should I not use TypeScript? | 0.96 | rejects: negation |
| How do I enable dark mode? | How do I disable dark mode? | 0.91 | rejects: opposites |
| Convert 10 USD to INR | Convert 100 USD to INR | 0.90 | rejects: numbers |

Entries expire after an hour (`CACHE_TTL_SECONDS`). When the cache holds 1,000 entries, the least recently used one is dropped. Prompts that the embedding model can't fully read (more than 256 tokens, or with unknown symbols such as emoji) skip the cache.

### Why 0.85

I measured thresholds on 100 pairs of prompts: 40 with the same meaning and 60 with a different one. Of those 60, 20 were written to get past the guard.

| Threshold | Correct hits (of 40) | Wrong hits (of 60) | Wrong hits without the guard |
| --- | --- | --- | --- |
| 0.80 | 30 | 5 | 23 |
| **0.85** | **23** | **3** | **16** |
| 0.90 | 14 | 1 | 10 |

The two mistakes don't cost the same. A missed hit costs one extra model call. A wrong hit gives a user the wrong answer, and nobody notices. So I prefer to miss some hits, but at 0.90 most of the savings are gone too.

**What happens at the margin:**

- **Just below:** "What is the population of India?" and "How many people live in India?" score 0.82. That is a miss, and the model answers the same question twice.
- **Just above:** "Do you ship internationally?" and "Do you ship internationally **for free**?" score 0.89 and the guard finds no conflict. That is a wrong hit. Added details are the main known weakness.

I wrote these pairs myself, so real traffic will differ. In production I would log samples of hits, review them, and adjust the threshold. To repeat the measurement, run `npm run evaluate-cache` in `gateway` (add `-- --details` to see every pair).

### Staleness versus inference cost

A longer TTL saves more model calls but serves older answers. The right value depends on how fast the answers go out of date, not on the model:

| Kind of answer | Sensible TTL |
| --- | --- |
| Definitions, explanations | Days |
| Product and support questions | About an hour (the default) |
| Weather, prices, stock | Minutes, or no cache |

The TTL is one setting for all prompts, so it should fit the answers that change fastest.

An outage changes the tradeoff. Expired answers are therefore kept for another 24 hours (`CACHE_MAX_STALE_SECONDS`) and used **only** when the model can't answer. An old answer is usually better than an error. These responses are marked with `X-Cache: stale`, and the log line keeps the model error that caused it.

## Circuit breaker

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: 5 failures in a row
  Open --> HalfOpen: 10s cooldown passed
  HalfOpen --> Closed: 3 successes in a row
  HalfOpen --> Open: 1 failure
```

| State | New requests |
| --- | --- |
| Closed | All go to the model |
| Open | All are rejected at once with a 503, or get a cached answer |
| Half-open | 10% go to the model as a test, the rest are rejected |

A failure is a model call that returns an error, times out, or takes longer than 2 seconds.

Details that matter:

- **Failures are counted per model call, not per user.** A batch of 16 that fails is one failure. Otherwise a single glitch would open the circuit.
- **A slow call counts as soon as it passes 2 seconds,** not when it ends. Otherwise the breaker would keep sending requests to a stuck model while it waits for the first calls to finish.
- **Late results are ignored.** A call that started before the last state change says nothing about the model now, so it can't close or reopen the circuit.
- **The first request in half-open is a test request,** followed by every 10th one. Recovery doesn't depend on luck when there is little traffic.
- **Requests that were already waiting for a batch** when the circuit opens are rejected too.

## Metrics and logs

`GET /metrics` returns JSON with four parts:

| Part | Answers |
| --- | --- |
| `circuitBreaker` | Is the model considered healthy? How often has the circuit opened? |
| `now` | How many requests are waiting, how many batches are at the model? |
| `recent` | What happened in the last 60 seconds? |
| `sinceStart` | Totals since the gateway started |

### Example with interpretation

After 45 seconds at 50 requests per second, where 40% of the prompts came from a set of 80 common questions (shortened: only `recent`, without empty counters):

```json
{
  "requestsPerSecond": 47.95,
  "latencyMs": {
    "succeeded": { "count": 2250, "p50": 123.7, "p95": 205.7, "p99": 225.4 },
    "answeredByCache": { "count": 795, "p50": 3, "p95": 4.3, "p99": 5.6 },
    "answeredByModel": { "count": 1455, "p50": 150.4, "p95": 210.4, "p99": 228.1 }
  },
  "cache": {
    "hitRate": 0.353,
    "averageHitSimilarity": 0.971,
    "estimatedInferencesSaved": 795,
    "estimatedModelCallsSaved": 244
  },
  "batches": {
    "averageSize": 3.26,
    "sizes": { "1": 15, "2": 109, "3": 144, "4": 120, "5": 46, "6": 12, "8": 1 }
  },
  "model": {
    "calls": 447,
    "errors": {},
    "latencyMs": {
      "roundTrip": { "count": 447, "p50": 98.1, "p95": 116.7, "p99": 124.6 },
      "queue": { "count": 447, "p50": 0, "p95": 0, "p99": 0 },
      "inference": { "count": 447, "p50": 95.4, "p95": 113.5, "p99": 120.3 }
    }
  }
}
```

- **The system is healthy and has room.** The model queue is empty, and batches average 3 of 16 places. Without batching, the model could only do about 12 requests per second.
- **The cache answers 35% of the requests in about 3ms.** The high average similarity (0.971) means most hits are repeats or close rewordings. If it drops towards 0.85, hits are getting riskier.
- **795 prompts were not sent to the model, which is about 244 model calls.** The numbers differ because several prompts share a call.
- **Waiting for a batch costs about 50ms.** Requests answered by the model take 150ms, and the model accounts for 98ms of that.

| If you see | It means |
| --- | --- |
| High `model.queue` | The model gets more than it can handle |
| High `model.inference` | The model itself has become slow |
| `roundTrip` much higher than `queue` + `inference` | The network is slow, or the gateway is too busy, for example with embeddings |
| High latency but a normal `roundTrip` | Requests wait in the gateway for a batch. Check `now.requestsWaiting` |
| High `latencyMs.failed` | Requests wait for a timeout before they fail |

Failed requests have their own latency numbers. A rejected request takes about 4ms, so mixing them in would make latency look best during an outage. For the same reason, model latency covers successful calls only, so check `model.errors` next to it.

### Debugging an incident

I made the model 2.5 seconds slower for 20 seconds under the same traffic. This is what an engineer would see.

**1. Metrics show what is wrong.** The circuit has opened twice, and the errors are timeouts:

```json
"circuitBreaker": { "state": "open", "tripCount": 2, "lastOpenedAt": "2026-12-31T12:23:18.561Z" }
"errors": { "CIRCUIT_OPEN": 474, "MODEL_TIMEOUT": 112 }
"model": { "calls": 411, "errors": { "MODEL_TIMEOUT": 7 } }
```

Seven failed model calls caused 112 failed requests, because the batches had filled up while the model was slow.

**2. The logs show when and why.** Filter on `circuit breaker changed state`:

```
12:23:06  closed    → open       MODEL_SLOW
12:23:16  open      → half-open  cooldown passed
12:23:18  half-open → open       MODEL_SLOW         (the test request was still slow)
12:23:28  open      → half-open  cooldown passed
12:23:29  half-open → closed     model recovered
```

**3. One request shows where the time went.** This is a request from just before the circuit opened:

```json
{
  "level": "info",
  "time": "2026-12-31T12:23:04.903Z",
  "requestId": "c05a4be0-a1e4-443b-96fa-486014928027",
  "cache": "miss",
  "cacheLatencyMs": 3,
  "circuit": "closed",
  "batchId": "84e786f9-2572-47d7-b858-ef2593fce06a",
  "batchSize": 2,
  "modelLatencyMs": 2588.4,
  "modelQueueLatencyMs": 0,
  "modelInferenceLatencyMs": 2587,
  "totalLatencyMs": 2610.1,
  "status": 200,
  "msg": "request completed"
}
```

The queue time is 0 and the inference time is 2,587ms. So the model itself is slow, not overloaded, and the gateway is fine. Meanwhile, the cache still answered 394 of about 1,000 requests.

Each request writes one JSON line, so logs can be filtered by `requestId`, `batchId` (everyone affected by the same model call) or `error.code`. Prompts are never logged, because they can contain private data.

```bash
docker compose logs --no-log-prefix gateway | grep '"level":"error"'
```

## Configuration

All settings have defaults. To change them, copy `.env.example` to `.env`, edit it and restart. The most important ones:

| Setting | Default | Effect |
| --- | --- | --- |
| `BATCH_WINDOW_MS` | 50 | How long the first request in a batch waits for others |
| `BATCH_MAX_SIZE` | 16 | Sends the batch at once when full. 1 turns batching off |
| `CACHE_SIMILARITY_THRESHOLD` | 0.85 | Lower means more hits, but more wrong ones |
| `CACHE_TTL_SECONDS` | 3600 | How long an answer is used |
| `CACHE_MAX_ENTRIES` | 1000 | Size limit. 0 turns the cache off |
| `BREAKER_FAILURE_THRESHOLD` | 5 | Failures in a row that open the circuit |
| `BREAKER_LATENCY_THRESHOLD_MS` | 2000 | Slower model calls count as failures |
| `BREAKER_COOLDOWN_MS` | 10000 | Time from open to half-open |
| `BREAKER_HALF_OPEN_PERCENT` | 10 | Share of requests used as tests |

## Development

Needs Node.js 22 or newer.

```bash
cd model-backend && npm install && npm start   # terminal 1
cd gateway && npm install && npm start         # terminal 2
```

Run `npm test` in either folder. The first gateway start downloads the embedding model.

```
gateway/
  src/
    app.js              routes and the path of a request
    batcher.js          groups requests into batches
    semantic-cache.js   similarity search, TTL and LRU
    prompt-guard.js     catches prompts that only look alike
    embedder.js         turns text into vectors
    circuit-breaker.js  closed, open and half-open states
    model-client.js     calls the model backend
    metrics.js          counters and percentiles
    request-log.js      request IDs and log lines
  scripts/              load test and cache evaluation
model-backend/          the simulated model
```

## Limitations and scaling

What I left out on purpose:

- **One model backend.** There is nothing to route between, so there is no latency-aware routing. With several backends, each would get its own circuit breaker, and batches would go to the healthy one with the lowest recent latency.
- **The cache is shared by all users.** That is fine without logins. With private answers, it must be separated per user or company.
- **Identical prompts that arrive together** all miss, because the first answer isn't stored yet. They could share one model call.
- **State is in memory.** A restart clears the cache, the metrics and the breaker state.

For 10 times the load:

1. **More model backends first.** One model at 100 requests per second is the limit, so the gateway is not the first bottleneck.
2. **A shared queue between gateways and models,** such as Redis Streams. Today each gateway only knows about its own batches. With a queue, a model takes the next batch when it is free, and batches fill up across all gateways.
3. **A shared cache with a vector index.** Today each gateway has its own cache and compares a prompt with every entry. That is fine for 1,000 entries, but not for millions.
4. **Embeddings outside the main thread,** in worker threads or a separate service. In a burst of 60 requests they already keep the gateway busy for about 100ms.
5. **Limits on waiting requests.** When the queue is too long, reject early instead of letting everyone time out.
