import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, isDemoMode, readDemoBoundedJson } from '@/lib/demo-mode';
import { MCP_TOOL_CATALOG, McpToolError, executeMcpTool } from '@/lib/mcp-tools';

export const dynamic = 'force-dynamic';

interface JsonRpcRequest {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
}

function rpcOk(id: string | number | null | undefined, result: unknown) {
    return NextResponse.json({
        jsonrpc: '2.0',
        id: id ?? null,
        result,
    });
}

function rpcErr(id: string | number | null | undefined, code: number, message: string, status: number = 200) {
    return NextResponse.json(
        {
            jsonrpc: '2.0',
            id: id ?? null,
            error: { code, message },
        },
        { status }
    );
}

/**
 * Streamable HTTP JSON-RPC 2.0 endpoint for ascend-mcp 2.0.
 * - API keys are automatically disabled in DEMO_MODE by requireAuth.
 * - Per-tool READ vs WRITE enforcement happens inside executeMcpTool (-32003 Forbidden).
 */
export async function POST(request: Request) {
    const authResult = await requireAuth(request, {
        allowedRoles: ['ADMIN', 'EDITOR', 'VIEWER'],
        allowApiKey: true,
        requiredApiKeyScope: 'READ',
    });
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'mcp-rpc', 60, 60_000);
    if (rateLimited) return rateLimited;

    const bounded = await readDemoBoundedJson<JsonRpcRequest>(request, DEMO_MAX_BODY_BYTES);
    if (!bounded.ok) {
        return rpcErr(null, -32700, 'Parse error', 400);
    }

    const req = bounded.data;
    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
        return rpcErr(req?.id, -32600, 'Invalid JSON-RPC 2.0 request', 400);
    }

    const id = req.id ?? null;

    if (req.method === 'initialize') {
        return rpcOk(id, {
            protocolVersion: '2025-03-26',
            serverInfo: {
                name: 'ascend-mcp',
                version: '2.0.0',
            },
            capabilities: {
                tools: { listChanged: false },
            },
            demoMode: isDemoMode(),
        });
    }

    if (req.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
    }

    if (req.method === 'tools/list') {
        return rpcOk(id, {
            tools: MCP_TOOL_CATALOG.map((t) => ({
                name: t.name,
                description: `[${t.scope}] ${t.description}`,
                inputSchema: t.inputSchema,
            })),
        });
    }

    if (req.method === 'tools/call') {
        const params = req.params && typeof req.params === 'object' ? req.params : {};
        const toolName = typeof params.name === 'string' ? params.name.trim() : '';
        const toolArgs =
            params.arguments && typeof params.arguments === 'object'
                ? (params.arguments as Record<string, unknown>)
                : {};
        if (!toolName) {
            return rpcErr(id, -32602, 'Missing tool name in params.name');
        }

        try {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
            const result = await executeMcpTool(toolName, toolArgs, {
                auth: authResult.auth,
                scope,
                prismaClient: prisma,
                onPortfolioMutated: () => invalidatePortfolioMutationCaches(),
            });
            return rpcOk(id, {
                content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                structuredContent: result,
                isError: false,
            });
        } catch (err) {
            if (err instanceof McpToolError) {
                return rpcErr(id, err.code, err.message);
            }
            console.error(`MCP tool '${toolName}' error:`, err);
            return rpcErr(id, -32603, 'Internal tool execution error.');
        }
    }

    return rpcErr(id, -32601, `Method not found: ${req.method}`);
}
