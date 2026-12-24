import { calendar as calendarApi } from '@googleapis/calendar';
import { z } from 'zod';
import { apiOptions, emailAddress, json, text } from './shared.js';

const api = (auth) => calendarApi({ version: 'v3', ...apiOptions(auth) });

/**
 * Who Google emails about a change. The API's own default is to email no one,
 * which turns "invite alice@example.com" into an event Alice never hears about
 * unless she happens to use Google Calendar. The tools therefore default to
 * "all", and say so, rather than inheriting a default that contradicts what
 * the model was told the tool does.
 */
const DEFAULT_SEND_UPDATES = 'all';

export async function listEvents(auth, { calendarId = 'primary', timeMin, timeMax, maxResults = 20 } = {}) {
  const calendar = api(auth);
  const res = await calendar.events.list({
    calendarId,
    timeMin: timeMin ?? new Date().toISOString(),
    timeMax,
    maxResults,
    singleEvents: true,
    orderBy: 'startTime',
  });
  return res.data.items ?? [];
}

export async function createEvent(
  auth,
  { calendarId = 'primary', summary, description, location, start, end, attendees, recurrence, sendUpdates = DEFAULT_SEND_UPDATES }
) {
  const calendar = api(auth);
  const res = await calendar.events.insert({
    calendarId,
    sendUpdates,
    requestBody: {
      summary,
      description,
      location,
      start,
      end,
      attendees: attendees?.map((email) => ({ email })),
      recurrence,
    },
  });
  return res.data;
}

export async function updateEvent(auth, { calendarId = 'primary', eventId, updates, sendUpdates = DEFAULT_SEND_UPDATES }) {
  const res = await api(auth).events.patch({ calendarId, eventId, sendUpdates, requestBody: updates });
  return res.data;
}

export async function deleteEvent(auth, { calendarId = 'primary', eventId, sendUpdates = DEFAULT_SEND_UPDATES }) {
  await api(auth).events.delete({ calendarId, eventId, sendUpdates });
}

export const MAX_ATTENDEES = 100;
export const MAX_RECURRENCE_LINES = 10;
// Google's documented extended property limits. Past the first two it drops or
// truncates the property without an error, so the tool refuses instead.
// https://developers.google.com/workspace/calendar/api/guides/extended-properties
export const MAX_PROPERTY_KEY = 44;
export const MAX_PROPERTY_VALUE = 1024;
export const MAX_PROPERTIES = 300;
export const MAX_PROPERTIES_BYTES = 32 * 1024;

