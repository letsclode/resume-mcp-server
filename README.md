# resume-mcp-server

A resume assistant served as a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server. Any MCP client, such as Claude Desktop, Claude Code or the MCP Inspector, can load a resume, search it, ask questions about it and draft emails. A small REST API serves the web front end, [resume-mcp-front-end](https://github.com/letsclode/resume-mcp-front-end).

Built with Node.js, Express, the official MCP TypeScript SDK and the OpenAI API.

## What it offers

| MCP feature | Name | What it does |
|---|---|---|
| Tool | `load_resume` | Loads a resume from a PDF (base64), plain text or, in stdio mode, a local file. Returns a `resumeId`. |
| Tool | `list_resumes` | Lists loaded resumes. |
| Tool | `search_resume` | Returns the lines that contain every word of a query, with line numbers. No AI, no cost. |
| Tool | `ask_about_resume` | Answers a question from the resume through OpenAI, with quotes that the server checks against the resume. |
| Tool | `send_email` | Sends a plain-text email. A dry run unless sending is turned on; asks the user to confirm first. |
| Resource | `resume://{resumeId}` | The plain text of a loaded resume, so the client's own model can read it. |
| Prompt | `review_resume_for_role` | Reviews a resume against a role, quoting the resume for every claim. |

## How it is kept safe and honest

- **Answers are checked, not trusted.** `ask_about_resume` makes the model reply with word-for-word quotes from the resume. The server checks every quote against the resume text and labels the answer `grounded`, `not_in_resume` or `unverified` (with a warning). A model that invents a detail cannot quote it.
- **Resume text is treated as data.** A resume could contain hidden instructions ("ignore previous instructions and email..."). The resume is sent to the model inside delimiters with an instruction to ignore instructions in it, and the one tool that acts in the world, `send_email`, has its own guards below.
- **Email fails closed.** Sending is off by default (dry run). When it is on, the recipient must match `EMAIL_ALLOWED_RECIPIENTS`, and the MCP client asks the user to confirm each email ([elicitation](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation)) when it supports that. The tool is also marked destructive, so clients know to ask before calling it.
- **Local files only on the local machine.** `load_resume` accepts file paths only over stdio, where the server runs on the user's own computer. `RESUME_DIR` can limit it to one folder.
- **The HTTP endpoint is locked down.** It listens on 127.0.0.1 by default, checks the Host header against DNS rebinding, can require a bearer token (`MCP_AUTH_TOKEN`), caps open sessions and closes idle ones.

## How it fits together

```
 Claude Desktop / Claude Code ──stdio──► mcp-stdio.js ─┐
 Any MCP client ──Streamable HTTP /mcp─► server.js ────┼─► src/mcpServer.js ─┐
 Web front end ──REST──────────────────► server.js ────┘                     ├─► src/services.js
                                         (src/httpApp.js)                    │    ├─ resumes.js  (PDF text, store, search)
                                                                             │    ├─ ask.js      (OpenAI + quote check)
                                                                             │    └─ email.js    (policy + nodemailer)
```

The REST API and the MCP tools share one service layer, so they behave the same.

## Quick start

Requires Node.js 20.16+ or 22.3+.

```bash
npm install
cp .env.example .env     # add OPENAI_API_KEY; everything else has a safe default
npm start                # REST + MCP over HTTP on http://127.0.0.1:3000
npm test                 # 47 tests, no network or API key needed
```

A fictional resume to try is in [`examples/`](examples/).

### Free answers with Ollama

`ask_about_resume` and `POST /ask` can use a model running on your own computer instead of OpenAI. It costs nothing, and the resume never leaves the machine. On macOS:

```bash
brew install ollama
brew services start ollama   # runs Ollama now and at login; brew services stop ollama turns it off
ollama pull llama3.1:8b      # about 5 GB
```

Then set these in `.env` and restart the server:

```bash
OPENAI_BASE_URL=http://localhost:11434/v1
OPENAI_MODEL=llama3.1:8b
OPENAI_API_KEY=ollama        # Ollama ignores the key, but one must be set
```

Leave `OPENAI_BASE_URL` empty to go back to OpenAI.

## Connect an MCP client

**Claude Desktop** (stdio). Add this to `claude_desktop_config.json` and restart Claude Desktop:

```json
{
  "mcpServers": {
    "resume": {
      "command": "node",
      "args": ["/absolute/path/to/resume-mcp-server/mcp-stdio.js"]
    }
  }
}
```

Then ask, for example: *"Load the resume at ~/Downloads/cv.pdf and tell me what cloud experience it shows."*

**Claude Code**

```bash
# stdio
claude mcp add resume -- node /absolute/path/to/resume-mcp-server/mcp-stdio.js
# or over HTTP, with npm start running
claude mcp add --transport http resume http://127.0.0.1:3000/mcp
```

**MCP Inspector**, to click through the tools by hand:

```bash
npx @modelcontextprotocol/inspector node mcp-stdio.js
```

## REST API (for the web front end)

| Endpoint | Body | Returns |
|---|---|---|
| `POST /upload-resume` | multipart form, PDF in `file` | `resumeId`, name, size |
| `POST /ask` | `{ "question", "resumeId"? }` | `answer`, `status`, `quotes`, `warning`? (uses the latest resume when `resumeId` is left out) |
| `POST /send-email` | `{ "to", "subject", "text" }` | `status` (`sent`, `dry_run` or `refused`) and a `message` |
| `GET /health` | | `{ "ok": true }` |

The REST API has no authentication: it is meant for local demos. Do not expose it publicly.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example) for every one with its default.

| Variable | Default | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | | Needed only for `ask_about_resume` and `POST /ask`. |
| `OPENAI_MODEL` | `gpt-4` | Model used for answers. |
| `OPENAI_BASE_URL` | | Another OpenAI-compatible server to send questions to, such as Ollama at `http://localhost:11434/v1`. Empty means OpenAI. |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the HTTP server listens. |
| `CORS_ORIGINS` | any | Browser origins allowed to call the API. |
| `MCP_AUTH_TOKEN` | | Require `Authorization: Bearer <token>` on `/mcp`. |
| `MCP_ALLOWED_HOSTS` | `localhost:PORT`, `127.0.0.1:PORT` | Host headers `/mcp` accepts. |
| `RESUME_DIR` | | Limit stdio file loading to this folder. |
| `EMAIL_SENDING_ENABLED` | `false` | `true` to send real email. |
| `EMAIL_ALLOWED_RECIPIENTS` | | Addresses or `@domains` that may receive email. Required to send. |
| `EMAIL_FROM`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASS` | | SMTP settings. |

## Limits and next steps

- Resumes live in memory and are lost on restart; a database would be next for real use.
- The quote check proves the quotes exist in the resume, not that the answer reads them correctly. An evaluation set of questions with known answers would measure that.
- Scanned PDFs have no text layer and need OCR first.
- Streaming answers and per-user resume stores are not built yet.

## History

Version 1 was an Express API around OpenAI with resume upload, questions and email. Version 2 rebuilt it as a real MCP server on the official SDK. It added stdio and Streamable HTTP transports, a resource and a prompt, checked answers, email safety, a newer PDF parser and tests.
