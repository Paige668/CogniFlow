<!-- cSpell:ignore CogniFlow pgvector NestJS BullMQ -->
# CogniFlow

A document question-answering agent. You sign in, upload text documents, they are split into chunks and embedded in the background and stored in PostgreSQL with pgvector, and a chat model decides through tool calling when to search them before it answers. Each user's documents are private: no other account can list, read, delete or search them.

Built with NestJS 11, Next.js 16 (React 19), Clerk for sign-in, PostgreSQL + pgvector, Redis + BullMQ and the Vercel AI SDK v6 with OpenAI models.

> **Status:** a learning project, not production software. Last run end to end on 2026-10-14 with a funded OpenAI key: a Markdown upload reached `READY` in about 1 second, and `gpt-4o` answered questions about it by calling the search tool. That run showed two retrieval problems. A fact that starts just after character 500 of the document was missed, because the search tool returned only the first 500 characters of each match. And because each document had one vector, every search query scored between 0.46 and 0.56 against it, around the fixed 0.5 cut-off: the same question was answered in one run and "not found" in the next, depending on how the model worded its search.
>
> On 2026-12-16 documents were split into chunks, the tool started returning whole chunks, and the cut-off was re-chosen on a small retrieval eval. On that eval's held-out half, the answer passage reached the model for 8 of 12 questions, against 0 of 12 before; see [Retrieval evaluation](#retrieval-evaluation) for the conditions. The chat has not been run end to end since this change.
>
> Sign-in and per-user document isolation were added on 2026-11-21. They are covered by unit and HTTP-level tests, and search isolation also by tests against a real PostgreSQL (see [Tests](#tests)), but they have not yet been run end to end against a real Clerk instance with two accounts.

---

## How it works

```text
Next.js web app (port 3001) ◄──► Clerk (sign-in, session tokens)
        │  upload / chat / flags / metrics, each with "Authorization: Bearer <session token>"
        ▼
NestJS API (port 3000) ──► OpenAI (embeddings, chat)
   │   checks the token with Clerk's public key (JWKS)
   │            │
   ▼            ▼
PostgreSQL    Redis
+ pgvector    BullMQ queue "documents"
```

**Sign-in and ownership.** The web app signs users in with Clerk and sends the Clerk session token as a Bearer token on every API call. A global NestJS guard verifies it (`@clerk/backend` `verifyToken`, with the `azp` claim checked against `CLERK_AUTHORIZED_PARTIES`) and puts the user ID on the request; every route needs it except the `GET /` liveness check. Each document row has a `userId`, and every query takes the owner from the verified token, never from the request body: listing filters on it, reading and deleting match `id` and `userId` together and answer `404` for a document that belongs to someone else, so other users' document IDs cannot be probed. The search tool puts the owner filter in the `WHERE` clause, so it applies before `ORDER BY ... LIMIT 3`: the top results are chosen among the caller's chunks only. Each chunk row carries a copy of its document's owner, and its foreign key is `(documentId, userId)` → `documents(id, userId)`, so the database rejects a chunk whose owner differs from its document's. The user ID is not part of the tool's input, so the model cannot ask for someone else's documents.

**Upload.** `POST /documents` stores the document with status `PENDING` and queues a job that carries only the document ID. A BullMQ worker loads the content and splits it into chunks of 800 characters that start 600 characters apart, so neighbouring chunks share 200 characters and any passage of up to 200 characters lies whole inside one chunk. It embeds all chunks with `text-embedding-3-small` (1536 dimensions) in one batch, then in one transaction replaces the document's rows in `document_chunks` and marks the document `READY`; on failure it marks it `FAILED` with the reason. A document without text is marked `FAILED` without calling OpenAI. Deleting a document deletes its chunks (`ON DELETE CASCADE`).

**Retries.** The queue owns retries: 3 attempts with exponential backoff (5 s, then 10 s). Errors that retrying cannot fix fail on the first attempt: a missing or rejected API key, an account without credits (OpenAI's `insufficient_quota`, which arrives as a 429 like a rate limit), or an input that is too long. Embedding failures are never hidden; an earlier version stored a random vector instead, and the migration that added `status` cleared those placeholder vectors.

**Chat.** `POST /documents/chat` streams the answer as chunked plain text. The model (`gpt-6-luna`, or `gpt-6.1-terra` when the `use_large_model` flag is on) can call one tool, `search_knowledge_base`, defined with a Zod schema. The tool embeds the query and returns the 3 chunks with the highest cosine similarity, each with its whole text, the document's file name and the chunk's position. There is no vector index, so every search compares the query with all of the caller's chunks (exact, not approximate). The agent can take up to 3 steps, so it can read the search results and then answer.

**Request validation.** A global `ValidationPipe` checks request bodies against their DTOs and returns `400` with the reasons. A chat message must have `role` `user` or `assistant` and a string `content`; a `system` message from the client is rejected, because the system prompt is set on the server. Properties that a DTO does not declare are rejected, not silently dropped.

**Errors in chat.** If the model or provider fails before any answer text, the API returns `502` with a short message; the details go to the server log. If it fails midway, the API drops the connection so the client cannot mistake a partial answer for a complete one. The web app shows the error and keeps any partial text, marked as incomplete.

**Web app.** A sign-in screen for signed-out visitors; after sign-in, one page with the chat, a document panel (upload, status, failure reason, delete), a flags panel, a metrics panel and Clerk's user menu. Switching accounts clears the chat and the document list. Model output is rendered as text, never as HTML; only `**bold**` is turned into markup.

---

## Run it locally

Requirements: Node.js 20.9+, Docker, an OpenAI API key with credits, and a Clerk application (free development instance from the [Clerk dashboard](https://dashboard.clerk.com)). Without a working OpenAI key, uploads end up `FAILED` and chat returns `502`; there is no offline mode. Without Clerk keys, the API answers `500` ("Sign-in is not set up on the server").

```bash
git clone git@github.com:Paige668/CogniFlow.git
cd CogniFlow
npm install

# PostgreSQL with pgvector (5432) and Redis (6379)
docker compose up -d
```

Create `apps/api/.env`:

```env
POSTGRES_USER=postgres
POSTGRES_PASSWORD=postgres
POSTGRES_DB=cogniflow
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/cogniflow?schema=public"
REDIS_HOST=localhost
REDIS_PORT=6379
OPENAI_API_KEY=sk-...
PORT=3000
# Clerk: secret key from the dashboard's API keys page. CLERK_JWT_KEY (the PEM public key)
# may be set instead or as well, to verify tokens without a network call to Clerk.
CLERK_SECRET_KEY=sk_test_...
# Origins allowed in the token's azp claim (the web app's URL); comma-separated.
CLERK_AUTHORIZED_PARTIES=http://localhost:3001
```

Create `apps/web/.env.local`:

```env
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
NEXT_PUBLIC_API_URL=http://localhost:3000
```

Apply the migrations and start both apps. The `document_chunks` migration marks documents that were `READY` as `FAILED` ("delete and re-upload"), because they have no chunks yet:

```bash
cd apps/api && npx prisma migrate deploy && cd ../..
npm run dev
```

Open `http://localhost:3001` and sign in. The web app calls the API at `NEXT_PUBLIC_API_URL` (default `http://localhost:3000`).

The `document_owner` migration gives documents uploaded before sign-in existed the placeholder owner `legacy-unowned`, which no Clerk user ID can match, so nobody can see them. Delete them, or hand one to a user with `UPDATE "documents" SET "userId" = 'user_...' WHERE "userId" = 'legacy-unowned';`.

---

## API

Every route except `GET /` needs `Authorization: Bearer <Clerk session token>`. A missing, expired or forged token gets `401`.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/` | Liveness check; no sign-in needed. |
| `POST` | `/documents` | Upload a file (`multipart/form-data`, field `file`) as the signed-in user. Returns the document with `status: "PENDING"`. |
| `GET` | `/documents` | List the caller's documents, newest first, with `status` and `error`. |
| `GET` | `/documents/:id` | Get one of the caller's documents; `404` if it does not exist or belongs to someone else. |
| `DELETE` | `/documents/:id` | Delete one of the caller's documents and its chunks; returns `{ "id": ... }`, or `404` as above. |
| `POST` | `/documents/chat` | Body `{ "messages": [{ "role": "user", "content": "..." }] }`. Streams the answer as `text/plain`; the search tool sees only the caller's documents. Returns `400` for an invalid body and `502 { "message": ... }` when the model fails. |
| `GET` | `/flags` | List runtime flags. |
| `POST` | `/flags/:name` | Toggle a flag. |
| `GET` | `/metrics` | In-memory request counts, average duration per endpoint, chat requests and error count. |

Example:

`$TOKEN` is a session token, e.g. from `await window.Clerk.session.getToken()` in the browser console of the signed-in web app (it expires after about a minute).

```bash
curl -H "Authorization: Bearer $TOKEN" -F "file=@notes.md" http://localhost:3000/documents

curl -N http://localhost:3000/documents/chat \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"What do my notes say about deadlines?"}]}'
```

### Runtime flags

| Flag | Default | Effect |
| --- | --- | --- |
| `use_large_model` | off | `gpt-6.1-terra` when on, `gpt-6-luna` when off |
| `rag_enabled` | on | Gives the model the search tool; off means plain chat |
| `streaming_enabled` | on | Listed, but not used by the code yet |

Flags and metrics live in process memory: they reset on restart and are not shared between instances.

---

## Tests

```bash
cd apps/api && npx jest
```

59 unit and HTTP-level tests, with the database and OpenAI mocked:

- `documents.processor.spec.ts` (10 tests): the worker embeds a document's chunks in one call without SDK retries and stores them, with the document's owner, in one transaction with the `READY` update; a long document becomes overlapping chunks, each stored with its own vector; a document without text fails without an API call; the retry and failure rules, including fail-fast on a rejected key, a missing key, an input that is too long and an account without credits.
- `chunking.spec.ts` (10 tests): chunk positions and overlap, no redundant last chunk, every passage of up to 200 characters inside one chunk, invalid sizes rejected.
- `documents.controller.spec.ts` (23 tests): the chat endpoint's success path, a `502` before any text, a dropped connection on a mid-answer failure, and an empty answer; over HTTP with the real global guard and validation pipe, a `400` for a client `system` message and other malformed chat bodies; a `401` for a missing, malformed or rejected token (without leaking the reason), a `500` when the server has no Clerk key, and the user from the token reaching every documents route.
- `documents.service.spec.ts` (6 tests): uploads are stored under the caller; listing, reading and deleting filter on the owner, and another user's document gives `404` without being deleted.
- `agent.service.spec.ts` (5 tests): the search SQL ranks chunks, binds the owner as a parameter (never in the SQL text) and filters on it in the `WHERE` clause, before `ORDER BY ... LIMIT`; results carry the whole chunk text.
- `clerk-auth.spec.ts` (4 tests): the token verifier fails closed without a key, returns the token's subject and passes the authorized parties to Clerk; the liveness route stays public.
- `app.controller.spec.ts` (1 test).

```bash
cd apps/api && npm run test:int   # needs Docker (PostgreSQL with pgvector); no OpenAI calls
```

4 tests against a real PostgreSQL with pgvector, in a separate `cogniflow_test` database, with hand-made vectors: a user gets only their own chunks even when another user's chunks match the query better and would fill `LIMIT 3` if the owner were filtered afterwards; the 3 most similar chunks come back best first, however weak they are; deleting a document deletes its chunks and no one else's; a chunk whose owner differs from its document's is rejected.

Checked by hand on 2026-12-16: removing the owner filter from the search SQL fails 3 unit tests and 2 integration tests, and moving it after `LIMIT 3` fails the first integration test. Removing it from the list query fails 1 unit test (2026-11-21).

The repository also has shell scripts (`test-upload.sh`, `test-chat.sh`) for manual checks against a running API.

---

## Retrieval evaluation

`apps/api/eval/` measures whether the search tool hands the model the passage that answers a question.

- **Data:** 5 English Markdown documents, 956 to 4,479 characters (15,415 in all): 4 written for the eval about a fictional company, plus the meeting notes from the 2026-10-14 end-to-end run. 30 questions: 24 whose answer passage is labelled with its exact text (at most 200 characters, occurring once), and 6 that no document answers. 20 of the 24 answers start at or after character 500 of their document.
- **Split:** each question is fixed in advance as `tune` (15) or `test` (15), 12 answerable and 3 unanswerable in each, spread over the documents. The cut-off is chosen on `tune` only; `test` is only reported.
- **Method:** `npm run eval:retrieval -- <label>` (from `apps/api`; needs Docker and the OpenAI key in `apps/api/.env`, and embeds about 5,000 tokens per run) stores the documents through the real worker code in a separate `cogniflow_eval` database and sends each question, as written, through the real search code (`AgentService.searchKnowledgeBase`) with `text-embedding-3-small`. A question counts as a hit when one of the up to 3 texts returned to the model contains its whole answer passage. Results go to `eval/results/<label>.json`. `npm run eval:threshold -- <label>` tries cut-offs 0.00 to 0.80 on the tune questions and keeps the one with the best mean of hit rate@3 and the share of unanswerable questions that get no result.
- **What this part does not measure:** the queries the chat model writes itself, and whether its final answer is right. The answer eval below does.

Results on the 15 **test** questions:

| | Cut-off | Hit rate@3 (12 answerable) | No result (3 unanswerable) |
| --- | --- | --- | --- |
| Before: one vector per document, first 500 characters | 0.5 | 0 / 12 | 2 / 3 |
| Before, with its own cut-off chosen on tune | 0.43 | 0 / 12 | 2 / 3 |
| After: 800/200 chunks, whole chunk returned | 0.5 | 8 / 12 | 2 / 3 |
| After, cut-off chosen on tune | 0.47 | 8 / 12 | 2 / 3 |

The gain comes from chunking. Choosing the cut-off on the tune half raised the tune hit rate from 8/12 to 10/12 but changed nothing on the test half. With 12 answerable test questions, one question is 8 percentage points. Of the 4 test misses, 3 had the answer chunk in the top 3 but below the cut-off; without any cut-off the test hit rate would be 11/12, but no unanswerable question would get an empty result. The unanswerable question that still gets results (a consultant's hourly rate) scores 0.62 against the contract's pricing section, higher than most correct answers, so no cut-off separates it. Repeated runs differ slightly because embeddings vary by up to about 0.001.

### Why there is no cut-off any more (2026-12-27)

A real CV broke the tuned cut-off: for most questions the right passage was in the top 3, but below 0.47. A CV chunk mixes many topics, so its similarity to any one question is low. The tuning rule was also wrong. It counted an empty search result as the only right outcome for a question without an answer, although the model can refuse by itself.

So the final answers were measured too (`npm run eval:answers -- <label>`), on 42 questions: the 30 above plus 12 about a fictional CV, written before any score was seen.

| Right answers from `gpt-6-luna` | Cut-off 0.47 | No cut-off |
| --- | --- | --- |
| 24 questions of the first set | 12 | **24** |
| 10 questions about the CV | 2 | **9** |
| 8 questions no document answers: says so | 8 | **8** |

`gpt-4o` gave the same picture (14 and 0 right with the cut-off, 24 and 9 without, 8 of 8 refused). One run per model, graded by reading, on 6 short documents. The price is that 3 passages always go to the model, and that refusing now depends on the model, so this eval has to be repeated after a change of model or prompt.

---

## Deployment files

`apps/api/Dockerfile` and `apps/web/Dockerfile` build the two apps. `k8s/` holds Kubernetes manifests for PostgreSQL, Redis, the API and the web app; they expect locally built images named `cogniflow-api:latest` and `cogniflow-web:latest`. The manifests do not pass the Clerk keys yet. `docker-compose.yml` runs only PostgreSQL and Redis.

---

## Known limitations

- **No roles.** Every signed-in user is equal. `/flags` and `/metrics` only require sign-in, so any signed-in user can switch the model or turn search off, and the metrics count everyone's requests.
- **Isolation partly tested against the database.** Search isolation and chunk deletion are tested against a real PostgreSQL; listing, reading and deleting documents only with a mocked database. A two-account check with real Clerk sessions has not been run yet.
- **Simple chunking.** Chunks are cut every 600 characters regardless of sentences or headings, so a fact near a boundary can be split from its context (one eval miss is of this kind). Lengths are counted in UTF-16 code units, not tokens, so the same 800 characters are far more tokens in Chinese than in English, and a character outside the Basic Multilingual Plane (e.g. an emoji) can be cut in half at a boundary. The 800/200 sizes were not tuned.
- **Refusing depends on the model.** The search always returns its 3 best passages, also when none is relevant, and the model decides whether they answer the question. That held for 8 of 8 questions in the eval, which is a small sample. There is no reranking.
- **Small, self-written eval.** 42 questions over 6 short English documents, written by the same person, so question wording may be closer to the documents than real users' questions.
- **No vector index.** Search compares the query with every chunk of the caller, which is exact but slows down as documents grow. An approximate index (e.g. HNSW) would apply the owner filter to the candidates it returns, so `LIMIT 3` could come back with fewer results; that would need re-checking.
- **Very large documents.** The worker inserts all chunks of a document in one statement with 7 parameters each, and Prisma allows at most 32,767 parameters per statement, so a document over about 4,680 chunks (about 2.8 million characters) would fail, as would an embedding request over the provider's per-request token limit. Uploads are not size-limited.
- **Text files only.** PDF and Word uploads are accepted but their text is not extracted; a placeholder sentence is stored and embedded instead.
- **Citations are not enforced.** The system prompt asks the model to name the documents it used; nothing checks that it does.
- **Background job gaps.** The document is saved before its job is queued, so if queuing fails it stays `PENDING`. A job that stalls because the worker crashed also leaves it `PENDING`. A `FAILED` document has to be deleted and uploaded again.
- **Answers are graded by hand.** The answer eval saves the answers, and a person has to read and grade them; it does not run automatically.

## Project structure

```text
apps/
  api/                 NestJS API
    prisma/            schema and migrations
    eval/              retrieval eval: documents, labelled questions, scripts, results
    test/              integration tests against PostgreSQL (npm run test:int)
    src/auth/          Clerk token verifier, global guard, @Public and @CurrentUserId
    src/documents/     upload, chunking, worker, agent, chat endpoint
    src/embedding.service.ts
    src/feature-flags.*  src/metrics.*  src/logging.interceptor.ts
  web/                 Next.js app (app/page.tsx, proxy.ts for Clerk)
packages/              shared ESLint, TypeScript and UI config
k8s/                   Kubernetes manifests
docker-compose.yml     PostgreSQL + Redis for development
```
