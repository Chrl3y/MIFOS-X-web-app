import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FineractClient } from '../fineract-client.js';

/**
 * Loan Lifecycle Tools
 * Covers: Issue 4 (feedback loop), Issue 5 (zombie loans), Issue 9 (repayment date misalignment)
 */
export function registerLoanTools(server: McpServer, client: FineractClient): void {

  // ─── GET LOAN DETAILS ────────────────────────────────────────────────────────
  server.tool(
    'get_loan',
    'Get full details of a loan including status, repayment schedule, outstanding balance, delinquency info, and all associated data.',
    {
      loanId: z.number().int().describe('Loan account ID'),
      includeSchedule: z.boolean().default(true).describe('Include repayment schedule'),
    },
    async ({ loanId, includeSchedule }) => {
      const associations = includeSchedule
        ? 'repaymentSchedule,transactions,charges,guarantors,collateral,notes'
        : 'transactions,charges,notes';

      const res = await client.get(`/loans/${loanId}`, { associations });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching loan ${loanId}: ${res.error}` }] };
      }

      const loan = res.data as Record<string, unknown>;
      const summary = {
        id: loan['id'],
        accountNo: loan['accountNo'],
        status: (loan['status'] as Record<string, unknown>)?.['value'],
        clientName: loan['clientName'],
        loanOfficerName: loan['loanOfficerName'],
        principal: loan['principal'],
        totalOutstanding: (loan['summary'] as Record<string, unknown>)?.['totalOutstanding'],
        totalOverdue: (loan['summary'] as Record<string, unknown>)?.['totalOverdue'],
        inArrears: loan['inArrears'],
        numberOfRepayments: loan['numberOfRepayments'],
        disbursementDate: loan['timeline']
          ? (loan['timeline'] as Record<string, unknown>)['actualDisbursementDate']
          : null,
      };

      return {
        content: [{
          type: 'text',
          text: `LOAN SUMMARY\n${'─'.repeat(40)}\n${JSON.stringify(summary, null, 2)}\n\nFULL DETAILS:\n${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── FIND PROBLEM LOANS (ZOMBIE LOANS) ───────────────────────────────────────
  server.tool(
    'find_problem_loans',
    'Find loans that should not be active: fully paid but still open, written-off candidates, duplicate disbursements, or loans with negative balance. Covers Issue 5.',
    {
      officeId: z.number().int().optional().describe('Filter by office ID'),
      loanOfficerId: z.number().int().optional().describe('Filter by loan officer ID'),
      overdueDaysMin: z.number().int().optional()
        .describe('Minimum overdue days to include (e.g. 180 for write-off candidates)'),
    },
    async ({ officeId, loanOfficerId, overdueDaysMin }) => {
      const params: Record<string, unknown> = {
        loanStatus: 300,
        associations: 'summary',
        limit: 200,
      };
      if (officeId) params['officeId'] = officeId;
      if (loanOfficerId) params['loanOfficerId'] = loanOfficerId;

      const res = await client.get('/loans', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const result = res.data as Record<string, unknown>;
      const loans = (result['pageItems'] as Array<Record<string, unknown>>) ?? [];

      const problemLoans = loans.filter((loan) => {
        const summary = loan['summary'] as Record<string, unknown> ?? {};
        const totalOutstanding = Number(summary['totalOutstanding'] ?? 0);
        const totalOverdue = Number(summary['totalOverdue'] ?? 0);
        const overdueDays = Number(loan['overdueSinceDate'] ?? 0);

        const isFullyPaidButOpen = totalOutstanding <= 0;
        const isLongTermOverdue = overdueDaysMin ? overdueDays >= overdueDaysMin : false;

        return isFullyPaidButOpen || isLongTermOverdue;
      });

      const categorized = problemLoans.map((loan) => {
        const summary = loan['summary'] as Record<string, unknown> ?? {};
        const totalOutstanding = Number(summary['totalOutstanding'] ?? 0);
        return {
          loanId: loan['id'],
          accountNo: loan['accountNo'],
          clientName: loan['clientName'],
          loanOfficer: loan['loanOfficerName'],
          totalOutstanding,
          totalOverdue: summary['totalOverdue'],
          inArrears: loan['inArrears'],
          recommendedAction: totalOutstanding <= 0
            ? 'CLOSE — balance is zero or negative'
            : 'REVIEW FOR WRITE-OFF — long-term overdue',
        };
      });

      return {
        content: [{
          type: 'text',
          text: `PROBLEM LOAN AUDIT\n${'─'.repeat(40)}\nActive loans scanned: ${loans.length}\nProblems found: ${categorized.length}\n\n${JSON.stringify(categorized, null, 2)}`,
        }],
      };
    }
  );

  // ─── WRITE OFF LOAN ──────────────────────────────────────────────────────────
  server.tool(
    'write_off_loan',
    'Write off a loan. Use for unrecoverable loans. Posts to write-off GL account. Requires write-off GL to be mapped in product accounting. Covers Issue 5.',
    {
      loanId: z.number().int().describe('Loan ID to write off'),
      transactionDate: z.string().describe('Date in dd MMMM yyyy format'),
      note: z.string().describe('Reason for write-off — who authorized and why'),
    },
    async ({ loanId, transactionDate, note }) => {
      const res = await client.post(
        `/loans/${loanId}/transactions`,
        { transactionDate, dateFormat: FineractClient.dateFormat, locale: FineractClient.locale, note },
        { command: 'writeoff' }
      );

      if (!res.success) {
        return { content: [{ type: 'text', text: `Write-off failed for loan ${loanId}: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} written off successfully.\nTransaction: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── CLOSE LOAN AS RESCHEDULED ──────────────────────────────────────────────
  server.tool(
    'close_loan_as_rescheduled',
    'Close a loan with status "rescheduled". Used when the loan has been restructured externally or replaced by a new loan. Covers Issue 5.',
    {
      loanId: z.number().int().describe('Loan ID to close'),
      closedOnDate: z.string().describe('Closure date in dd MMMM yyyy format'),
      note: z.string().optional().describe('Reason for closure'),
    },
    async ({ loanId, closedOnDate, note }) => {
      const body: Record<string, unknown> = {
        closedOnDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (note) body['note'] = note;

      const res = await client.post(`/loans/${loanId}`, body, { command: 'closeAsRescheduled' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} closed as rescheduled.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── UNDO LOAN DISBURSAL ─────────────────────────────────────────────────────
  server.tool(
    'undo_loan_disbursal',
    'Reverse a loan disbursement. Use for duplicate entries or incorrect disbursement date. After undo, re-disburse with the correct date. Covers Issue 5 & 9.',
    {
      loanId: z.number().int().describe('Loan ID to undo disbursal for'),
      note: z.string().describe('Reason for reversal — must include authorization reference'),
    },
    async ({ loanId, note }) => {
      const res = await client.post(`/loans/${loanId}`, { note }, { command: 'undoDisbursal' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error undoing disbursal: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Disbursal for loan ${loanId} reversed.\nResult: ${JSON.stringify(res.data, null, 2)}\n\nNext step: Disburse again using 'disburse_loan' with the correct date.`,
        }],
      };
    }
  );

  // ─── DISBURSE LOAN ───────────────────────────────────────────────────────────
  server.tool(
    'disburse_loan',
    'Disburse a loan with a specified date. Use with correct disbursement date matching the release letter to prevent repayment schedule misalignment. Covers Issue 9.',
    {
      loanId: z.number().int().describe('Loan ID to disburse'),
      actualDisbursementDate: z.string()
        .describe('Actual disbursement date matching the release letter: dd MMMM yyyy'),
      paymentTypeId: z.number().int().optional().describe('Payment type ID (cash, mobile, bank)'),
      note: z.string().optional()
        .describe('Disbursement note, e.g. "Per release letter dated 28-02-2026"'),
      fixedEmiAmount: z.number().optional().describe('Override EMI amount if needed'),
    },
    async ({ loanId, actualDisbursementDate, paymentTypeId, note, fixedEmiAmount }) => {
      const body: Record<string, unknown> = {
        actualDisbursementDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (paymentTypeId) body['paymentTypeId'] = paymentTypeId;
      if (note) body['note'] = note;
      if (fixedEmiAmount) body['fixedEmiAmount'] = fixedEmiAmount;

      const res = await client.post(`/loans/${loanId}`, body, { command: 'disburse' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Disbursal failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} disbursed on ${actualDisbursementDate}.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── RESCHEDULE LOAN ─────────────────────────────────────────────────────────
  server.tool(
    'reschedule_loan',
    'Reschedule loan repayment dates. Use to fix misalignment between release letter date and system schedule, or to extend/modify a borrower\'s payment plan. Covers Issue 9.',
    {
      loanId: z.number().int().describe('Loan ID to reschedule'),
      rescheduleFromDate: z.string()
        .describe('Date from which to reschedule installments: dd MMMM yyyy'),
      adjustedDueDate: z.string().optional()
        .describe('New due date for the rescheduled installment'),
      rescheduleReasonId: z.number().int()
        .describe('Reason code ID (get from /reschedulereasons endpoint)'),
      rescheduleReasonComment: z.string()
        .describe('Detailed explanation: e.g. "Correcting date to match release letter 28-02-2026"'),
      submittedOnDate: z.string().describe('Submission date: dd MMMM yyyy'),
      graceOnPrincipal: z.number().int().optional().describe('Grace period on principal (months)'),
      graceOnInterest: z.number().int().optional().describe('Grace period on interest (months)'),
      extraTerms: z.number().int().optional().describe('Additional installment periods'),
    },
    async ({ loanId, rescheduleFromDate, adjustedDueDate, rescheduleReasonId, rescheduleReasonComment, submittedOnDate, graceOnPrincipal, graceOnInterest, extraTerms }) => {
      const body: Record<string, unknown> = {
        loanId,
        rescheduleFromDate,
        rescheduleReasonId,
        rescheduleReasonComment,
        submittedOnDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (adjustedDueDate) body['adjustedDueDate'] = adjustedDueDate;
      if (graceOnPrincipal !== undefined) body['graceOnPrincipal'] = graceOnPrincipal;
      if (graceOnInterest !== undefined) body['graceOnInterest'] = graceOnInterest;
      if (extraTerms !== undefined) body['extraTerms'] = extraTerms;

      const res = await client.post('/rescheduleloans', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Reschedule creation failed: ${res.error}` }] };
      }

      const scheduleId = (res.data as Record<string, unknown>)['resourceId'];
      return {
        content: [{
          type: 'text',
          text: `Reschedule request created (ID: ${scheduleId}).\nNext step: Approve using 'approve_loan_reschedule' with scheduleId: ${scheduleId}\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── APPROVE LOAN RESCHEDULE ─────────────────────────────────────────────────
  server.tool(
    'approve_loan_reschedule',
    'Approve a pending loan reschedule request created by reschedule_loan. Two-step process: create then approve.',
    {
      scheduleId: z.number().int().describe('Reschedule ID from reschedule_loan result'),
      approvedOnDate: z.string().describe('Approval date: dd MMMM yyyy'),
    },
    async ({ scheduleId, approvedOnDate }) => {
      const res = await client.post(
        `/rescheduleloans/${scheduleId}`,
        { approvedOnDate, dateFormat: FineractClient.dateFormat, locale: FineractClient.locale },
        { command: 'approve' }
      );

      if (!res.success) {
        return { content: [{ type: 'text', text: `Approval failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Reschedule ${scheduleId} approved.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── MAKE REPAYMENT ──────────────────────────────────────────────────────────
  server.tool(
    'make_loan_repayment',
    'Post a loan repayment. Use for manual repayment posting or to fix unposted payments. Covers Issue 3 (unposted payments).',
    {
      loanId: z.number().int().describe('Loan ID'),
      transactionDate: z.string().describe('Payment date: dd MMMM yyyy'),
      transactionAmount: z.number().positive().describe('Amount paid'),
      paymentTypeId: z.number().int().optional().describe('Payment method ID'),
      externalId: z.string().optional().describe('External reference e.g. M-Pesa transaction ID'),
      note: z.string().optional().describe('Payment note'),
      accountNumber: z.string().optional().describe('Bank account number if bank payment'),
      checkNumber: z.string().optional().describe('Cheque number if cheque payment'),
      receiptNumber: z.string().optional().describe('Receipt number'),
    },
    async ({ loanId, transactionDate, transactionAmount, paymentTypeId, externalId, note, accountNumber, checkNumber, receiptNumber }) => {
      const body: Record<string, unknown> = {
        transactionDate,
        transactionAmount,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (paymentTypeId) body['paymentTypeId'] = paymentTypeId;
      if (externalId) body['externalId'] = externalId;
      if (note) body['note'] = note;
      if (accountNumber) body['accountNumber'] = accountNumber;
      if (checkNumber) body['checkNumber'] = checkNumber;
      if (receiptNumber) body['receiptNumber'] = receiptNumber;

      const res = await client.post(`/loans/${loanId}/transactions`, body, { command: 'repayment' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Repayment failed for loan ${loanId}: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Repayment of ${transactionAmount} posted to loan ${loanId} on ${transactionDate}.\nTransaction ID: ${(res.data as Record<string, unknown>)['resourceId']}\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET LOAN TRANSACTIONS ──────────────────────────────────────────────────
  server.tool(
    'get_loan_transactions',
    'Retrieve all transactions for a loan. Use to identify unposted payments, verify repayments, and validate payment history. Covers Issue 3.',
    {
      loanId: z.number().int().describe('Loan ID'),
    },
    async ({ loanId }) => {
      const res = await client.get(`/loans/${loanId}`, {
        associations: 'transactions',
        fields: 'id,accountNo,clientName,status,summary,transactions',
      });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const loan = res.data as Record<string, unknown>;
      const transactions = (loan['transactions'] as Array<Record<string, unknown>>) ?? [];

      const summary = transactions.map((t) => ({
        id: t['id'],
        type: (t['type'] as Record<string, unknown>)?.['value'],
        date: t['date'],
        amount: t['amount'],
        outstanding: t['outstandingLoanBalance'],
        reversed: t['manuallyReversed'],
      }));

      return {
        content: [{
          type: 'text',
          text: `LOAN ${loanId} TRANSACTIONS (${transactions.length} entries)\n${'─'.repeat(40)}\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── ADD CREDIT ANALYST NOTE ────────────────────────────────────────────────
  server.tool(
    'add_loan_note',
    'Add a mandatory credit analyst note to a loan. Enforces traceability and feedback loop from analyst to loan officer. Covers Issue 4.',
    {
      loanId: z.number().int().describe('Loan ID'),
      note: z.string().min(10)
        .describe('Structured note. Format: "[STAGE] [Date]: [Finding]. Recommendation: [action]. Analyst: [name]"'),
    },
    async ({ loanId, note }) => {
      const res = await client.post(`/loans/${loanId}/notes`, { note });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error adding note: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Note added to loan ${loanId}.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET LOAN NOTES ──────────────────────────────────────────────────────────
  server.tool(
    'get_loan_notes',
    'Retrieve all notes for a loan. Loan officers use this to see credit analyst feedback. Covers Issue 4 (feedback loop).',
    {
      loanId: z.number().int().describe('Loan ID'),
    },
    async ({ loanId }) => {
      const res = await client.get(`/loans/${loanId}/notes`);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const notes = res.data as Array<Record<string, unknown>>;
      const formatted = notes.map((n) => ({
        id: n['id'],
        note: n['note'],
        createdBy: n['createdByUsername'],
        createdAt: n['createdOn'],
      }));

      return {
        content: [{
          type: 'text',
          text: `LOAN ${loanId} — ${notes.length} NOTES\n${'─'.repeat(40)}\n${JSON.stringify(formatted, null, 2)}`,
        }],
      };
    }
  );

  // ─── REJECT LOAN WITH ANALYST REASON ────────────────────────────────────────
  server.tool(
    'reject_loan',
    'Reject a loan with a mandatory analyst reason. Creates a traceable rejection record for the feedback loop. Covers Issue 4.',
    {
      loanId: z.number().int().describe('Loan ID to reject'),
      rejectedOnDate: z.string().describe('Rejection date: dd MMMM yyyy'),
      note: z.string().min(20)
        .describe('Mandatory rejection reason: include findings, risk flags, and analyst name'),
    },
    async ({ loanId, rejectedOnDate, note }) => {
      const res = await client.post(`/loans/${loanId}`, {
        rejectedOnDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
        note,
      }, { command: 'reject' });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Rejection failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} rejected.\nReason recorded: "${note}"\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── APPROVE LOAN ────────────────────────────────────────────────────────────
  server.tool(
    'approve_loan',
    'Approve a loan. Include analyst approval note for credit trail. Covers Issue 4 (feedback loop documentation).',
    {
      loanId: z.number().int().describe('Loan ID to approve'),
      approvedOnDate: z.string().describe('Approval date: dd MMMM yyyy'),
      approvedLoanAmount: z.number().positive().optional()
        .describe('Approved amount (may differ from requested amount)'),
      note: z.string().optional()
        .describe('Approval note: DTI, income verification, conditions attached'),
    },
    async ({ loanId, approvedOnDate, approvedLoanAmount, note }) => {
      const body: Record<string, unknown> = {
        approvedOnDate,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (approvedLoanAmount) body['approvedLoanAmount'] = approvedLoanAmount;
      if (note) body['note'] = note;

      const res = await client.post(`/loans/${loanId}`, body, { command: 'approve' });
      if (!res.success) {
        return { content: [{ type: 'text', text: `Approval failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} approved.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── CHARGE OFF LOAN ─────────────────────────────────────────────────────────
  server.tool(
    'charge_off_loan',
    'Charge off a loan (mark as credit loss without removing from portfolio). Use for loans in legal proceedings or long-term recovery. Covers Issue 5.',
    {
      loanId: z.number().int().describe('Loan ID'),
      transactionDate: z.string().describe('Charge-off date: dd MMMM yyyy'),
      note: z.string().describe('Reason and authorization reference for charge-off'),
    },
    async ({ loanId, transactionDate, note }) => {
      const res = await client.post(
        `/loans/${loanId}/transactions`,
        { transactionDate, dateFormat: FineractClient.dateFormat, locale: FineractClient.locale, note },
        { command: 'charge-off' }
      );

      if (!res.success) {
        return { content: [{ type: 'text', text: `Charge-off failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Loan ${loanId} charged off.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );
}
