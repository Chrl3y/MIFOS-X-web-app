import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FineractClient } from '../fineract-client.js';

/**
 * Accounting & GL Tools
 * Covers: Issue 1 (Wallet GL structure), Issue 2 (GL mapping audit)
 */
export function registerAccountingTools(server: McpServer, client: FineractClient): void {

  // ─── LIST CHART OF ACCOUNTS ─────────────────────────────────────────────────
  server.tool(
    'list_gl_accounts',
    'List all GL accounts in the Chart of Accounts. Filter by type: ASSET(1), LIABILITY(2), EQUITY(3), INCOME(4), EXPENSE(5). Use to audit wallet structure and identify missing accounts.',
    {
      type: z.number().int().min(1).max(5).optional()
        .describe('GL account type: 1=ASSET, 2=LIABILITY, 3=EQUITY, 4=INCOME, 5=EXPENSE'),
      usage: z.enum(['DETAIL', 'HEADER']).optional()
        .describe('Account usage filter'),
      disabled: z.boolean().optional()
        .describe('Include disabled accounts'),
      manualEntriesAllowed: z.boolean().optional()
        .describe('Filter by manual entry permission'),
    },
    async ({ type, usage, disabled, manualEntriesAllowed }) => {
      const params: Record<string, unknown> = {};
      if (type !== undefined) params['type'] = type;
      if (usage) params['usage'] = usage;
      if (disabled !== undefined) params['disabled'] = disabled;
      if (manualEntriesAllowed !== undefined) params['manualEntriesAllowed'] = manualEntriesAllowed;

      const res = await client.get('/glaccounts', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching GL accounts: ${res.error}` }] };
      }

      const accounts = res.data as Array<Record<string, unknown>>;
      const summary = accounts.map((a) => ({
        id: a['id'],
        glCode: a['glCode'],
        name: a['name'],
        type: (a['type'] as Record<string, unknown>)?.['value'],
        usage: (a['usage'] as Record<string, unknown>)?.['value'],
        disabled: a['disabled'],
        manualEntriesAllowed: a['manualEntriesAllowed'],
      }));

      return {
        content: [{
          type: 'text',
          text: `Found ${summary.length} GL accounts:\n\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── CREATE GL ACCOUNT ───────────────────────────────────────────────────────
  server.tool(
    'create_gl_account',
    'Create a new GL account. Use to build wallet GL structure: Client Wallet Liability, Uncleared Deposit Suspense, Cash-in-Transit, etc.',
    {
      name: z.string().describe('GL account name, e.g. "Client Wallet Liability"'),
      glCode: z.string().describe('GL code, e.g. "2100-WALLET"'),
      type: z.number().int().min(1).max(5)
        .describe('Account type: 1=ASSET, 2=LIABILITY, 3=EQUITY, 4=INCOME, 5=EXPENSE'),
      usage: z.number().int().min(1).max(2)
        .describe('Usage: 1=DETAIL (transactional), 2=HEADER (grouping)'),
      manualEntriesAllowed: z.boolean()
        .describe('Whether manual journal entries are allowed'),
      description: z.string().optional().describe('Account description / purpose'),
      parentId: z.number().int().optional().describe('Parent GL account ID for hierarchy'),
      tagId: z.number().int().optional().describe('Tag ID for grouping'),
    },
    async ({ name, glCode, type, usage, manualEntriesAllowed, description, parentId, tagId }) => {
      const body: Record<string, unknown> = { name, glCode, type, usage, manualEntriesAllowed };
      if (description) body['description'] = description;
      if (parentId) body['parentId'] = parentId;
      if (tagId) body['tagId'] = tagId;

      const res = await client.post('/glaccounts', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error creating GL account: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `GL account created successfully!\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── AUDIT GL MAPPINGS (Financial Activity Accounts) ────────────────────────
  server.tool(
    'audit_gl_mappings',
    'Audit all financial activity to GL account mappings. Identifies unmapped activities that cause incorrect revenue recognition. Covers Issue 2: GL Misalignment Risk.',
    {},
    async () => {
      const [mappingsRes, templateRes] = await Promise.all([
        client.get('/financialactivityaccounts'),
        client.get('/financialactivityaccounts/template'),
      ]);

      if (!mappingsRes.success) {
        return { content: [{ type: 'text', text: `Error: ${mappingsRes.error}` }] };
      }

      const existing = mappingsRes.data as Array<Record<string, unknown>>;
      const template = templateRes.data as Record<string, unknown>;
      const allActivities = (template['financialActivities'] as Array<Record<string, unknown>>) ?? [];

      const mappedIds = new Set(existing.map((m) => {
        const fa = m['financialActivityData'] as Record<string, unknown>;
        return fa?.['id'];
      }));

      const unmapped = allActivities.filter((a) => !mappedIds.has(a['id']));

      const report = {
        totalActivities: allActivities.length,
        mappedCount: existing.length,
        unmappedCount: unmapped.length,
        unmappedActivities: unmapped.map((a) => ({ id: a['id'], name: a['name'] })),
        existingMappings: existing.map((m) => ({
          id: m['id'],
          activity: (m['financialActivityData'] as Record<string, unknown>)?.['name'],
          glAccount: (m['glAccountData'] as Record<string, unknown>)?.['name'],
          glCode: (m['glAccountData'] as Record<string, unknown>)?.['glCode'],
        })),
      };

      const status = unmapped.length === 0
        ? 'ALL ACTIVITIES MAPPED — GL mapping is complete.'
        : `WARNING: ${unmapped.length} financial activities have NO GL mapping — revenue/expense postings will fail for these.`;

      return {
        content: [{
          type: 'text',
          text: `GL MAPPING AUDIT REPORT\n${'─'.repeat(40)}\nStatus: ${status}\n\n${JSON.stringify(report, null, 2)}`,
        }],
      };
    }
  );

  // ─── CREATE FINANCIAL ACTIVITY MAPPING ───────────────────────────────────────
  server.tool(
    'create_financial_activity_mapping',
    'Map a financial activity to a GL account. Use after audit_gl_mappings identifies gaps. E.g. map ASSET_TRANSFER to your Cash account.',
    {
      financialActivityId: z.number().int()
        .describe('Financial activity ID from audit_gl_mappings unmapped list'),
      glAccountId: z.number().int()
        .describe('Target GL account ID from list_gl_accounts'),
    },
    async ({ financialActivityId, glAccountId }) => {
      const res = await client.post('/financialactivityaccounts', {
        financialActivityId,
        glAccountId,
      });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error creating mapping: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Financial activity mapping created!\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── AUDIT LOAN PRODUCT ACCOUNTING ──────────────────────────────────────────
  server.tool(
    'audit_loan_product_accounting',
    'Audit GL account mappings for all loan products. Checks that every required accounting entry (fund source, portfolio, interest income, write-off, etc.) is mapped. Critical for Issue 2.',
    {
      productId: z.number().int().optional()
        .describe('Specific product ID to audit, or omit to audit all products'),
    },
    async ({ productId }) => {
      let products: Array<Record<string, unknown>>;

      if (productId) {
        const res = await client.get(`/loanproducts/${productId}`);
        if (!res.success) {
          return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
        }
        products = [res.data as Record<string, unknown>];
      } else {
        const res = await client.get('/loanproducts');
        if (!res.success) {
          return { content: [{ type: 'text', text: `Error fetching products: ${res.error}` }] };
        }
        products = res.data as Array<Record<string, unknown>>;
      }

      const requiredMappings = [
        'fundSourceAccountId',
        'loanPortfolioAccountId',
        'transfersInSuspenseAccountId',
        'interestOnLoanAccountId',
        'incomeFromFeeAccountId',
        'incomeFromPenaltyAccountId',
        'writeOffAccountId',
        'overpaymentLiabilityAccountId',
      ];

      const auditResults = products.map((p) => {
        const mappings = p['accountingMappings'] as Record<string, unknown> ?? {};
        const missing = requiredMappings.filter((key) => !mappings[key]);
        return {
          productId: p['id'],
          productName: p['name'],
          accountingType: p['accountingRule'],
          missingMappings: missing,
          status: missing.length === 0 ? 'OK' : `INCOMPLETE — ${missing.length} mappings missing`,
        };
      });

      const failingProducts = auditResults.filter((r) => r.missingMappings.length > 0);

      return {
        content: [{
          type: 'text',
          text: `LOAN PRODUCT ACCOUNTING AUDIT\n${'─'.repeat(40)}\nProducts Audited: ${auditResults.length}\nProblematic Products: ${failingProducts.length}\n\n${JSON.stringify(auditResults, null, 2)}`,
        }],
      };
    }
  );

  // ─── CREATE JOURNAL ENTRY (Manual Posting) ──────────────────────────────────
  server.tool(
    'create_journal_entry',
    'Create a manual journal entry. Use to correct GL mispostings, post suspense account entries, or make wallet balance adjustments.',
    {
      officeId: z.number().int().describe('Office ID'),
      currencyCode: z.string().describe('Currency code, e.g. "KES" or "UGX"'),
      debits: z.array(z.object({
        glAccountId: z.number().int(),
        amount: z.number().positive(),
      })).describe('Debit entries — accounts to debit and amounts'),
      credits: z.array(z.object({
        glAccountId: z.number().int(),
        amount: z.number().positive(),
      })).describe('Credit entries — accounts to credit and amounts'),
      transactionDate: z.string()
        .describe('Transaction date in dd MMMM yyyy format, e.g. "02 March 2026"'),
      comments: z.string().optional().describe('Reason / narration for this journal entry'),
      referenceNumber: z.string().optional().describe('External reference number'),
    },
    async ({ officeId, currencyCode, debits, credits, transactionDate, comments, referenceNumber }) => {
      const body: Record<string, unknown> = {
        officeId,
        currencyCode,
        debits,
        credits,
        transactionDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (comments) body['comments'] = comments;
      if (referenceNumber) body['referenceNumber'] = referenceNumber;

      const res = await client.post('/journalentries', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error creating journal entry: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Journal entry created successfully!\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── SEARCH JOURNAL ENTRIES ──────────────────────────────────────────────────
  server.tool(
    'search_journal_entries',
    'Search journal entries by date range, GL account, transaction type, or office. Use to find unposted entries, validate wallet postings, and reconcile GL balances.',
    {
      fromDate: z.string().optional().describe('Start date: dd MMMM yyyy'),
      toDate: z.string().optional().describe('End date: dd MMMM yyyy'),
      officeId: z.number().int().optional().describe('Filter by office'),
      glAccountId: z.number().int().optional().describe('Filter by specific GL account'),
      manualEntriesOnly: z.boolean().optional().describe('Show only manual journal entries'),
      transactionId: z.string().optional().describe('Search by transaction reference'),
      limit: z.number().int().min(1).max(200).default(50).describe('Max results to return'),
      offset: z.number().int().min(0).default(0).describe('Pagination offset'),
    },
    async ({ fromDate, toDate, officeId, glAccountId, manualEntriesOnly, transactionId, limit, offset }) => {
      const params: Record<string, unknown> = {
        limit,
        offset,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (fromDate) params['fromDate'] = fromDate;
      if (toDate) params['toDate'] = toDate;
      if (officeId) params['officeId'] = officeId;
      if (glAccountId) params['glAccountId'] = glAccountId;
      if (manualEntriesOnly !== undefined) params['manualEntriesOnly'] = manualEntriesOnly;
      if (transactionId) params['transactionId'] = transactionId;

      const res = await client.get('/journalentries', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }],
      };
    }
  );
}
