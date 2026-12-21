import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { restRequest } from '../client/rest-client.js';

// Whether a day is a working day for the fork's "only on working days" switch. The plugin bridge has no such
// call, so it goes to the app's own local REST API (GET /working-day). Nothing is written.

interface WorkingDay {
  date: string;
  isWorkingDay: boolean;
  reason: 'weekend' | 'holiday' | 'bridge' | null;
  holidaysKnownUntil: string;
  holidaysCheckedOn: string;
}

export function setupWorkingDayTools(server: McpServer) {
  server.registerTool(
    'get_working_day',
    {
      description:
        'Fork: whether a day is a working day for the "only on working days" switch (Argentina: Saturday, Sunday, ' +
        'national holidays and bridge days). Returns date, isWorkingDay, reason (weekend, holiday, bridge or null), ' +
        'holidaysKnownUntil (the last day the bundled holiday table covers; later days count only weekends) and ' +
        'holidaysCheckedOn. With no date it answers for today, the day the app shows. A date that is not a real ' +
        "YYYY-MM-DD is refused. Reads nothing of the user's data and writes nothing. Goes through the app's local " +
        'REST API, so the app must be running.',
      inputSchema: {
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
          .optional()
          .describe('The day, YYYY-MM-DD. Omit for today'),
      },
    },
    async ({ date }) => {
      try {
        const day = await restRequest<WorkingDay>(
          'GET',
          date === undefined ? '/working-day' : `/working-day?date=${encodeURIComponent(date)}`,
          undefined,
          { unknownRoute: 'get_working_day needs a Super Productivity Fork build with the working-days-only feature' },
        );
        return { content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...day }, null, 2) }] };
      } catch (error: unknown) {
        return {
          content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }
    },
  );
}
