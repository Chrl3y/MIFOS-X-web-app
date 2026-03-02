# MIFOS Fineract MCP Server
## Nova Microfinance — Operational Fix Toolset

This MCP server gives Claude direct access to your Fineract/Helaplus backend,
turning every issue in the forensic audit into an actionable, runnable tool.

---

## Installation

```bash
cd mcp-server
npm install
npm run build
```

---

## Configuration

Copy `.env.example` to `.env` and fill in your details:

```bash
cp .env.example .env
```

```env
FINERACT_BASE_URL=https://your-helaplus-host/fineract-provider/api/v1
FINERACT_TENANT_ID=default
FINERACT_USERNAME=mifos
FINERACT_PASSWORD=your_password
```

---

## Add to Claude Desktop

Add this to your `claude_desktop_config.json`:

**macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
**Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "mifos-fineract": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"],
      "env": {
        "FINERACT_BASE_URL": "https://your-helaplus-host/fineract-provider/api/v1",
        "FINERACT_TENANT_ID": "default",
        "FINERACT_USERNAME": "mifos",
        "FINERACT_PASSWORD": "your_password"
      }
    }
  }
}
```

Or using the `.env` file approach (recommended — credentials not in config):

```json
{
  "mcpServers": {
    "mifos-fineract": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"]
    }
  }
}
```

---

## Available Tools (30 total)

### System Diagnostics
| Tool | Issue Fixed | Description |
|------|-------------|-------------|
| `run_system_health_audit` | ALL | Full diagnostic — run first every session |
| `audit_roles_permissions` | Governance | Check RBAC and over-privileged roles |
| `audit_users` | Security | List users, roles, office assignments |
| `list_scheduler_jobs` | Automation | Check if critical jobs are running |
| `run_scheduler_job` | Automation | Manually trigger any scheduled job |
| `search_clients` | General | Find clients/loans by name or account |
| `list_offices` | General | Get office IDs for filtering |
| `list_staff` | General | Get staff IDs for loan officer queries |
| `list_payment_types` | General | Get payment type IDs |
| `list_reschedule_reasons` | Issue 9 | Get reason IDs for rescheduling |
| `list_data_tables` | Migration | Discover custom data tables |

### Accounting & GL (Issue 1, 2)
| Tool | Issue Fixed | Description |
|------|-------------|-------------|
| `list_gl_accounts` | Issue 1, 2 | View full chart of accounts |
| `create_gl_account` | Issue 1 | Create wallet/suspense GL accounts |
| `audit_gl_mappings` | Issue 2 | Find unmapped financial activities |
| `create_financial_activity_mapping` | Issue 2 | Map activities to GL accounts |
| `audit_loan_product_accounting` | Issue 2 | Check product GL completeness |
| `create_journal_entry` | Issue 1, 2 | Post manual GL corrections |
| `search_journal_entries` | Issue 3 | Find unposted/pending entries |

### Loan Lifecycle (Issue 4, 5, 9)
| Tool | Issue Fixed | Description |
|------|-------------|-------------|
| `get_loan` | General | Get full loan details and schedule |
| `find_problem_loans` | Issue 5 | Find zombie/unclosed loans |
| `write_off_loan` | Issue 5 | Write off unrecoverable loans |
| `close_loan_as_rescheduled` | Issue 5 | Close restructured loans |
| `undo_loan_disbursal` | Issue 5, 9 | Reverse incorrect disbursement |
| `disburse_loan` | Issue 9 | Disburse with correct date |
| `reschedule_loan` | Issue 9 | Fix repayment date misalignment |
| `approve_loan_reschedule` | Issue 9 | Approve reschedule request |
| `make_loan_repayment` | Issue 3 | Post unrecorded repayments |
| `get_loan_transactions` | Issue 3 | View all loan transactions |
| `add_loan_note` | Issue 4 | Add credit analyst feedback note |
| `get_loan_notes` | Issue 4 | Get all notes (loan officer view) |
| `reject_loan` | Issue 4 | Reject with mandatory analyst reason |
| `approve_loan` | Issue 4 | Approve with analyst documentation |
| `charge_off_loan` | Issue 5 | Charge off recovery-stage loans |

### Standing Instructions & Savings (Issue 1)
| Tool | Issue Fixed | Description |
|------|-------------|-------------|
| `audit_standing_instructions` | Issue 1 | Find SIs auto-debiting wallets |
| `disable_standing_instruction` | Issue 1 | Kill a risky standing instruction |
| `create_standing_instruction` | Issue 1 | Create controlled SI |
| `get_savings_account` | Issue 1 | Check real wallet balance |
| `validate_downpayment` | Issue 3 | Pre-disbursement compliance check |
| `post_savings_deposit` | Issue 1 | Post real deposit before SI fires |

### Collections, Reports & SMS (Issue 3, 7, 8)
| Tool | Issue Fixed | Description |
|------|-------------|-------------|
| `generate_collection_sheet` | Issue 7 | Daily collections by officer/center |
| `save_collection_sheet` | Issue 7 | Post bulk repayments for the day |
| `run_report` | Issue 7 | Execute any Fineract report |
| `list_reports` | Issue 7 | Discover available reports |
| `get_expected_collections` | Issue 7 | Expected repayments by date range |
| `list_sms_campaigns` | Issue 8 | View SMS campaign status |
| `create_arrears_sms_campaign` | Issue 8 | Create automated arrears reminders |
| `activate_sms_campaign` | Issue 8 | Activate SMS campaign |
| `get_loan_officer_performance` | Issue 7 | Officer disbursement + PAR stats |
| `get_pending_transactions` | Issue 3 | Find unposted payment entries |

---

## Recommended First Session Workflow

```
1. run_system_health_audit          → Get full picture
2. audit_gl_mappings                → Fix GL gaps
3. audit_standing_instructions      → Identify wallet risks
4. find_problem_loans               → Find zombie loans
5. list_scheduler_jobs              → Verify jobs are running
6. list_sms_campaigns               → Check arrears notifications
```

---

## Security Notes

- Never commit `.env` to version control
- Use a read-write operational account, NOT the super-admin account
- Create a dedicated API user in Fineract with only needed permissions
- For Metabase reporting, use a separate read-only database user
