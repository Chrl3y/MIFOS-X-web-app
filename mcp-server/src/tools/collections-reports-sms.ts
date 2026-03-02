import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FineractClient } from '../fineract-client.js';

/**
 * Collections, Reports & SMS Tools
 * Covers: Issue 3 (unposted payments), Issue 7 (collections source of truth), Issue 8 (SMS gateway)
 */
export function registerCollectionsReportsSmsTools(server: McpServer, client: FineractClient): void {

  // ─── GENERATE COLLECTION SHEET ───────────────────────────────────────────────
  server.tool(
    'generate_collection_sheet',
    'Generate a collection sheet for a date, office, or loan officer. Shows expected repayments vs actual. Core tool for Issue 7 (single source of truth for collections).',
    {
      transactionDate: z.string().describe('Collection date: dd MMMM yyyy'),
      officeId: z.number().int().optional().describe('Filter by office'),
      staffId: z.number().int().optional().describe('Filter by loan officer / staff'),
      centerId: z.number().int().optional().describe('Filter by center (group-based collections)'),
      calendarId: z.number().int().optional().describe('Calendar ID for group meeting schedule'),
    },
    async ({ transactionDate, officeId, staffId, centerId, calendarId }) => {
      const body: Record<string, unknown> = {
        transactionDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (officeId) body['officeId'] = officeId;
      if (staffId) body['staffId'] = staffId;
      if (centerId) body['centerId'] = centerId;
      if (calendarId) body['calendarId'] = calendarId;

      const endpoint = centerId
        ? `/centers/${centerId}`
        : '/collectionsheet';

      const command = centerId ? 'generateCollectionSheet' : 'generateCollectionSheet';
      const res = await client.post(`${endpoint}?command=${command}`, body);

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error generating collection sheet: ${res.error}` }] };
      }

      const data = res.data as Record<string, unknown>;
      const groups = (data['groups'] as Array<Record<string, unknown>>) ?? [];

      const collectionSummary = groups.map((g) => {
        const clients = (g['clients'] as Array<Record<string, unknown>>) ?? [];
        return {
          groupName: g['groupName'],
          clientCount: clients.length,
          clients: clients.map((c) => ({
            clientName: c['clientName'],
            loans: (c['loans'] as Array<Record<string, unknown>> ?? []).map((l) => ({
              accountNo: l['accountNo'],
              dueAmount: l['totalDue'],
              chargesDue: l['chargesDue'],
            })),
          })),
        };
      });

      return {
        content: [{
          type: 'text',
          text: `COLLECTION SHEET — ${transactionDate}\n${'─'.repeat(40)}\nGroups: ${groups.length}\n\nSUMMARY:\n${JSON.stringify(collectionSummary, null, 2)}\n\nFULL DATA:\n${JSON.stringify(data, null, 2)}`,
        }],
      };
    }
  );

  // ─── SAVE COLLECTION SHEET ───────────────────────────────────────────────────
  server.tool(
    'save_collection_sheet',
    'Submit a completed collection sheet with actual repayments received. Posts transactions for the day. Covers Issue 7.',
    {
      transactionDate: z.string().describe('Collection date: dd MMMM yyyy'),
      officeId: z.number().int().optional().describe('Office ID'),
      staffId: z.number().int().optional().describe('Loan officer / staff ID'),
      bulkRepaymentTransactions: z.array(z.object({
        loanId: z.number().int(),
        transactionAmount: z.number().positive(),
        paymentTypeId: z.number().int().optional(),
      })).describe('Array of repayments to post'),
      bulkSavingsTransactions: z.array(z.object({
        savingsId: z.number().int(),
        dueAmount: z.number().positive(),
        paymentTypeId: z.number().int().optional(),
      })).optional().describe('Savings transactions if applicable'),
    },
    async ({ transactionDate, officeId, staffId, bulkRepaymentTransactions, bulkSavingsTransactions }) => {
      const body: Record<string, unknown> = {
        transactionDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
        bulkRepaymentTransactions,
      };
      if (officeId) body['officeId'] = officeId;
      if (staffId) body['staffId'] = staffId;
      if (bulkSavingsTransactions?.length) body['bulkSavingsTransactions'] = bulkSavingsTransactions;

      const res = await client.post('/collectionsheet?command=saveCollectionSheet', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error saving collection sheet: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Collection sheet saved for ${transactionDate}.\nRepayments posted: ${bulkRepaymentTransactions.length}\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── RUN REPORT ──────────────────────────────────────────────────────────────
  server.tool(
    'run_report',
    'Execute any Fineract report by name with parameters. Use for expected collections, disbursement summaries, PAR reports, and loan officer performance. Covers Issue 7.',
    {
      reportName: z.string()
        .describe('Report name exactly as in Fineract (e.g. "Expected Repayments For Date Range", "Loan Officer Overview", "Portfolio at Risk")'),
      parameters: z.record(z.string())
        .optional()
        .describe('Report parameters as key-value pairs. Prefix parameter names with R_ (e.g. R_startDate, R_officeId, R_loanOfficerId)'),
      outputType: z.enum(['JSON', 'CSV', 'PDF', 'XLS']).default('JSON')
        .describe('Output format'),
    },
    async ({ reportName, parameters, outputType }) => {
      const params: Record<string, unknown> = {
        'output-type': outputType,
        locale: FineractClient.locale,
        dateFormat: FineractClient.dateFormat,
        ...parameters,
      };

      const encodedName = encodeURIComponent(reportName);
      const res = await client.get(`/runreports/${encodedName}`, params);

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error running report "${reportName}": ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `REPORT: ${reportName}\n${'─'.repeat(40)}\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── LIST AVAILABLE REPORTS ──────────────────────────────────────────────────
  server.tool(
    'list_reports',
    'List all available Fineract reports with their names and categories. Use to discover what reports exist before running them.',
    {
      category: z.string().optional()
        .describe('Filter by category: "Loan", "Savings", "Client", "Fund", "Accounting"'),
    },
    async ({ category }) => {
      const res = await client.get('/reports');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching reports: ${res.error}` }] };
      }

      let reports = res.data as Array<Record<string, unknown>>;
      if (category) {
        reports = reports.filter((r) =>
          ((r['reportCategory'] as string) ?? '').toLowerCase().includes(category.toLowerCase())
        );
      }

      const summary = reports.map((r) => ({
        id: r['id'],
        name: r['reportName'],
        category: r['reportCategory'],
        type: r['reportType'],
        description: r['description'],
      }));

      return {
        content: [{
          type: 'text',
          text: `AVAILABLE REPORTS (${summary.length}${category ? ` in category: ${category}` : ''})\n${'─'.repeat(40)}\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET EXPECTED COLLECTIONS ────────────────────────────────────────────────
  server.tool(
    'get_expected_collections',
    'Get expected loan repayments for a date range, by office and/or loan officer. Foundation for the single source of truth dashboard. Covers Issue 7.',
    {
      startDate: z.string().describe('Start date: dd MMMM yyyy'),
      endDate: z.string().describe('End date: dd MMMM yyyy'),
      officeId: z.string().optional().describe('Office ID filter'),
      loanOfficerId: z.string().optional().describe('Loan officer staff ID filter'),
    },
    async ({ startDate, endDate, officeId, loanOfficerId }) => {
      const params: Record<string, unknown> = {
        'R_startDate': startDate,
        'R_endDate': endDate,
        'output-type': 'JSON',
        locale: FineractClient.locale,
        dateFormat: FineractClient.dateFormat,
      };
      if (officeId) params['R_officeId'] = officeId;
      if (loanOfficerId) params['R_loanOfficerId'] = loanOfficerId;

      const res = await client.get('/runreports/Expected%20Repayments%20For%20Date%20Range', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}\n\nTip: Run 'list_reports' with category 'Loan' to find the correct report name for your Fineract instance.` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `EXPECTED COLLECTIONS: ${startDate} to ${endDate}\n${'─'.repeat(40)}\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── LIST SMS CAMPAIGNS ──────────────────────────────────────────────────────
  server.tool(
    'list_sms_campaigns',
    'List all SMS campaigns including arrears reminders. Check active status and balance dependency. Covers Issue 8 (SMS gateway dependency risk).',
    {},
    async () => {
      const res = await client.get('/smscampaigns');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching SMS campaigns: ${res.error}\n\nNote: SMS module may not be enabled on your Fineract instance.` }] };
      }

      const campaigns = res.data as Array<Record<string, unknown>>;
      const summary = campaigns.map((c) => ({
        id: c['id'],
        name: c['campaignName'],
        status: (c['campaignStatus'] as Record<string, unknown>)?.['value'],
        type: c['campaignType'],
        nextTrigger: c['nextTriggerDate'],
        message: (c['message'] as string)?.substring(0, 80) + '...',
        isActive: (c['campaignStatus'] as Record<string, unknown>)?.['id'] === 300,
      }));

      const activeCount = summary.filter((c) => c['isActive']).length;
      return {
        content: [{
          type: 'text',
          text: `SMS CAMPAIGNS (${campaigns.length} total, ${activeCount} active)\n${'─'.repeat(40)}\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── CREATE ARREARS SMS CAMPAIGN ─────────────────────────────────────────────
  server.tool(
    'create_arrears_sms_campaign',
    'Create an arrears reminder SMS campaign. Automates overdue loan notifications to reduce manual follow-up and portfolio risk. Covers Issue 8.',
    {
      campaignName: z.string().describe('Campaign name, e.g. "Loan Arrears 7-Day Reminder"'),
      providerId: z.number().int().describe('SMS provider ID (get from your gateway config)'),
      runReportId: z.number().int().describe('Report ID that identifies arrears clients'),
      message: z.string()
        .describe('SMS message template. Use variables: {clientName}, {loanAccountNumber}, {amount}, {dueDate}'),
      recurrenceStartDate: z.string().describe('Campaign start date: dd MMMM yyyy'),
      recurrenceType: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']).default('DAILY')
        .describe('How often to run the campaign'),
      recurrenceInterval: z.number().int().default(1).describe('Interval between runs'),
      paramValue: z.string().optional()
        .describe('JSON string of report parameters, e.g. {"officeId":"1"}'),
    },
    async ({ campaignName, providerId, runReportId, message, recurrenceStartDate, recurrenceType, recurrenceInterval, paramValue }) => {
      const body: Record<string, unknown> = {
        campaignName,
        campaignType: 1,
        providerId,
        runReportId,
        message,
        recurrenceStartDate,
        recurrenceType,
        recurrenceInterval,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
        paramValue: paramValue ?? '{"officeId":"1"}',
      };

      const res = await client.post('/smscampaigns', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error creating SMS campaign: ${res.error}` }] };
      }

      const campaignId = (res.data as Record<string, unknown>)['resourceId'];
      return {
        content: [{
          type: 'text',
          text: `SMS campaign "${campaignName}" created (ID: ${campaignId}).\nNext step: Activate using 'activate_sms_campaign' with campaignId: ${campaignId}\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── ACTIVATE SMS CAMPAIGN ───────────────────────────────────────────────────
  server.tool(
    'activate_sms_campaign',
    'Activate a pending SMS campaign. Two-step process: create then activate. Covers Issue 8.',
    {
      campaignId: z.number().int().describe('Campaign ID from create_arrears_sms_campaign or list_sms_campaigns'),
      activationDate: z.string().describe('Activation date: dd MMMM yyyy'),
    },
    async ({ campaignId, activationDate }) => {
      const res = await client.post(
        `/smscampaigns/${campaignId}`,
        { activationDate, dateFormat: FineractClient.dateFormat, locale: FineractClient.locale },
        { command: 'activate' }
      );

      if (!res.success) {
        return { content: [{ type: 'text', text: `Activation failed for campaign ${campaignId}: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `SMS campaign ${campaignId} activated.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET LOAN OFFICER PERFORMANCE ───────────────────────────────────────────
  server.tool(
    'get_loan_officer_performance',
    'Get collection efficiency and disbursement stats per loan officer. Lays groundwork for commission automation and performance tracking. Covers Issue 7.',
    {
      officeId: z.string().describe('Office ID'),
      startDate: z.string().describe('Start date: dd MMMM yyyy'),
      endDate: z.string().describe('End date: dd MMMM yyyy'),
    },
    async ({ officeId, startDate, endDate }) => {
      const params = {
        'R_officeId': officeId,
        'R_startDate': startDate,
        'R_endDate': endDate,
        'output-type': 'JSON',
        locale: FineractClient.locale,
        dateFormat: FineractClient.dateFormat,
      };

      const [disbursementsRes, parRes] = await Promise.all([
        client.get('/runreports/Loan%20Officer%20Disbursement%20Summary', params),
        client.get('/runreports/Portfolio%20At%20Risk', params),
      ]);

      const results: Record<string, unknown> = {};
      if (disbursementsRes.success) results['disbursements'] = disbursementsRes.data;
      else results['disbursementsError'] = disbursementsRes.error;

      if (parRes.success) results['portfolioAtRisk'] = parRes.data;
      else results['parError'] = parRes.error;

      return {
        content: [{
          type: 'text',
          text: `LOAN OFFICER PERFORMANCE: ${startDate} to ${endDate} | Office: ${officeId}\n${'─'.repeat(40)}\n${JSON.stringify(results, null, 2)}\n\nTip: Use 'list_reports' to find exact report names available in your instance.`,
        }],
      };
    }
  );

  // ─── GET PENDING TRANSACTIONS ────────────────────────────────────────────────
  server.tool(
    'get_pending_transactions',
    'Find loan transactions in submitted/pending state that have not been fully processed. Identifies payments received but not officially posted. Covers Issue 3.',
    {
      loanId: z.number().int().optional().describe('Specific loan ID to check, or omit for broad search'),
      fromDate: z.string().optional().describe('Filter from date: dd MMMM yyyy'),
      toDate: z.string().optional().describe('Filter to date: dd MMMM yyyy'),
    },
    async ({ loanId, fromDate, toDate }) => {
      if (loanId) {
        const res = await client.get(`/loans/${loanId}`, { associations: 'transactions' });
        if (!res.success) {
          return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
        }

        const loan = res.data as Record<string, unknown>;
        const transactions = (loan['transactions'] as Array<Record<string, unknown>>) ?? [];
        const pending = transactions.filter((t) => {
          const typeId = (t['type'] as Record<string, unknown>)?.['id'];
          return typeId === 1 || typeId === 5;
        });

        return {
          content: [{
            type: 'text',
            text: `PENDING TRANSACTIONS for Loan ${loanId}\n${'─'.repeat(40)}\nTotal Transactions: ${transactions.length}\nPending/Repayment Entries: ${pending.length}\n\n${JSON.stringify(pending, null, 2)}`,
          }],
        };
      }

      const params: Record<string, unknown> = {
        manualEntriesOnly: false,
        transactionType: 1,
        limit: 100,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (fromDate) params['fromDate'] = fromDate;
      if (toDate) params['toDate'] = toDate;

      const res = await client.get('/journalentries', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `PENDING/UNPOSTED ENTRIES\n${'─'.repeat(40)}\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );
}
