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

Both tool definitions together cost **603 prompt tokens** (measured with qwen3:4b), so they fit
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

What the score counts: each task is one question, asked 5 times, and each time **only the
model's first tool call** is scored, so the main set is 17 questions x 5 = 85 scored calls and the
held-out set is 10 x 5 = 50. "Strictly correct" means right tool, valid arguments, right dates and
no filter the user did not ask for.

**Main set, 17 questions (85 scored first calls)**

| Schema | Strictly correct | Unasked filters | Calls executed | Tools, tokens | Median time |
|---|---|---|---|---|---|
| Original (2026-12-18) | 34/85 (40%) | 30 calls | 97.6% | 381 | 10.5 s |
| Step 1: filter rules | 62/85 (72.9%) | 0 | 89.4% | 402 | 7.0 s |
| Step 2: date hints | 79/85 (92.9%) | 0 | 98.8% | 610 | 4.5 s |
| Step 3a: short hints, year rule (not kept) | 83/85 (97.6%) | 1 call | 98.8% | 523 | 4.4 s |
| Step 3b: 3a plus the next 7 days | 82/85 (96.5%) | 0 | 100% | 568 | 12.0 s* |
| **Step 4: date fixes (deployed)** | **85/85 (100%)** | **0** | 100% | 603 | 4.4 s |

**Held-out set, 10 questions (50 scored first calls)**

| Schema | Strictly correct | After one retry |
|---|---|---|
| Step 1: filter rules | 31/50 (62%) | 41/50 (82%) |
| Step 2: date hints | 36/50 (72%) | 41/50 (82%) |
| Step 3a: short hints, year rule (not kept) | 41/50 (82%) | 41/50 (82%) |
| Step 3b: 3a plus the next 7 days | 45/50 (90%) | 45/50 (90%) |
| **Step 4: date fixes (deployed)** | **47/50 (94%)**, 1 unasked filter | 49/50 (98%) |

(381 is the original schema measured the same way on 2026-12-22; its 2026-12-18 run logged 376
because the town list was shorter then. *Step 3b's runs were slower because the desktop was
busier that night (18.9 s median on the held-out set against 6.4 s for 3a an hour earlier). Time is
not comparable across those two rows; the scores are.)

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
([`src/calendar.mjs`](src/calendar.mjs)). Named days are the US holidays families plan around
(Easter, Mother's Day, Memorial Day weekend, Halloween, Thanksgiving and others) that fall in the
next 60 days, computed from rules with no date library. "Next week", MLK weekend and Valentine's
Day went from 0/5 to 5/5. Left over: "It's supposed to rain tomorrow" read as the whole weekend
(0/5), and on the held-out set, years left off unnamed dates ("February 20" in 2026) and "Monday".

**Step 3, shorter hints, a year rule, the next seven days.** Step 3b's description read:

> Today is Friday Dec 18 2026; tomorrow Dec 19; this weekend Dec 19-20; next week Dec 21-27. Next
> days: Sat Dec 19, Sun Dec 20, Mon Dec 21, Tue Dec 22, Wed Dec 23, Thu Dec 24, Fri Dec 25. Jan to
> Nov dates are 2027. Coming up: Christmas Eve Dec 24, Christmas Dec 25, New Year's Eve Dec 31,
> New Year's Day Jan 1 2027, MLK weekend Jan 16-18, Presidents' Day weekend Feb 13-15, Valentine's
> Day Feb 14. For one day, like tomorrow or a holiday, start and end are that day.

- **Short dates.** "Dec 19" costs qwen3 4 tokens where "2026-12-19" costs 11, so the year is written
  only where it changes. That alone took the tools from 610 to 523 tokens.
- **Year rule.** "Jan to Nov dates are 2027." Years left off a date, the most common held-out
  mistake (5 calls in step 2), went to 0 in both step 3 runs.
- **One day is one day.** "For one day, like tomorrow or a holiday, start and end are that day."
  replaced "For one day, use the same start and end." "Rain tomorrow" went from 0/5 to 4/5 in 3a,
  which made all three changes at once, so the gain is not pinned on one of them.
- **The next seven days by name** (3b, +45 tokens) took "Monday" on the held-out set from 2/5 in 3a (3/5 in step 2) to 5/5.

Why 3b was deployed and not 3a: 3a scored one call higher on the main set (83 against 82), but one
of its calls invented a town (`Poughkeepsie` for "rain tomorrow"), and zero unasked filters is the
rule this server holds itself to. 3b had none on either set, I picked it on the main set before its
held-out run finished, and it still costs 42 tokens less than step 2. One caveat: the year rule and the
seven-day list were written after reading step 2's held-out failures, so step 3's held-out gain
is less independent than step 2's was.

**What step 3b still missed (first call):**

- Main set, 3 of 85: "It's supposed to rain tomorrow. Any indoor things for a 20 month old?" still
  ends on Sunday in 3 of 5 runs (2/5; it was 4/5 in 3a). Tomorrow is Saturday, and the model reads
  rain plus Saturday as the weekend.
- Held-out set, 5 of 50: "the first weekend of January" (1/5) comes back as Jan 1 to 2 or Jan 7 to 8,
  not Jan 2 to 3. "Between Christmas and New Year's" started on Christmas Eve once (4/5).
- The retry adds nothing now: the misses left are calls the server accepts, so there is no error
  to correct.

**Step 4, date fixes (deployed 2026-12-27).** Three changes aimed at the three misses above, all in [`src/calendar.mjs`](src/calendar.mjs), +35 tokens (603):

- "tomorrow Dec 19 **only**", so a Saturday tomorrow does not grow into the weekend.
- "first weekend of January Jan 2-3 2027": the first Saturday and Sunday of next month, every month.
- "between Christmas and New Year's Dec 26-31" in the named days (from today once it has started,
  since the server refuses a start before today).

Main set 85/85 with 0 unasked filters: "rain tomorrow" 5/5 (was 2/5). Held out 47/50: "first weekend
of January" 5/5 (was 1/5), "between Christmas and New Year's" 5/5 (was 4/5). But one held-out call
invented a town (`Poughkeepsie` for "the day after Christmas"), and "February 20" went to 2026 twice
(fixed by the retry). That town breaks the zero-unasked-filters rule on the held-out set; step 4
was deployed anyway, because it had 0 on the main set (where variants are picked) and a 15-call
probe of 3b the same night also invented a town once (`Sleepy Hollow`), so 3b was not immune either. Caveat: two of the three fixes target held-out
questions by name, so step 4's held-out score is not independent.

The deployed description now reads:

> Today is Friday Dec 18 2026; tomorrow Dec 19 only; this weekend Dec 19-20; next week Dec 21-27;
> first weekend of January Jan 2-3 2027. Next days: Sat Dec 19 2026, Sun Dec 20, Mon Dec 21, Tue
> Dec 22, Wed Dec 23, Thu Dec 24, Fri Dec 25. Jan to Nov dates are 2027. Coming up: Christmas Eve
> Dec 24, Christmas Dec 25, between Christmas and New Year's Dec 26-31, New Year's Eve Dec 31, New
> Year's Day Jan 1 2027, MLK weekend Jan 16-18, Presidents' Day weekend Feb 13-15, Valentine's Day
> Feb 14. For one day, like tomorrow or a holiday, start and end are that day.

**What still misses (deployed, first call):** nothing on the main set. Held out, 3 of 50: one
invented town (`Poughkeepsie`, "the day after Christmas") and "February 20" sent as 2026 twice;
the server refuses that date with the fix, and the retry gets it right both times.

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
