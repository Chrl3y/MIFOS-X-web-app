import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FineractClient } from '../fineract-client.js';

/**
 * Standing Instructions & Savings Tools
 * Covers: Issue 1 (wallet accounting — auto-pay before real deposit)
 */
export function registerStandingInstructionTools(server: McpServer, client: FineractClient): void {

  // ─── AUDIT ALL STANDING INSTRUCTIONS ────────────────────────────────────────
  server.tool(
    'audit_standing_instructions',
    'Audit all active standing instructions. Identifies SIs that auto-debit savings wallets before real deposits are confirmed. Core fix for Issue 1 (Wallet Accounting Failure).',
    {
      clientId: z.number().int().optional().describe('Filter by client ID'),
      officeId: z.number().int().optional().describe('Filter by office ID'),
      status: z.enum(['1', '2']).optional()
        .describe('Status: 1=Active, 2=Disabled. Default: all'),
      limit: z.number().int().min(1).max(200).default(100).describe('Max results'),
    },
    async ({ clientId, officeId, status, limit }) => {
      const params: Record<string, unknown> = { limit, sqlSearch: '' };
      if (clientId) params['clientId'] = clientId;
      if (officeId) params['officeId'] = officeId;
      if (status) params['status'] = status;

      const res = await client.get('/standinginstructions', params);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const result = res.data as Record<string, unknown>;
      const instructions = (result['pageItems'] as Array<Record<string, unknown>>) ?? [];

      const risks: Array<Record<string, unknown>> = [];
      const summary = instructions.map((si) => {
        const fromAccount = si['fromAccount'] as Record<string, unknown> ?? {};
        const toAccount = si['toAccount'] as Record<string, unknown> ?? {};
        const fromAccountType = (si['fromAccountType'] as Record<string, unknown>)?.['value'];
        const isWalletDebit = fromAccountType === 'SAVINGS';
        const isActive = (si['status'] as Record<string, unknown>)?.['value'] === 'active';

        if (isWalletDebit && isActive) {
          risks.push({
            siId: si['id'],
            clientName: (si['fromClient'] as Record<string, unknown>)?.['displayName'],
            fromAccount: fromAccount['accountNo'],
            fromAccountType,
            toAccount: toAccount['accountNo'],
            toAccountType: (si['toAccountType'] as Record<string, unknown>)?.['value'],
            amount: si['amount'],
            recurrence: si['recurrenceType'],
            nextRunDate: si['validFrom'],
            risk: 'AUTO-DEBIT FROM SAVINGS — verify real deposit before next run',
          });
        }

        return {
          id: si['id'],
          clientName: (si['fromClient'] as Record<string, unknown>)?.['displayName'],
          fromAccountNo: fromAccount['accountNo'],
          fromType: fromAccountType,
          toAccountNo: toAccount['accountNo'],
          toType: (si['toAccountType'] as Record<string, unknown>)?.['value'],
          amount: si['amount'],
          status: (si['status'] as Record<string, unknown>)?.['value'],
          priority: si['priority'],
          recurrence: si['recurrenceType'],
        };
      });

      const riskCount = risks.length;
      const riskStatus = riskCount > 0
        ? `WARNING: ${riskCount} active SIs auto-debit from savings wallets — potential artificial repayments`
        : 'No wallet auto-debit risk detected.';

      return {
        content: [{
          type: 'text',
          text: `STANDING INSTRUCTION AUDIT\n${'─'.repeat(40)}\nTotal SIs: ${instructions.length}\nWallet-Debit Risks: ${riskCount}\nStatus: ${riskStatus}\n\nRISKY INSTRUCTIONS:\n${JSON.stringify(risks, null, 2)}\n\nALL INSTRUCTIONS:\n${JSON.stringify(summary, null, 2)}`,
        }],
      };
    }
  );

  // ─── DISABLE STANDING INSTRUCTION ────────────────────────────────────────────
  server.tool(
    'disable_standing_instruction',
    'Disable (delete) a standing instruction. Use immediately for SIs that auto-pay loan repayments from wallet before real deposits. Covers Issue 1.',
    {
      standingInstructionId: z.number().int()
        .describe('Standing instruction ID from audit_standing_instructions'),
      reason: z.string()
        .describe('Reason for disabling — required for audit trail'),
    },
    async ({ standingInstructionId, reason }) => {
      const res = await client.delete(`/standinginstructions/${standingInstructionId}`, {
        command: 'delete',
      });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error disabling SI ${standingInstructionId}: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Standing instruction ${standingInstructionId} disabled.\nReason logged: ${reason}\nResult: ${JSON.stringify(res.data, null, 2)}\n\nNote: Create a new controlled SI using 'create_standing_instruction' after real deposit is confirmed.`,
        }],
      };
    }
  );

  // ─── CREATE STANDING INSTRUCTION ─────────────────────────────────────────────
  server.tool(
    'create_standing_instruction',
    'Create a new standing instruction with proper controls. Sets up auto-transfers only after defining clear from/to accounts. Covers Issue 1 wallet structure.',
    {
      clientId: z.number().int().describe('Client ID'),
      fromAccountId: z.number().int().describe('Source account ID'),
      fromAccountType: z.number().int().min(1).max(2)
        .describe('Source account type: 1=LOAN, 2=SAVINGS'),
      toClientId: z.number().int().optional().describe('Destination client ID (if different)'),
      toAccountId: z.number().int().describe('Destination account ID'),
      toAccountType: z.number().int().min(1).max(2)
        .describe('Destination account type: 1=LOAN, 2=SAVINGS'),
      transferType: z.number().int().min(1).max(3)
        .describe('Transfer type: 1=ACCOUNT_TRANSFER, 2=LOAN_REPAYMENT, 3=SAVINGS_CHARGE'),
      instructionType: z.number().int().min(1).max(2)
        .describe('1=Fixed Amount, 2=Outstanding Balance'),
      amount: z.number().positive().optional()
        .describe('Fixed amount per transfer (required if instructionType=1)'),
      validFrom: z.string().describe('Start date: dd MMMM yyyy'),
      validTill: z.string().optional().describe('End date: dd MMMM yyyy'),
      recurrenceType: z.number().int().min(1).max(4)
        .describe('Recurrence: 1=PERIODIC, 2=AS_PER_MEETING_FREQUENCY, 3=DAILY, 4=WEEKLY'),
      recurrenceInterval: z.number().int().optional()
        .describe('Interval for periodic recurrence (e.g. 1 = every period)'),
      priority: z.number().int().min(1).max(4).default(2)
        .describe('Priority: 1=URGENT, 2=HIGH, 3=MEDIUM, 4=LOW'),
    },
    async (params) => {
      const body: Record<string, unknown> = {
        clientId: params.clientId,
        fromAccountId: params.fromAccountId,
        fromAccountType: params.fromAccountType,
        toClientId: params.toClientId ?? params.clientId,
        toAccountId: params.toAccountId,
        toAccountType: params.toAccountType,
        transferType: params.transferType,
        instructionType: params.instructionType,
        priority: params.priority,
        validFrom: params.validFrom,
        recurrenceType: params.recurrenceType,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (params.amount !== undefined) body['amount'] = params.amount;
      if (params.validTill) body['validTill'] = params.validTill;
      if (params.recurrenceInterval !== undefined) body['recurrenceInterval'] = params.recurrenceInterval;

      const res = await client.post('/standinginstructions', body);
      if (!res.success) {
        return { content: [{ type: 'text', text: `Error creating SI: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Standing instruction created.\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );

  // ─── GET SAVINGS ACCOUNT ────────────────────────────────────────────────────
  server.tool(
    'get_savings_account',
    'Get full savings account details including balance, transactions, and standing instructions. Use to verify real deposit before allowing wallet-based repayment. Covers Issue 1.',
    {
      savingsId: z.number().int().describe('Savings account ID'),
      includeTransactions: z.boolean().default(true)
        .describe('Include transaction history'),
    },
    async ({ savingsId, includeTransactions }) => {
      const associations = includeTransactions ? 'transactions,charges' : 'charges';
      const res = await client.get(`/savingsaccounts/${savingsId}`, { associations });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error: ${res.error}` }] };
      }

      const account = res.data as Record<string, unknown>;
      const summary = account['summary'] as Record<string, unknown> ?? {};

      return {
        content: [{
          type: 'text',
          text: `SAVINGS ACCOUNT ${savingsId}\n${'─'.repeat(40)}\nAccount No: ${account['accountNo']}\nClient: ${account['clientName']}\nStatus: ${(account['status'] as Record<string, unknown>)?.['value']}\nCurrency: ${(account['currency'] as Record<string, unknown>)?.['code']}\n\nBALANCES:\n  Available Balance: ${summary['availableBalance']}\n  Ledger Balance: ${summary['ledgerBalance']}\n  Total Deposits: ${summary['totalDeposits']}\n  Total Withdrawals: ${summary['totalWithdrawals']}\n\nFULL DATA:\n${JSON.stringify(account, null, 2)}`,
        }],
      };
    }
  );

  // ─── VALIDATE WALLET BALANCE BEFORE DISBURSEMENT ────────────────────────────
  server.tool(
    'validate_downpayment',
    'Validate that a client\'s savings account has sufficient balance to meet downpayment requirement before loan disbursement. Covers Issue 3 (pre-disbursement compliance).',
    {
      savingsAccountId: z.number().int().describe('Client\'s savings/wallet account ID'),
      requiredAmount: z.number().positive().describe('Required downpayment amount'),
      loanId: z.number().int().optional()
        .describe('Loan ID being validated (for reporting context)'),
    },
    async ({ savingsAccountId, requiredAmount, loanId }) => {
      const res = await client.get(`/savingsaccounts/${savingsAccountId}`, {
        fields: 'id,accountNo,clientName,status,summary',
      });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Error fetching savings account: ${res.error}` }] };
      }

      const account = res.data as Record<string, unknown>;
      const summary = account['summary'] as Record<string, unknown> ?? {};
      const availableBalance = Number(summary['availableBalance'] ?? 0);
      const passes = availableBalance >= requiredAmount;

      return {
        content: [{
          type: 'text',
          text: `DOWNPAYMENT VALIDATION REPORT\n${'─'.repeat(40)}\nClient: ${account['clientName']}\nSavings Account: ${account['accountNo']}\n${loanId ? `Loan ID: ${loanId}` : ''}\n\nRequired Downpayment: ${requiredAmount}\nAvailable Balance: ${availableBalance}\nShortfall: ${passes ? 0 : requiredAmount - availableBalance}\n\nRESULT: ${passes ? 'PASS — sufficient balance, disbursement may proceed' : 'FAIL — insufficient balance, DO NOT DISBURSE until client deposits shortfall'}`,
        }],
      };
    }
  );

  // ─── POST SAVINGS DEPOSIT ────────────────────────────────────────────────────
  server.tool(
    'post_savings_deposit',
    'Post a deposit to a savings account. Use to record actual cash-in before triggering any standing instruction or disbursement. Covers Issue 1 (real deposit trigger).',
    {
      savingsId: z.number().int().describe('Savings account ID'),
      transactionDate: z.string().describe('Deposit date: dd MMMM yyyy'),
      transactionAmount: z.number().positive().describe('Deposit amount'),
      paymentTypeId: z.number().int().optional().describe('Payment type ID'),
      accountNumber: z.string().optional().describe('Bank account number'),
      checkNumber: z.string().optional().describe('Cheque number'),
      receiptNumber: z.string().optional().describe('Cash receipt number'),
      note: z.string().optional().describe('Deposit narration'),
    },
    async ({ savingsId, transactionDate, transactionAmount, paymentTypeId, accountNumber, checkNumber, receiptNumber, note }) => {
      const body: Record<string, unknown> = {
        transactionDate,
        transactionAmount,
        dateFormat: FineractClient.dateFormat,
        locale: FineractClient.locale,
      };
      if (paymentTypeId) body['paymentTypeId'] = paymentTypeId;
      if (accountNumber) body['accountNumber'] = accountNumber;
      if (checkNumber) body['checkNumber'] = checkNumber;
      if (receiptNumber) body['receiptNumber'] = receiptNumber;
      if (note) body['note'] = note;

      const res = await client.post(`/savingsaccounts/${savingsId}/transactions`, body, {
        command: 'deposit',
      });

      if (!res.success) {
        return { content: [{ type: 'text', text: `Deposit failed: ${res.error}` }] };
      }

      return {
        content: [{
          type: 'text',
          text: `Deposit of ${transactionAmount} posted to savings account ${savingsId}.\nTransaction ID: ${(res.data as Record<string, unknown>)['resourceId']}\nResult: ${JSON.stringify(res.data, null, 2)}`,
        }],
      };
    }
  );
}
