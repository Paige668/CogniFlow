<!-- cSpell:ignore CogniFlow pgvector NestJS BullMQ -->
# CogniFlow

A document question-answering agent. You sign in, upload documents and ask questions; the chat model decides when to search your documents, answers from the passages it finds and names the file. Each user's documents are private: no other account can list, read, delete or search them.

There are two interchangeable backends for reading and searching documents, chosen by one setting:

| `SEARCH_BACKEND` | Reads | Chunks and embeds in | Searches in |
| --- | --- | --- | --- |
| `pgvector` (default) | text files | a BullMQ worker in the API | PostgreSQL + pgvector |
| `azure` | text files and PDFs | a Python Azure Function, started by Event Grid | Azure AI Search |

An MCP server lets AI apps such as Cursor or Claude search the same documents ([how](#search-the-documents-from-an-ai-app-mcp)).

Built with TypeScript (NestJS 11, Next.js 16, React 19, Vercel AI SDK v6), Python 3.12 (Azure Functions), PostgreSQL + pgvector, Redis + BullMQ, Azure (Blob Storage, Event Grid, Functions, AI Search), OpenAI models and Clerk for sign-in.

**A question about an uploaded PDF, answered with the name of the file:**

![Chat: the fee and launch date of instant payouts, with product-roadmap-2027.pdf as the source](docs/images/chat-answer.png)

**When the documents do not hold the answer, it says so:**

![Chat: asked for a salary expectation that is not in the resume, the agent says it could not find it](docs/images/chat-no-answer.png)

**Each upload shows its status; a PDF without text fails with the reason:**

![Document list: three PDFs are searchable, scanned-invoice.pdf failed because it holds no text](docs/images/documents.png)

The people and companies in these documents are fictional.

## Measured, not assumed

Results of a small eval: 42 questions about 6 short documents. Details and limits are in [Evaluation](#evaluation).

- **A similarity cut-off was hiding right answers.** Without it, right answers went from 14 to 33 of 34, and the model still admitted that it had no answer for all 8 questions the documents do not cover.
- **Azure AI Search finds the same passages as pgvector:** 32 of 34 in the top 3 with both. Hybrid search (keywords and vector) did no better, so it was left out.
- **Changing the chat model needed a code change.** After the move from `gpt-4o` to `gpt-6-luna`, 5 of 84 answers were empty, because the model used all its steps for searching. The eval showed it; the unit tests did not.

> **Status:** a learning project, not production software. The Azure backend was tried in the browser on 2026-12-27 with a real PDF and a real sign-in. The model change and the removal of the cut-off came later that day and were tried in the browser too, with the fictional PDFs from the eval.

---

## Architecture

![Architecture: the web app calls the NestJS API; with the Azure backend a file goes to Blob Storage, Event Grid starts a Python function, and the function writes chunks to AI Search](docs/images/architecture.png)

The diagram's source is [docs/architecture.mmd](docs/architecture.mmd) (Mermaid).

With `SEARCH_BACKEND=pgvector` nothing in the Azure box is used: a worker in the API does the work of the function, and the chunks live in PostgreSQL.

## How it works

**Sign-in and ownership.** The web app signs users in with Clerk and sends the Clerk session token as a Bearer token on every API call. A global NestJS guard verifies it (`@clerk/backend` `verifyToken`, with the `azp` claim checked against `CLERK_AUTHORIZED_PARTIES`) and puts the user ID on the request; every route needs it except the `GET /` liveness check. Each document row has a `userId`, and every query takes the owner from the verified token, never from the request body: listing filters on it, reading and deleting match `id` and `userId` together and answer `404` for a document that belongs to someone else, so other users' document IDs cannot be probed. Both search backends apply the owner filter before they pick the 3 best chunks, so they choose among the caller's chunks only. In PostgreSQL, each chunk row carries a copy of its document's owner, and its foreign key is `(documentId, userId)` → `documents(id, userId)`, so the database rejects a chunk whose owner differs from its document's. The user ID is not part of the tool's input, so the model cannot ask for someone else's documents.

**Upload, pgvector.** `POST /documents` stores the document with status `PENDING` and queues a job that carries only the document ID. A BullMQ worker splits the content into chunks of 800 characters that start 600 characters apart, so any passage of up to 200 characters lies whole inside one chunk. It embeds all chunks with `text-embedding-3-small` (1536 dimensions), then in one transaction replaces the document's chunks and marks it `READY`; on failure it marks it `FAILED` with the reason.

**Upload, Azure.** The API stores the file in Blob Storage under `documents/{userId}/{documentId}/source` and queues a job that waits for the result. Event Grid tells the function about the new file. The function extracts the text (PDF or UTF-8), cuts it into the same chunks, embeds them and writes them to the index. Then it writes a result file with the status, the reason of a failure and the text. The job looks for that file every 2 seconds and updates the document; after about 5 minutes without one, the document is `FAILED`. Details worth knowing:

- Event Grid can deliver an event twice. Chunk keys are `{documentId}-{chunkIndex}`, so a second run overwrites the chunks instead of doubling them.
- The result goes to another container than the uploads, or it would start the function again.
- Azure AI Search returns its own score, `1 / (2 - cosine)`. The API converts it back, so both backends give the same number.
- After a search, PostgreSQL has the last word: chunks of documents that are deleted, not `READY` or someone else's are dropped.

**Retries (pgvector).** The queue owns retries: 3 attempts with exponential backoff (5 s, then 10 s). Errors that retrying cannot fix fail on the first attempt: a missing or rejected API key, an account without credits (OpenAI's `insufficient_quota`, which arrives as a 429 like a rate limit), or an input that is too long. Embedding failures are never hidden; an earlier version stored a random vector instead, and the migration that added `status` cleared those placeholder vectors.

**Chat.** `POST /documents/chat` streams the answer as chunked plain text. The model (`gpt-6-luna`, or `gpt-6.1-terra` when the `use_large_model` flag is on) can call one tool, `search_knowledge_base`, defined with a Zod schema. The tool embeds the query and returns the 3 chunks with the highest cosine similarity, each with its whole text, the document's file name and the chunk's position. Both backends compare the query with all of the caller's chunks (exact, not approximate) and return the same cosine similarity. The agent takes up to 3 steps, and the last one may not call tools, so it always ends with an answer. The optional setting `CHAT_EXTRA_INSTRUCTIONS` adds text to the system prompt.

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

This uses the pgvector backend. For PDFs, set up [Azure](#use-the-azure-backend).

Open `http://localhost:3001` and sign in. The web app calls the API at `NEXT_PUBLIC_API_URL` (default `http://localhost:3000`).

The `document_owner` migration gives documents uploaded before sign-in existed the placeholder owner `legacy-unowned`, which no Clerk user ID can match, so nobody can see them. Delete them, or hand one to a user with `UPDATE "documents" SET "userId" = 'user_...' WHERE "userId" = 'legacy-unowned';`.

### Use the Azure backend

Requirements: an Azure subscription, the Azure CLI (`az login`), Azure Functions Core Tools 4 (`func`) and Python 3.12. The script creates a resource group with a storage account, a free-tier search service, a function app on the Flex Consumption plan and an Event Grid subscription. It can be run again safely.

```bash
cd apps/doc-functions
python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
infra/deploy.sh                       # creates the resources and deploys the function
infra/api-env.sh >> ../api/.env       # adds the four AZURE_ settings; run it once
cd ../.. && SEARCH_BACKEND=azure npm run dev
```

The resources it creates, as the Azure portal lists them:

![Azure portal: function app, AI Search, Event Grid topic, storage account and monitoring, in Sweden Central](docs/images/azure-resources.png)

A wrong `SEARCH_BACKEND` or a missing Azure setting stops the API at startup. To delete everything again: `az group delete --name rg-cogniflow`.

### Search the documents from an AI app (MCP)

An [MCP](https://modelcontextprotocol.io) server gives an AI app two read-only tools: `search_documents` (the same search the chat uses, up to 3 passages) and `list_documents` (file names and status). The app's own model reads the passages and writes the answer.

**Claude Code searches the documents through the server and answers from them:**

![Claude Code: asked for the launch date and fee of instant payouts, it calls search_documents, gets three passages and answers with product-roadmap-2027.pdf as the source](docs/images/mcp-search.png)

The app starts the server as a local process and talks to it over stdin and stdout. PostgreSQL has to be running, with `apps/api/.env` filled in as above; the API, the web app and Redis do not. Build it once:

```bash
npm install && cd apps/api && npx prisma generate && npm run build
```

Then add it to the app's MCP settings, for example `.mcp.json` in the project folder for Claude Code, or `~/.cursor/mcp.json` for Cursor:

```json
{
  "mcpServers": {
    "cogniflow": {
      "command": "node",
      "args": ["/absolute/path/to/CogniFlow/apps/api/dist/mcp/main.js"],
      "env": { "COGNIFLOW_USER_ID": "user_..." }
    }
  }
}
```

`COGNIFLOW_USER_ID` is the Clerk user ID whose documents may be read (Clerk dashboard → Users). It is fixed at startup and is not an input of either tool, so the model cannot ask for another user's documents. To search in Azure, add `"SEARCH_BACKEND": "azure"` to `env`.

---

## API

Every route except `GET /` needs `Authorization: Bearer <Clerk session token>`. A missing, expired or forged token gets `401`.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/` | Liveness check; no sign-in needed. |
| `POST` | `/documents` | Upload a file (`multipart/form-data`, field `file`) as the signed-in user. Returns the document with `status: "PENDING"`. |
| `GET` | `/documents` | List the caller's documents, newest first, with `status` and `error`. |
| `GET` | `/documents/:id` | Get one of the caller's documents; `404` if it does not exist or belongs to someone else. |
| `DELETE` | `/documents/:id` | Delete one of the caller's documents and its chunks (and its files, in Azure mode); returns `{ "id": ... }`, or `404` as above. |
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
cd apps/api && npx jest             # 93 unit and HTTP-level tests; no network
cd apps/api && npm run test:int     # 6 tests on a real PostgreSQL with pgvector (needs Docker)
cd apps/doc-functions && .venv/bin/python -m pytest   # 33 tests of the function
```

What they cover, beyond the normal paths:

- **Isolation:** the owner filter runs before the 3 best chunks are picked, in SQL and in the Azure filter, and a user ID cannot change either query. On PostgreSQL, a user gets their own chunks even when another user's match better.
- **Failures:** which errors are retried and which are not; a `502` before any answer text and a dropped connection after it; a result file that never arrives; a document deleted while the function works on it.
- **The agent:** a model that keeps searching still ends with an answer (with a mock model).
- **Configuration:** the real modules are built for each `SEARCH_BACKEND`. This was added after a bug that every unit test had missed: search used Azure while uploads still went to pgvector.
- **The MCP server:** a real MCP client starts it as a process, searches as one of two users and gets only that user's text; any log line on stdout, which would break the protocol, fails the test.
- **The function:** PDFs with text, scans, damaged and encrypted files, wrong file types, and a second run that leaves no old chunks behind.

---

## Evaluation

`apps/api/eval/` holds the documents, the questions, the scripts and every result file.

- **Data:** 6 English documents, 956 to 4,479 characters: internal documents of a fictional company and a fictional CV, as Markdown and as PDF. 42 questions: 34 with a labelled answer passage and 8 that no document answers. The 12 questions about the CV were written before any score was seen.
- **Search:** does one of the 3 returned passages contain the whole answer passage?
- **Answers:** the real chat code answers every question, and a person grades the answers by reading them.

### pgvector against Azure

Questions whose answer passage is in the top 3, of 34:

| Search | Markdown | PDF |
| --- | --- | --- |
| pgvector | 32 | not supported |
| Azure AI Search, vector | 32 | 33 |
| Azure AI Search, hybrid | 32 | 32 |

pgvector and Azure vector search returned the same documents in the same order for all 42 questions. Hybrid search found two passages that vector search missed, and missed two others.

### Why there is no similarity cut-off

The search used to drop passages with a similarity of 0.47 or less. The value had been tuned on 15 questions. A real CV broke it: for most questions the right passage was in the top 3, but below 0.47, because a CV chunk mixes many topics and is not very similar to any single question. The tuning rule was also wrong: it counted an empty search result as the only right outcome for a question without an answer, although the model can refuse by itself. Measuring the final answers showed it:

| Right answers from `gpt-6-luna` | Cut-off 0.47 | No cut-off |
| --- | --- | --- |
| 24 questions about company documents | 12 | **24** |
| 10 questions about the CV | 2 | **9** |
| 8 questions no document answers: says so | 8 | **8** |

`gpt-4o` gave the same picture: 14 and 0 right with the cut-off, 24 and 9 without, 8 of 8 refused. The price is that 3 passages always go to the model, and that refusing now depends on the model, so the eval has to be repeated after a change of model or prompt.

### Why documents are split into chunks

The first version had one vector per document and gave the model only its first 500 characters. On 12 held-out questions the answer passage reached the model for 0; with chunks of 800 characters, returned whole, for 8. The cut-off explains 3 of the 4 misses.

### Limits

Few and short documents, questions written by the author, one run per setting, answers graded by one person. The PDFs are simple one-column files; text from a designed CV comes out much messier.

### Run it

```bash
cd apps/api      # needs Docker and OPENAI_API_KEY; uses its own database, cogniflow_eval
npm run eval:retrieval -- my-run             # pgvector
npm run eval:retrieval -- my-run azure pdf   # Azure, vector and hybrid; needs the deployed function
npm run eval:answers -- my-run               # answers with and without the old cut-off
```

---

## Deployment files

`apps/api/Dockerfile` and `apps/web/Dockerfile` build the two apps. `k8s/` holds Kubernetes manifests for PostgreSQL, Redis, the API and the web app; they expect locally built images named `cogniflow-api:latest` and `cogniflow-web:latest`. The manifests do not pass the Clerk keys yet. `docker-compose.yml` runs only PostgreSQL and Redis. The Azure resources are created by `apps/doc-functions/infra/deploy.sh`.

---

## Known limitations

- **No roles.** Every signed-in user is equal. `/flags` and `/metrics` only require sign-in, so any signed-in user can switch to the more expensive model or turn search off, and the metrics count everyone's requests.
- **Isolation partly tested against real services.** Search isolation is tested against a real PostgreSQL and was checked on Azure with two test users; listing, reading and deleting only with a mocked database. A check with two real Clerk accounts has not been run yet.
- **Documents stay in the backend they were uploaded to.** Switching `SEARCH_BACKEND` moves nothing. The panel still shows documents of the other backend as searchable, but the chat cannot find them, and deleting an Azure document while on pgvector leaves its files and chunks in Azure.
- **Simple chunking.** Chunks are cut every 600 characters regardless of sentences or headings, so a fact near a boundary can be split from its context (one eval miss is of this kind). Lengths are counted in UTF-16 code units, not tokens, so the same 800 characters are far more tokens in Chinese than in English, and a character outside the Basic Multilingual Plane (e.g. an emoji) can be cut in half at a boundary. The 800/200 sizes were not tuned.
- **Refusing depends on the model.** The search always returns its 3 best passages, also when none is relevant, and the model decides whether they answer the question. That held for 8 of 8 questions in the eval, which is a small sample. There is no reranking.
- **Small, self-written eval.** 42 questions over 6 short English documents, written by the same person, so question wording may be closer to the documents than real users' questions.
- **No approximate vector index.** Search compares the query with every chunk of the caller, which is exact but slows down as documents grow. An approximate index (e.g. HNSW) would apply the owner filter to the candidates it returns, so `LIMIT 3` could come back with fewer results; that would need re-checking.
- **Very large documents.** In pgvector mode, the worker inserts all chunks of a document in one statement with 7 parameters each, and Prisma allows at most 32,767 parameters per statement, so a document over about 4,680 chunks (about 2.8 million characters) would fail, as would an embedding request over the provider's per-request token limit. Uploads are not size-limited.
- **File types.** The pgvector backend reads text files only: for a PDF it stores a placeholder sentence. The Azure backend reads text files and PDFs that contain text; a scanned PDF ends as `FAILED` with the reason, because there is no OCR. Word files are not supported by either.
- **The MCP server is for local use.** It has no sign-in: it trusts `COGNIFLOW_USER_ID`, and whoever starts it already holds the database password. Offering it over the network would need OAuth. The answers written by the AI app's model are not covered by the eval.
- **Azure keys, not identities.** The API and the function use connection strings and keys. Managed identities would be the better choice for production.
- **Citations are not enforced.** The system prompt asks the model to name the documents it used; nothing checks that it does.
- **Background job gaps.** The document is saved before its job is queued, so if queuing fails it stays `PENDING`. A pgvector job that stalls because the worker crashed also leaves it `PENDING`; an Azure document without a result fails after about 5 minutes. A `FAILED` document has to be deleted and uploaded again.
- **Answers are graded by hand.** The answer eval saves the answers, and a person has to read and grade them; it does not run automatically.

## Project structure

```text
apps/
  api/                 NestJS API
    prisma/            schema and migrations
    eval/              documents, labelled questions, scripts, results
    test/              integration tests against PostgreSQL
    src/auth/          Clerk token verifier, global guard
    src/documents/     upload, worker, agent, chat endpoint
      chunk-search.ts  what every search backend must do
      pgvector-chunk-search.ts  azure-chunk-search.ts  azure-documents.ts
    src/mcp/           MCP server: search and list documents from an AI app
  doc-functions/       Azure Function in Python
    function_app.py    the trigger and the result file
    doc_ingest/        extract, chunk, embed, index
    infra/             scripts that create the Azure resources
  web/                 Next.js app (app/page.tsx, proxy.ts for Clerk)
packages/              shared ESLint, TypeScript and UI config
k8s/                   Kubernetes manifests
docker-compose.yml     PostgreSQL + Redis for development
```