export function registerCalendarTools(server, getClient) {
  const CALENDAR_ID = z
    .string()
    .optional()
    .describe('Defaults to "primary".');

  const EVENT_ID = z.string().describe('ID from calendar_list_events, not the title.');

  const SEND_UPDATES = z
    .enum(['all', 'externalOnly', 'none'])
    .optional()
    .describe('Who Google emails. Default: "all".');

  const recurrence = z.array(z.string()).max(MAX_RECURRENCE_LINES, `recurrence accepts at most ${MAX_RECURRENCE_LINES} lines.`);
  const timeZone = z.string().refine((zone) => {
    try {
      new Intl.DateTimeFormat(undefined, { timeZone: zone });
      return !/^[+-]/.test(zone);
    } catch {
      return false;
    }
  }, 'Expected an IANA timeZone.');
  // Keep runtime ISO validation while omitting the generated regexes from tools/list.
  const isoDate = z.iso.date().meta({ pattern: undefined });
  // Zod lets a local time omit its seconds; RFC 3339, which Google expects, does not.
  const isoDateTime = z.iso
    .datetime({ offset: true, local: true, error: 'Expected an RFC 3339 dateTime such as 2026-01-31T09:00:00-05:00.' })
    .refine((value) => /T\d{2}:\d{2}:\d{2}/.test(value), 'dateTime must include seconds, e.g. 2026-01-31T09:00:00.')
    .meta({ pattern: undefined, format: undefined });
  const hasZone = ({ dateTime, timeZone }) => timeZone !== undefined || /(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime);
  const DATE_RULE = 'Use date or dateTime, never both, and supply a timeZone for local times.';

  // Google's event API distinguishes timed events from all-day ones by which
  // field is set, and supplying both is the usual cause of a confusing 400.
  const createDateTime = z
    .strictObject({
      dateTime: isoDateTime.optional().describe('RFC 3339 with seconds.'),
      // The classic off-by-one: a one-day event on the 1st ends on the 2nd.
      date: isoDate.optional().describe('YYYY-MM-DD. All-day end date is exclusive.'),
      timeZone: timeZone.optional().describe('IANA zone if no timestamp offset.'),
    })
    .refine((value) => (value.date === undefined ? value.dateTime !== undefined && hasZone(value) : value.dateTime === undefined), DATE_RULE)
    .describe('Use dateTime or date, never both.');
  // A patch may also change the time zone alone.
  const patchDateTime = z
    .strictObject({ date: isoDate.optional(), dateTime: isoDateTime.optional(), timeZone: timeZone.optional() })
    .refine((value) => {
      if (value.date !== undefined) return value.dateTime === undefined;
      return value.dateTime === undefined ? value.timeZone !== undefined : hasZone(value);
    }, DATE_RULE)
    .describe('date or RFC 3339 dateTime with seconds, never both. Local time needs a zone.');

  const attendee = z.strictObject({
    email: emailAddress(),
    additionalGuests: z.number().int().nonnegative().optional(),
    comment: z.string().optional(),
    displayName: z.string().optional(),
    optional: z.boolean().optional(),
    resource: z.boolean().optional(),
    responseStatus: z.enum(['needsAction', 'declined', 'tentative', 'accepted']).optional(),
  });
  // Refinements rather than schema keywords: these limits stay out of tools/list.
  const properties = z
    .record(z.string(), z.string().nullable())
    .refine((map) => Object.keys(map).every((key) => key.length <= MAX_PROPERTY_KEY), `Property names accept at most ${MAX_PROPERTY_KEY} characters.`)
    .refine(
      (map) => Object.values(map).every((value) => value === null || value.length <= MAX_PROPERTY_VALUE),
      `Property values accept at most ${MAX_PROPERTY_VALUE} characters.`
    )
    .optional();
  // These limits apply to one request, not to what the event already holds: a
  // patch merges into the event's existing properties, so the event can end up
  // with more than the limits allow across several requests.
  const extendedProperties = z.strictObject({ private: properties, shared: properties }).superRefine((groups, ctx) => {
    const entries = Object.values(groups).flatMap((group) => Object.entries(group ?? {}));
    if (entries.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'extendedProperties must set or clear at least one property.' });
    }
    const bytes = entries.reduce((sum, [key, value]) => sum + Buffer.byteLength(key) + Buffer.byteLength(value ?? ''), 0);
    if (entries.length > MAX_PROPERTIES) {
      ctx.addIssue({ code: 'custom', message: `extendedProperties accepts at most ${MAX_PROPERTIES} properties in total.` });
    }
    if (bytes > MAX_PROPERTIES_BYTES) {
      ctx.addIssue({ code: 'custom', message: `extendedProperties accepts at most ${MAX_PROPERTIES_BYTES} bytes in total.` });
    }
  });
  // A nested object with no field set changes nothing. Not for workingLocationProperties.homeOffice,
  // where an empty object is the value, so this is applied only to the objects below.
  const changesSomething = (name) => [
    (value) => Object.values(value).some((field) => field !== undefined),
    `${name} must change at least one field.`,
  ];
  const autoDecline = {
    autoDeclineMode: z.enum(['declineNone', 'declineAllConflictingInvitations', 'declineOnlyNewConflictingInvitations']).optional(),
    declineMessage: z.string().optional(),
  };
  // Writable event body fields supported by this PATCH request. Attachments
  // and conference changes require separate API request parameters.
  const eventPatch = z.strictObject({
    summary: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    start: patchDateTime.optional(),
    end: patchDateTime.optional(),
    attendees: z
      .array(attendee)
      .max(MAX_ATTENDEES, `attendees accepts at most ${MAX_ATTENDEES} addresses.`)
      .optional()
      .describe('Replaces the full guest list.'),
    recurrence: recurrence.optional(),
    visibility: z.enum(['default', 'public', 'private', 'confidential']).optional(),
    // Cancelling is a deletion, so it belongs to the tool marked destructive.
    status: z
      .enum(['confirmed', 'tentative'], 'status accepts confirmed or tentative. To cancel an event, use calendar_delete_event.')
      .optional(),
    transparency: z.enum(['opaque', 'transparent']).optional(),
    colorId: z.string().nullable().optional(),
    endTimeUnspecified: z.boolean().optional(),
    attendeesOmitted: z.boolean().optional(),
    anyoneCanAddSelf: z.boolean().optional(),
    guestsCanInviteOthers: z.boolean().optional(),
    guestsCanModify: z.boolean().optional(),
    guestsCanSeeOtherGuests: z.boolean().optional(),
    sequence: z.number().int().optional(),
    extendedProperties: extendedProperties.optional(),
    reminders: z.strictObject({
      useDefault: z.boolean().optional(),
      overrides: z.array(z.strictObject({
        method: z.enum(['email', 'popup']),
        minutes: z.number().int().min(0).max(40_320),
      })).max(5).optional(),
    }).refine(...changesSomething('reminders')).optional(),
    source: z.strictObject({ title: z.string().optional(), url: z.url({ protocol: /^https?$/, error: 'source.url must be an http or https URL.' }).optional() }).refine(...changesSomething('source')).optional(),
    focusTimeProperties: z.strictObject({
      ...autoDecline,
      chatStatus: z.enum(['available', 'doNotDisturb']).optional(),
    }).refine(...changesSomething('focusTimeProperties')).optional(),
    outOfOfficeProperties: z.strictObject(autoDecline).refine(...changesSomething('outOfOfficeProperties')).optional(),
    workingLocationProperties: z.strictObject({
      type: z.enum(['homeOffice', 'officeLocation', 'customLocation']),
      homeOffice: z.strictObject({}).optional(),
      customLocation: z.strictObject({ label: z.string().optional() }).optional(),
      officeLocation: z.strictObject({
        buildingId: z.string().optional(),
        deskId: z.string().optional(),
        floorId: z.string().optional(),
        floorSectionId: z.string().optional(),
        label: z.string().optional(),
      }).optional(),
    }).optional(),
  })
    .refine((updates) => Object.keys(updates).length > 0, 'updates must change at least one field.')
    .describe('Only fields to change, at least one. Set sendUpdates separately.');

  server.registerTool(
    'calendar_list_events',
    {
      title: 'List calendar events',
      annotations: { readOnlyHint: true, openWorldHint: true },
      description: 'Lists upcoming Calendar events.',
      inputSchema: {
        calendarId: CALENDAR_ID,
        timeMin: z.string().optional().describe('Event end after RFC 3339 time. Default: now.'),
        timeMax: z.string().optional().describe('Event start before RFC 3339 time.'),
        maxResults: z.number().int().min(1).max(100).optional().describe('Default: 20.'),
      },
    },
    async (args) => json(await listEvents(await getClient(), args))
  );

  server.registerTool(
    'calendar_create_event',
    {
      title: 'Create calendar event',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        'Creates an event immediately and emails an invitation to each attendee by default. No confirmation step.',
      inputSchema: z.strictObject({
        calendarId: CALENDAR_ID,
        summary: z.string().describe('Event title.'),
        description: z.string().optional().describe('Event notes.'),
        location: z.string().optional().describe('Free-text location.'),
        start: createDateTime,
        end: createDateTime,
        // Capped like every array input: GHSA-mrhx-c7xc-m3w5 (see gmail.js).
        attendees: z
          .array(emailAddress())
          .max(MAX_ATTENDEES, `attendees accepts at most ${MAX_ATTENDEES} addresses.`)
          .optional()
          .describe('Attendee email addresses. Invitations follow sendUpdates.'),
        recurrence: recurrence
          .optional()
          .describe('RFC 5545 recurrence lines.'),
        sendUpdates: SEND_UPDATES,
      }),
    },
    async (args) => {
      const event = await createEvent(await getClient(), args);
      return text(`Created: ${event.summary} (${event.id})\n${event.htmlLink ?? ''}`);
    }
  );

  server.registerTool(
    'calendar_update_event',
    {
      title: 'Update calendar event',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      description: 'Updates an event immediately and emails attendees by default. attendees replaces the full guest list.',
      inputSchema: z.strictObject({
        calendarId: CALENDAR_ID,
        eventId: EVENT_ID,
        updates: eventPatch,
        sendUpdates: SEND_UPDATES,
      }),
    },
    async (args) => {
      const event = await updateEvent(await getClient(), args);
      return text(`Updated: ${event.summary} (${event.id})`);
    }
  );

  server.registerTool(
    'calendar_delete_event',
    {
      title: 'Delete calendar event',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      description:
        'Permanently deletes an event without confirmation. Emails attendees by default.',
      inputSchema: z.strictObject({ calendarId: CALENDAR_ID, eventId: EVENT_ID, sendUpdates: SEND_UPDATES }),
    },
    async (args) => {
      await deleteEvent(await getClient(), args);
      return text(`Deleted event ${args.eventId}`);
    }
  );
}
