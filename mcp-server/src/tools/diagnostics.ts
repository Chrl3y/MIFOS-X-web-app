import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FineractClient } from '../fineract-client.js';

/**
 * System Diagnostics & Health Tools
 * Covers: Full system audit, security governance, technical debt visibility
 * Issues: All 10, but specifically Issue 6 (migration), all structural weaknesses
 */
export function registerDiagnosticsTools(server: McpServer, client: FineractClient): void {

  // ─── FULL SYSTEM HEALTH AUDIT ────────────────────────────────────────────────
  server.tool(
    'run_system_health_audit',
    'Run a comprehensive system health audit across GL mappings, loan products, active standing instructions, and zombie loans. Returns a full diagnostic report with recommended actions. Run this first on any new session.',
    {},
    async () => {
      const results: Record<string, unknown> = {};
      const issues: string[] = [];
      const warnings: string[] = [];

      // 1. Check GL mappings
      const glMappings = await client.get('/financialactivityaccounts');
      if (glMappings.success) {
        const mappings = glMappings.data as Array<Record<string, unknown>>;
        const templateRes = await client.get('/financialactivityaccounts/template');
        if (templateRes.success) {
          const template = templateRes.data as Record<string, unknown>;
          const allActivities = (template['financialActivities'] as Array<Record<string, unknown>>) ?? [];
          const mappedIds = new Set(mappings.map((m) =>
            (m['financialActivityData'] as Record<string, unknown>)?.['id']
          ));
          const unmapped = allActivities.filter((a) => !mappedIds.has(a['id']));
          results['glMappings'] = { total: allActivities.length, mapped: mappings.length, unmapped: unmapped.length };
          if (unmapped.length > 0) {
            issues.push(`GL MAPPING: ${unmapped.length} financial activities unmapped — revenue posting at risk`);
          }
        }
      } else {
        warnings.push(`Could not fetch GL mappings: ${glMappings.error}`);
      }

      // 2. Check loan products accounting
      const loanProducts = await client.get('/loanproducts');
      if (loanProducts.success) {
        const products = loanProducts.data as Array<Record<string, unknown>>;
        const requiredMappings = [
          'fundSourceAccountId', 'loanPortfolioAccountId',
          'interestOnLoanAccountId', 'writeOffAccountId',
        ];
        const unmappedProducts = products.filter((p) => {
          const mappings = p['accountingMappings'] as Record<string, unknown> ?? {};
          return requiredMappings.some((key) => !mappings[key]);
        });
        results['loanProducts'] = { total: products.length, withMissingMappings: unmappedProducts.length };
        if (unmappedProducts.length > 0) {
          issues.push(`LOAN PRODUCTS: ${unmappedProducts.length} products have incomplete GL account mappings`);
        }
      } else {
        warnings.push(`Could not fetch loan products: ${loanProducts.error}`);
      }

      // 3. Check active standing instructions
      const siRes = await client.get('/standinginstructions', { limit: 200 });
      if (siRes.success) {
        const siResult = siRes.data as Record<string, unknown>;
        const instructions = (siResult['pageItems'] as Array<Record<string, unknown>>) ?? [];
        const activeWalletSI = instructions.filter((si) => {
          const fromType = (si['fromAccountType'] as Record<string, unknown>)?.['value'];
          const status = (si['status'] as Record<string, unknown>)?.['value'];
          return fromType === 'SAVINGS' && status === 'active';
        });
        results['standingInstructions'] = { total: instructions.length, walletAutoDebitActive: activeWalletSI.length };
        if (activeWalletSI.length > 0) {
          issues.push(`STANDING INSTRUCTIONS: ${activeWalletSI.length} active SIs auto-debit savings wallets — Issue 1 risk active`);
        }
      } else {
        warnings.push(`Could not fetch standing instructions: ${siRes.error}`);
      }

      // 4. Check for problem loans (active with zero balance)
      const loansRes = await client.get('/loans', { loanStatus: 300, associations: 'summary', limit: 100 });
      if (loansRes.success) {
        const loansResult = loansRes.data as Record<string, unknown>;
        const loans = (loansResult['pageItems'] as Array<Record<string, unknown>>) ?? [];
        const zeroBal = loans.filter((l) => {
          const summary = l['summary'] as Record<string, unknown> ?? {};
          return Number(summary['totalOutstanding'] ?? 1) <= 0;
        });
        results['activeLoans'] = { scanned: loans.length, withZeroBalance: zeroBal.length };
        if (zeroBal.length > 0) {
          issues.push(`ZOMBIE LOANS: ${zeroBal.length} active loans have zero or negative balance — should be closed`);
        }
      } else {
        warnings.push(`Could not fetch loans: ${loansRes.error}`);
      }

      // 5. Check SMS campaigns
      const smsRes = await client.get('/smscampaigns');
      if (smsRes.success) {
        const campaigns = smsRes.data as Array<Record<string, unknown>>;
        const active = campaigns.filter((c) => (c['campaignStatus'] as Record<string, unknown>)?.['id'] === 300);
        results['smsCampaigns'] = { total: campaigns.length, active: active.length };
        if (active.length === 0) {
          warnings.push('SMS CAMPAIGNS: No active SMS campaigns — arrears notifications not running (Issue 8)');
        }
      } else {
        warnings.push(`SMS module may not be enabled or accessible: ${smsRes.error}`);
      }

      const healthScore = Math.max(0, 100 - (issues.length * 20) - (warnings.length * 5));
      const healthRating = healthScore >= 80 ? 'GOOD' : healthScore >= 60 ? 'FAIR' : healthScore >= 40 ? 'POOR' : 'CRITICAL';

      return {
        content: [{
          type: 'text',
          text: `NOVA MICROFINANCE — SYSTEM HEALTH AUDIT\n${'═'.repeat(50)}\nHealth Score: ${healthScore}/100 (${healthRating})\nIssues Found: ${issues.length}\nWarnings: ${warnings.length}\n\nCRITICAL ISSUES:\n${issues.map((i) => `  ❌ ${i}`).join('\n') || '  None'}\n\nWARNINGS:\n${warnings.map((w) => `  ⚠️  ${w}`).join('\n') || '  None'}\n\nMETRICS:\n${JSON.stringify(results, null, 2)}\n\nNEXT STEPS:\n${issues.length > 0 ? issues.map((i, idx) => `  ${idx + 1}. ${i.split(':')[0]} — run relevant tool to fix`).join('\n') : '  System is in good shape.'}`,
        }],
      };
    }
  );

  // ─── AUDIT ROLES AND PERMISSIONS ─────────────────────────────────────────────
  server.tool(
    'audit_roles_permissions',
    'List all roles and their permissions. Use to audit access control — identify if loan officers can override accounting, if manual overrides are ungated, etc. Covers governance gaps.',
    {},
    async () => {
      const res = await client.get('/roles');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching roles: ${res.error}` }] };
      }

      const roles = res.data as Array<Record<string, unknown>>;

      const riskyPermissions = [
        'WRITE_JOURNALENTRY', 'DELETE_JOURNALENTRY',
        'WRITE_LOAN', 'DELETE_LOAN',
        'WRITE_SAVINGSACCOUNT', 'DELETE_SAVINGSACCOUNT',
        'WRITE_STANDINGINSTRUCTION', 'DELETE_STANDINGINSTRUCTION',
        'WRITE_GLACCOUNT', 'DELETE_GLACCOUNT',
        'WRITE_LOANPRODUCT', 'DELETE_LOANPRODUCT',
      ];

      const roleAudit = await Promise.all(
        roles.map(async (role) => {
          const permRes = await client.get(`/roles/${role['id']}/permissions`);
          if (!permRes.success) {
            return { roleId: role['id'], roleName: role['name'], error: permRes.error };
          }
          const permissions = (permRes.data as Record<string, unknown>)['permissionUsageData'] as Array<Record<string, unknown>> ?? [];
          const riskyGranted = permissions
            .filter((p) => p['selected'] === true && riskyPermissions.includes(p['code'] as string))
            .map((p) => p['code']);

          return {
            roleId: role['id'],
            roleName: role['name'],
            description: role['description'],
            riskyPermissionsGranted: riskyGranted,
            riskLevel: riskyGranted.length === 0 ? 'LOW' : riskyGranted.length <= 3 ? 'MEDIUM' : 'HIGH',
          };
        })
      );

      const highRiskRoles = roleAudit.filter((r) => r['riskLevel'] === 'HIGH');

      return {
        content: [{
          type: 'text',
          text: `ROLES & PERMISSIONS AUDIT\n${'─'.repeat(40)}\nTotal Roles: ${roles.length}\nHigh-Risk Roles: ${highRiskRoles.length}\n\nHIGH RISK ROLES:\n${JSON.stringify(highRiskRoles, null, 2)}\n\nFULL AUDIT:\n${JSON.stringify(roleAudit, null, 2)}`,
        }],
      };
    }
  );

  // ─── AUDIT USERS ──────────────────────────────────────────────────────────────
  server.tool(
    'audit_users',
    'List all system users with their roles and office assignments. Identifies over-privileged users and validates role-based access control. Covers security governance gaps.',
    {
      officeId: z.number().int().optional().describe('Filter by office'),
    },
    async ({ officeId }) => {
      const params: Record<string, unknown> = {};
      if (officeId) params['officeId'] = officeId;

      const res = await client.get('/users', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching users: ${res.error}` }] };
      }

      const users = res.data as Array<Record<string, unknown>>;
      const summary = users.map((u) => ({
        id: u['id'],
        username: u['username'],
        email: u['email'],
        office: (u['officeName'] as string) ?? 'Unknown',
        roles: (u['selectedRoles'] as Array<Record<string, unknown>> ?? []).map((r) => r['name']),
        staff: u['staff'],
        isSelfService: u['isSelfServiceUser'],
      }));

      const superAdmins = summary.filter((u) =>
        u['roles'].some((r) => (r as string).toLowerCase().includes('admin') || (r as string).toLowerCase().includes('super'))
      );

      return {
        content: [{
          type: 'text',
          text: `USER AUDIT\n${'─'.repeat(40)}\nTotal Users: ${users.length}\nAdmin/Super Users: ${superAdmins.length}\n\nADMIN USERS:\n${JSON.stringify(superAdmins, null, 2)}\n\nALL USERS:\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET SCHEDULER JOBS ───────────────────────────────────────────────────────
  server.tool(
    'list_scheduler_jobs',
    'List all Fineract scheduler jobs and their status. Check if interest accrual, collection sheet generation, and SMS dispatch jobs are running. Covers automation technical debt.',
    {},
    async () => {
      const res = await client.get('/jobs');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching scheduler jobs: ${res.error}` }] };
      }

      const jobs = res.data as Array<Record<string, unknown>>;
      const criticalJobs = [
        'Apply Annual Fee', 'Post Interest For Loans', 'Update Loan Summary',
        'Transfer Fee For Loans From Savings', 'Apply penalty to overdue loans',
        'Execute Standing Instructions', 'Update Non Performing Assets',
        'SMS Bridge - Send Campaign Messages',
      ];

      const jobStatus = jobs.map((j) => ({
        jobId: j['jobId'],
        displayName: j['displayName'],
        active: j['active'],
        currentlyRunning: j['currentlyRunning'],
        lastRunDate: j['lastRunHistory']
          ? (j['lastRunHistory'] as Record<string, unknown>)['jobRunStartTime']
          : null,
        lastRunStatus: j['lastRunHistory']
          ? (j['lastRunHistory'] as Record<string, unknown>)['status']
          : 'Never run',
        isCritical: criticalJobs.some((c) => (j['displayName'] as string)?.includes(c)),
      }));

      const inactiveJobs = jobStatus.filter((j) => !j['active'] && j['isCritical']);
      const failedJobs = jobStatus.filter((j) => j['lastRunStatus'] === 'failed');

      return {
        content: [{
          type: 'text',
          text: `SCHEDULER JOBS AUDIT\n${'─'.repeat(40)}\nTotal Jobs: ${jobs.length}\nInactive Critical Jobs: ${inactiveJobs.length}\nFailed Jobs: ${failedJobs.length}\n\nINACTIVE CRITICAL JOBS:\n${JSON.stringify(inactiveJobs, null, 2)}\n\nFAILED JOBS:\n${JSON.stringify(failedJobs, null, 2)}\n\nALL JOBS:\n${JSON.stringify(jobStatus, null, 2)}`,
        }],
      };
    }
  );

  // ─── TRIGGER SCHEDULER JOB ────────────────────────────────────────────────────
  server.tool(
    'run_scheduler_job',
    'Manually trigger a Fineract scheduler job. Use to run standing instruction execution, interest posting, or SMS dispatch on demand.',
    {
      jobId: z.number().int().describe('Job ID from list_scheduler_jobs'),
    },
    async ({ jobId }) => {
      const res = await client.post(`/jobs/${jobId}`, {}, { command: 'executeJob' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error triggering job ${jobId}: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Job ${jobId} triggered successfully.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET DATA TABLES ──────────────────────────────────────────────────────────
  server.tool(
    'list_data_tables',
    'List all custom data tables registered in Fineract. Identifies where custom fields for salary-loan integration, commission tracking, or pilot data may be stored.',
    {
      appTable: z.enum(['m_client', 'm_loan', 'm_savings_account', 'm_group', 'm_office', 'm_product_loan']).optional()
        .describe('Filter by entity the datatable is attached to'),
    },
    async ({ appTable }) => {
      const params: Record<string, unknown> = {};
      if (appTable) params['apptable_name'] = appTable;

      const res = await client.get('/datatables', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching datatables: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `CUSTOM DATA TABLES\n${'─'.repeat(40)}\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET OFFICES ─────────────────────────────────────────────────────────────
  server.tool(
    'list_offices',
    'List all offices/branches in the system. Use to get office IDs for filtering reports, collections, and loan queries.',
    {},
    async () => {
      const res = await client.get('/offices');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `OFFICES:\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET STAFF / LOAN OFFICERS ────────────────────────────────────────────────
  server.tool(
    'list_staff',
    'List all staff members (loan officers, analysts, etc.) with their office assignments. Use to get staffId for collection sheets and reports.',
    {
      officeId: z.number().int().optional().describe('Filter by office'),
      loanOfficersOnly: z.boolean().default(false).describe('Return only loan officers'),
    },
    async ({ officeId, loanOfficersOnly }) => {
      const params: Record<string, unknown> = {};
      if (officeId) params['officeId'] = officeId;
      if (loanOfficersOnly) params['loanOfficersOnly'] = true;

      const res = await client.get('/staff', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `STAFF LIST:\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET PAYMENT TYPES ────────────────────────────────────────────────────────
  server.tool(
    'list_payment_types',
    'List all configured payment types (cash, mobile money, bank transfer, etc.). Use when posting repayments or deposits to get the correct paymentTypeId.',
    {},
    async () => {
      const res = await client.get('/paymenttypes');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `PAYMENT TYPES:\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── SEARCH CLIENTS ───────────────────────────────────────────────────────────
  server.tool(
    'search_clients',
    'Search for clients by name, phone, or external ID. Use to find client and account IDs before running other operations.',
    {
      query: z.string().min(2).describe('Search term: client name, phone number, or account number'),
      resource: z.enum(['clients', 'loans', 'savings', 'groups', 'all']).default('all')
        .describe('Entity type to search'),
      limit: z.number().int().default(20).describe('Max results'),
    },
    async ({ query, resource, limit }) => {
      const params: Record<string, unknown> = {
        query,
        resource: resource === 'all' ? undefined : resource,
        limit,
      };

      const res = await client.get('/search', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `SEARCH RESULTS for "${query}":\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET LOAN RESCHEDULE REASONS ─────────────────────────────────────────────
  server.tool(
    'list_reschedule_reasons',
    'List available loan reschedule reasons with their IDs. Required when calling reschedule_loan to provide a valid rescheduleReasonId.',
    {},
    async () => {
      const res = await client.get('/rescheduleloans/template');
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const template = res.data as Record<string, unknown>;
      const reasons = template['rescheduleReasons'] ?? template;

      return {
        content: [{
          type: 'text',
          text: `RESCHEDULE REASONS:\n${JSON.stringify(reasons, null, 2)}`,
        }],
      };
    }
  );
}
