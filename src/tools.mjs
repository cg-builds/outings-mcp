// The two tools: their JSON Schemas (written by hand, flat, enums where the values are known)
// and their handlers. Handlers validate arguments themselves and return errors as text the model
// can act on, so a bad call costs one retry instead of a crash.

import { readFileSync } from 'node:fs';
import { daysBetween, isDay, localMidnightUtc, nextDay, today } from './time.mjs';
import { detail, listItem } from './format.mjs';
import { dateHints } from './calendar.mjs';

const sql = (name) => readFileSync(new URL(`./sql/${name}.sql`, import.meta.url), 'utf8');
const SQL = { list: sql('list_events'), get: sql('get_event'), towns: sql('towns') };

export const MAX_RESULTS = 10;
export const MAX_RANGE_DAYS = 31;
const MAX_AGE_MONTHS = 216;

/**
 * Tool definitions. The town enum is read from the database each time tools are listed, and the
 * list description carries today's date, the common relative ranges and the named days coming
 * up, so a model copies a date instead of working it out.
 * Small models fill in every optional field they see, so each optional one says when to set it.
 */
export function toolDefinitions(db, timeZone, now = new Date()) {
  const day = today(timeZone, now);
  const towns = db.prepare(SQL.towns).pluck().all({ today: day });
  return [
    {
      name: 'outings_list_events',
      title: 'List kids events',
      description: `List up to 10 kids events between two dates. ${dateHints(day)} For one day, like tomorrow or a holiday, start and end are that day. Set a filter only if the user asks for it.`,
      inputSchema: {
        type: 'object',
        properties: {
          start: { type: 'string', description: 'First day, YYYY-MM-DD, today or later.' },
          end: { type: 'string', description: `Last day, YYYY-MM-DD, at most ${MAX_RANGE_DAYS} days after start.` },
          kid_age_months: { type: 'integer', description: "Child's age in months, only if the user gives it." },
          town: { type: 'string', ...(towns.length ? { enum: towns } : {}), description: 'Only if the user names a town.' },
          setting: { type: 'string', enum: ['indoor', 'outdoor'], description: 'Only if the user says indoor or outdoor.' },
          free_only: { type: 'boolean', description: 'Only if the user asks for free events.' },
        },
        required: ['start', 'end'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
      name: 'outings_get_event',
      title: 'Get one event',
      description: 'Full details of one event, by its id from outings_list_events.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'integer', description: 'Event id.' } },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  ];
}

class ArgError extends Error {}

function checkArgs(args, schema) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ArgError('arguments must be an object');
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) throw new ArgError(`unknown argument "${key}"`);
  }
  for (const key of schema.required) {
    if (args[key] === undefined || args[key] === null) throw new ArgError(`"${key}" is required`);
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === null) continue; // a null optional means "not given"
    const spec = schema.properties[key];
    const ok = spec.type === 'integer' ? Number.isInteger(value) : typeof value === spec.type;
    if (!ok) throw new ArgError(`"${key}" must be ${spec.type === 'integer' ? 'an integer' : `a ${spec.type}`}`);
    if (spec.enum && !spec.enum.includes(value)) {
      throw new ArgError(`"${key}" must be one of: ${spec.enum.join(', ')}`);
    }
  }
}

const text = (value, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});

/** The first YYYY-MM-DD with the same month and day as `day` that is not before `from`. */
function nextSameDay(day, from) {
  for (let year = Number(from.slice(0, 4)); ; year++) {
    const candidate = `${year}${day.slice(4)}`;
    if (isDay(candidate) && candidate >= from) return candidate;
  }
}

function listEvents(db, args, timeZone, now) {
  const { start, end } = args;
  if (!isDay(start)) throw new ArgError('"start" must be a real date written YYYY-MM-DD');
  if (!isDay(end)) throw new ArgError('"end" must be a real date written YYYY-MM-DD');
  // A start long past is almost always a missing year ("January 9" read as this January) and
  // would quietly return nothing, so it is refused with the likely fix.
  const todayDay = today(timeZone, now);
  if (start < todayDay) {
    const fix = daysBetween(start, todayDay) > MAX_RANGE_DAYS
      ? `a date with no year is the next one, ${nextSameDay(start, todayDay)}`
      : `start from ${todayDay} instead`;
    throw new ArgError(`"start" ${start} is before today, ${todayDay}; ${fix}`);
  }
  const span = daysBetween(start, end);
  if (span < 0) throw new ArgError('"end" is before "start"');
  if (span >= MAX_RANGE_DAYS) throw new ArgError(`ask for at most ${MAX_RANGE_DAYS} days at a time`);
  const age = args.kid_age_months ?? null;
  if (age !== null && (age < 0 || age > MAX_AGE_MONTHS)) throw new ArgError(`"kid_age_months" must be 0 to ${MAX_AGE_MONTHS}`);

  const rows = db.prepare(SQL.list).all({
    start_day: start,
    end_day: end,
    start_utc: localMidnightUtc(start, timeZone),
    end_utc: localMidnightUtc(nextDay(end), timeZone),
    age,
    town: args.town ?? null,
    setting: args.setting ?? null,
    free_only: args.free_only ? 1 : 0,
    limit: MAX_RESULTS,
  });
  const total = rows[0]?.total ?? 0;
  return {
    range: `${start}..${end}`,
    total,
    shown: rows.length,
    events: rows.map((r) => listItem(r, timeZone)),
    ...(total > rows.length ? { note: 'More events match; narrow the dates, town or setting to see them.' } : {}),
  };
}

function getEvent(db, args, timeZone, _now) {
  const row = db.prepare(SQL.get).get({ id: args.id });
  if (!row) throw new ArgError(`no event with id ${args.id}; use an id from outings_list_events`);
  return detail(row, timeZone);
}

const HANDLERS = { outings_list_events: listEvents, outings_get_event: getEvent };

/** Runs one tool call. Never throws: bad arguments come back as an isError result. */
export function callTool(db, name, args, timeZone, now = new Date()) {
  const handler = HANDLERS[name];
  if (!handler) return text(`unknown tool "${name}"`, true);
  try {
    const schema = toolDefinitions(db, timeZone, now).find((t) => t.name === name).inputSchema;
    checkArgs(args ?? {}, schema);
    return text(handler(db, args, timeZone, now));
  } catch (err) {
    if (err instanceof ArgError) return text(`Invalid arguments: ${err.message}.`, true);
    console.error(`[outings-mcp] ${name} failed:`, err);
    return text('The Outings database could not be read just now.', true);
  }
}
