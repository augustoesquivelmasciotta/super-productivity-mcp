import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SpCalendarInfo, SpCalendarSettingResult, SuperProductivityClient } from '../client/sp-client.js';
import { assertPluginHasSections } from './sections.js';

// Calendars (calendar-autoimport): the setting "Auto import upcoming one-off events, with get-ready and
// leave reminders" of a calendar. The SP fork's plugin API (listCalendars / setCalendarAutoImportUpcoming)
// does the work in the desktop app; these tools pass the arguments through and answer with what SP holds.
// The iCal URL never comes back: a private feed carries a secret token in it, so only its host does. The
// plugin handlers arrived in MCP Bridge 1.0.13, so an older plugin is named in the error instead of letting
// the call wait out the socket timeout.

const MIN_PLUGIN_VERSION = '1.0.13';
const WHAT = 'calendar settings';

const ok = (payload: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: `Error: ${error instanceof Error ? error.message : String(error)}`,
    },
  ],
  isError: true,
});

export function setupCalendarTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    'list_calendars',
    {
      description:
        "Lists every calendar (iCal) provider in SP with the switches of its auto imports: id (the full provider id, what set_calendar_auto_import_upcoming takes), host (the iCal URL's host or file name; the URL itself is never returned), isEnabled, defaultProjectId (where imported tasks go, null for the Inbox), isReferenceCalendar, isAutoImportForCurrentDay and isAutoImportUpcoming. Changes nothing. Needs the desktop SP fork app.",
      inputSchema: {},
    },
    async () => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const calendars = (await client.listCalendars()) as SpCalendarInfo[];
        return ok({ count: calendars.length, calendars });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'set_calendar_auto_import_upcoming',
    {
      description:
        "Turns \"Auto import upcoming one-off events, with get-ready and leave reminders\" on or off for one calendar, the same change its settings form makes. With it on, every one-off event of that calendar with a time becomes a task as soon as SP sees it, with Prepararte and Salir subtasks (and reminders) from the description's lines. Recurring and all-day events are never imported by it. Returns the calendar as list_calendars shows it after the change, and changed: false when it already had that value. An id that is not a calendar provider is refused. Needs the desktop SP fork app.",
      inputSchema: {
        calendarId: z.string().describe('The full calendar provider id, from list_calendars'),
        enabled: z.boolean().describe('true to import upcoming one-off events of this calendar, false to stop'),
      },
    },
    async ({ calendarId, enabled }) => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = (await client.setCalendarAutoImportUpcoming(calendarId, enabled)) as SpCalendarSettingResult;
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
