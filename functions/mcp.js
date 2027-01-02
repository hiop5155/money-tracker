// Remote MCP endpoint: POST /mcp (Streamable HTTP, stateless).
// Implementation lives in cf-api/mcp.js so Pages does not expose helpers.
import { handleMcpRequest } from '../cf-api/mcp.js';

export const onRequest = ({ request, env, waitUntil }) => handleMcpRequest(request, env, { waitUntil });
