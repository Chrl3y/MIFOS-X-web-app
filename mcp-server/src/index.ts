import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createClientFromEnv } from './fineract-client.js';
import { registerAccountingTools } from './tools/accounting.js';
import { registerLoanTools } from './tools/loans.js';
import { registerStandingInstructionTools } from './tools/standing-instructions.js';
import { registerCollectionsReportsSmsTools } from './tools/collections-reports-sms.js';
import { registerDiagnosticsTools } from './tools/diagnostics.js';

const SERVER_NAME = process.env.MCP_SERVER_NAME ?? 'mifos-fineract-mcp';
const SERVER_VERSION = process.env.MCP_SERVER_VERSION ?? '1.0.0';

async function main(): Promise<void> {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  const fineractClient = createClientFromEnv();

  // Register all tool domains
  registerAccountingTools(server, fineractClient);
  registerLoanTools(server, fineractClient);
  registerStandingInstructionTools(server, fineractClient);
  registerCollectionsReportsSmsTools(server, fineractClient);
  registerDiagnosticsTools(server, fineractClient);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.stderr.write(`${SERVER_NAME} v${SERVER_VERSION} running on stdio\n`);
  process.stderr.write(`Connected to: ${process.env.FINERACT_BASE_URL ?? 'https://localhost/fineract-provider/api/v1'}\n`);
  process.stderr.write(`Tenant: ${process.env.FINERACT_TENANT_ID ?? 'default'}\n`);
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${String(err)}\n`);
  process.exit(1);
});
