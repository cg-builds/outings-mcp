# outings-mcp

A small, read-only [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI
assistant answer "what can we do with the kids this weekend?" from real data. It sits on top of
the SQLite database of Outings, my Hudson Valley kids events aggregator, and runs on
my home server next to it.

It exposes two tools and nothing else:

| Tool | What it does |
|---|---|
| `outings_list_events` | Up to 10 events between two dates, best age fit first. Optional filters: child's age in months, town, indoor or outdoor, free only. |
| `outings_get_event` | Full details of one event (address, cost, ages, registration link, source) by the id the list returned. |

Both tool definitions together cost **610 prompt tokens** (measured with qwen3:4b), so they fit
comfortably in a small local model's context next to a real conversation. Most of that is a
short calendar in the list tool's description (see the eval below for why it is there).

## Design choices

### Hand-written SQL, no generated queries

The model never writes SQL. It fills in a few typed arguments and the server runs one of three
queries I wrote by hand, kept as plain files in [`src/sql/`](src/sql):

- [`list_events.sql`](src/sql/list_events.sql) handles the awkward parts once, in one place: timed
  events are stored as UTC instants and all-day events as local dates, so each kind is compared
  against its own bounds; duplicate listings from different sources collapse to one row; and the
  age fit ("match", "almost", "unknown", "too young", "too old") is computed in SQL with the same
  rule the Outings app uses, so wrong-age events are dropped, not just ranked lower.
- Every value is a named parameter bound by better-sqlite3. Nothing from the model is ever pasted
  into query text.
- The `town` argument is an enum read from the database each time tools are listed, so the model
  can only name a town that actually has upcoming events.

Arguments are validated in the server too (real dates, start not before today, end after start,
at most 31 days, age 0 to 216 months, known keys only). A bad call comes back as a plain-language error the model can act
on, not a crash.

### Read-only, four layers deep

1. The database directory is mounted into the container read-only.
2. SQLite is opened with `readonly: true` and `PRAGMA query_only = ON`.
3. The container has a read-only root filesystem, drops all Linux capabilities, sets
   `no-new-privileges` and has a 128 MB memory cap.
4. Only the events and sources tables are queried. The family data Outings also stores (plans, journal) is never
   read.

Every request gets a fresh server instance and database handle, so there is no session state to
leak between clients and every call sees the latest sync.

### LAN only

- Published on the server's LAN address only, and not routed through the Cloudflare tunnel that
  serves my public demos.
- The server itself refuses any client outside an allow-list of networks (the home LAN, plus a
  small fixed range on its own Docker network for the eval runner), before the MCP layer runs.
- Every request needs a bearer token of 32+ characters. The server refuses to start without one,
  and compares it in constant time.
- Each tool call is logged on one line with the client address, arguments, outcome and time.

## Can a small local model use it? (eval)

The point of a tool server like this is that a cheap local model can drive it. I measured that
with a tool-call eval in [`eval/`](eval):

- **17 tasks** in [`eval/tasks.json`](eval/tasks.json), phrased the way a parent would ask: relative
  dates ("tomorrow", "this weekend", "next week"), ages in years or months, holidays (Christmas
  Eve, New Year's Eve, MLK weekend, Valentine's Day), dates that roll into next year, and
  follow-ups that need the right event id from earlier in the conversation.
- The runner reads the **live** tool list from the server, sends each task to the model through
  Ollama's OpenAI-compatible streaming endpoint (the way OpenCode calls a model), and scores the
  first tool call. A call passes only if it uses the right tool, the arguments match the schema,
  the dates are right, and it adds **no filter the user did not ask for** (an invented town
  silently hides most of the results).
- Every call is then replayed against the server to see whether it executes. When the server
  refuses it, the error goes back to the model once, the way a real client would send it, and
  the second call is scored the same way: the **after one retry** score. The headline is always
  the first call.
- **10 held-out tasks** in [`eval/holdout.json`](eval/holdout.json), written after the first
  round of schema changes, with new phrasings ("Sunday", "the day after Christmas", "first
  weekend of January", "February 20"). They check that a schema change helps questions it was
  not tuned on.
- Scoring code is shared with my toolcall-bench project.

### Results: qwen3:4b

5 runs of each task, temperature 0.6, thinking at the model's default, on my desktop's GPU
(Ollama 0.40). The system prompt fixes "today" at Friday 2026-12-18, and the server the eval talks
to is pinned to the same day with `OUTINGS_TODAY`, so the dates in the tool description and the
past-date check agree with the prompt. Tasks and scorer are the same in every run.

**Main set, 17 tasks (85 calls)**

| Schema | Strictly correct | Unasked filters | Calls executed | Tools, tokens | Median time |
|---|---|---|---|---|---|
| Original (2026-12-18) | 34/85 (40%) | 30 calls | 97.6% | 381 | 10.5 s |
| Step 1: filter rules | 62/85 (72.9%) | 0 | 89.4% | 402 | 7.0 s |
| **Step 2: date hints (deployed)** | **79/85 (92.9%)** | 0 | 98.8% | 610 | 4.5 s |

**Held-out set, 10 tasks (50 calls)**

| Schema | Strictly correct | After one retry |
|---|---|---|
| Step 1: filter rules | 31/50 (62%) | 41/50 (82%) |
| **Step 2: date hints (deployed)** | **36/50 (72%)** | 41/50 (82%) |

(381 is the original schema measured the same way on 2026-12-22; its 2026-12-18 run logged 376
because the town list was shorter then.)

**Step 1, filter rules.** Small models fill in every optional field they see. Each optional
parameter now says when to set it ("Only if the user names a town.", "Child's age in months,
only if the user gives it."), the tool description adds "Set a filter only if the user asks for
it.", `start` reads "today or later", and the server refuses a start before today with the
likely fix ("a date with no year is the next one, 2027-01-09"). Invented filters went from 30
calls to 0. No parameter was dropped: each is the only way to answer at least one task, and none
was a problem once it said when to use it. A variant that described `start` as "First day the
user asked about" scored 60/85 and put January dates back in 2026, so "today or later" stayed.

**Step 2, date hints.** What was left was date arithmetic: "next week", MLK weekend, a day stretched
into a range. A 4B model is bad at working out dates and good at copying them, so the server now
works them out and lists them in the description every time tools are listed
([`src/calendar.mjs`](src/calendar.mjs)):

> Today is Friday 2026-12-18; tomorrow 2026-12-19; this weekend 2026-12-19 to 2026-12-20; next
> week 2026-12-21 to 2026-12-27. Coming up: Christmas Eve 2026-12-24, Christmas 2026-12-25, New
> Year's Eve 2026-12-31, New Year's Day 2027-01-01, MLK weekend 2027-01-16 to 2027-01-18,
> Presidents' Day weekend 2027-02-13 to 2027-02-15, Valentine's Day 2027-02-14. For one day, use
> the same start and end.

Named days are the US holidays families plan around (Easter, Mother's Day, Memorial Day weekend,
Halloween, Thanksgiving and others) that fall in the next 60 days, computed from rules with no
date library.

What the numbers say:

- **On the main set, 15 of 17 tasks are now 5/5.** "Next week", MLK weekend and Valentine's Day
  went from 0/5 to 5/5. The misses left are "It's supposed to rain tomorrow. Any indoor things?"
  read as the whole weekend (0/5; tomorrow is Saturday) and one answer with no tool call.
- **The held-out gain is real but smaller**, 62% to 72%, because the hints name exactly the phrases
  the main set uses. Unnamed dates still slip: "February 20" and "January 2nd" put in 2026 (5
  calls), "first weekend of January" read as Jan 1 to 2 (4), "Monday" read as Sunday (2), and
  "between Christmas and New Year's" started on Christmas Eve (3).
- **The retry closes most of the year mistakes.** The server refuses a past date with the right
  year, and the model takes it on the second try, which is why both held-out rows reach 82%.
- **The cost is tokens.** A full YYYY-MM-DD costs qwen3 11 tokens, so the calendar is about 210 of
  the 610. A shorter form is measured below.

**Next, not deployed yet:** writing the hint dates as "Dec 19", with the year only where it changes,
brings the tools to 523 tokens, and adds "Jan to Nov dates are 2027." for the held-out year
mistakes. It passed 66 of 68 calls in the four runs that finished before the eval machine went
offline (step 2 passed 63 of the same 68), so it is not counted here until a full run. Its year rule
was written after reading the held-out failures, so its held-out score will be less independent.

`npm run report` prints these tables, per task and per failure pattern, from the summaries in
[`eval/results/`](eval/results); the full per-run logs stay local.

## Run it

```sh
npm ci
OUTINGS_MCP_TOKEN=$(openssl rand -hex 32) OUTINGS_DB=/path/to/outings.db npm start
npm test             # 18 tests against a fixture database
npm run eval         # needs OUTINGS_MCP_TOKEN, MCP_URL and OLLAMA_URL; see eval/run.mjs
                     # (point it at a copy of the server with OUTINGS_TODAY=2026-12-18)
npm run report       # prints the result tables above
```

In my stack it runs from `docker-compose.yml` as the `outings-mcp` service and deploys on
`git push` to a bare repo on the server.

Connect a client, for example Claude Code:

```sh
claude mcp add --transport http outings http://<server-lan-ip>:4520/mcp \
  --header "Authorization: Bearer $OUTINGS_MCP_TOKEN"
```

## Layout

```
src/server.mjs     HTTP, network allow-list, bearer token, MCP wiring
src/tools.mjs      the two tool schemas and handlers, argument checks
src/sql/           the three hand-written queries
src/time.mjs       local-day and UTC conversions (America/New_York)
src/calendar.mjs   date hints for the tool description: relative ranges, named days
src/format.mjs     compact rows for the model
test/              node:test suites with a fixture database
eval/              tool-call eval: tasks, runner, report, results
```

Built with Node 24, the official MCP TypeScript SDK and better-sqlite3.
