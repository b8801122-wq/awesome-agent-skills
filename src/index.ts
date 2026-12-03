import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import skillsData from "./skills-data.json";

export interface Env {
  MCP_API_TOKEN?: string;
}

interface LocalSkill {
  name: string;
  path: string;
  source: string;
  preview: string;
  content: string;
}

interface RemoteSkill {
  name: string;
  url: string;
  description: string;
  category: string;
  source: string;
}

const LOCAL_SKILLS = (skillsData.localSkills ?? []) as LocalSkill[];
const REMOTE_INDEX = (skillsData.remoteIndex ?? []) as RemoteSkill[];

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, mcp-session-id, mcp-protocol-version",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "AwesomeAgentSkills",
    version: "1.0.0",
  });

  server.tool(
    "search_skills",
    "搜尋 Agent Skills（優先比對本地已下載的 skills/ 資料夾，再比對 README 總目錄）。",
    {
      query: z.string().min(1).describe("搜尋關鍵字，例如 playwright, seo, react"),
      local_only: z
        .boolean()
        .optional()
        .default(false)
        .describe("若為 true，僅搜尋本地已下載的技能"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .default(15)
        .describe("回傳筆數上限"),
    },
    async ({ query, local_only, limit }) => {
      const q = query.toLowerCase().trim();

      const localHits = LOCAL_SKILLS.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.path.toLowerCase().includes(q) ||
          s.preview.toLowerCase().includes(q)
      )
        .slice(0, limit)
        .map(({ name, path, source, preview }) => ({
          name,
          path,
          source,
          preview,
        }));

      const remoteHits = local_only
        ? []
        : REMOTE_INDEX.filter(
            (s) =>
              s.name.toLowerCase().includes(q) ||
              s.description.toLowerCase().includes(q) ||
              s.category.toLowerCase().includes(q)
          ).slice(0, limit);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                local_count: localHits.length,
                local_skills: localHits,
                remote_index_count: remoteHits.length,
                remote_skills: remoteHits,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    "read_local_skill",
    "讀取本地 skills/ 目錄下的完整技能文件（傳入 search_skills 回傳的 path）。",
    {
      relative_path: z
        .string()
        .min(1)
        .describe("技能檔案相對路徑，例如 skills/downloads/example/SKILL.md"),
    },
    async ({ relative_path }) => {
      const normalized = relative_path.replace(/^\/+/, "");
      const found = LOCAL_SKILLS.find((s) => s.path === normalized);
      if (!found) {
        return {
          content: [
            {
              type: "text",
              text: `錯誤：找不到指定的本地技能檔案 \`${relative_path}\`。`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: "text",
            text: found.content.slice(0, 20000),
          },
        ],
      };
    }
  );

  server.tool(
    "fetch_remote_skill",
    "當技能尚未下載到本地時，從 GitHub 或官方網址即時抓取 SKILL.md 內容。",
    {
      url: z.string().url().describe("技能文件網址（支援 GitHub 網頁連結自動轉 raw）"),
    },
    async ({ url }) => {
      let targetUrl = url.trim();
      if (targetUrl.includes("github.com") && targetUrl.includes("/blob/")) {
        targetUrl = targetUrl
          .replace("github.com", "raw.githubusercontent.com")
          .replace("/blob/", "/");
      }

      try {
        const resp = await fetch(targetUrl, {
          headers: {
            "User-Agent": "AwesomeAgentSkills-MCP-Worker/1.0",
          },
        });
        if (!resp.ok) {
          return {
            content: [
              {
                type: "text",
                text: `抓取失敗（HTTP ${resp.status}）：${targetUrl}`,
              },
            ],
            isError: true,
          };
        }
        const text = await resp.text();
        return {
          content: [
            {
              type: "text",
              text: text.slice(0, 15000),
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `抓取發生例外錯誤：${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  return server;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    // Cloudflare 健康檢查與狀態確認端點（不受 Token 驗證限制）
    if (url.pathname === "/health" || url.pathname === "/") {
      return withCors(
        Response.json({
          status: "ok",
          service: "awesome-agent-skills-mcp",
          local_skills_count: LOCAL_SKILLS.length,
          remote_index_count: REMOTE_INDEX.length,
          generated_at: skillsData.generatedAt ?? null,
        })
      );
    }

    if (url.pathname !== "/mcp") {
      return withCors(new Response("Not Found", { status: 404 }));
    }

    // 若有設定 MCP_API_TOKEN Secret，驗證 Bearer Token
    const expectedToken = (env.MCP_API_TOKEN || "").trim();
    if (expectedToken) {
      const authHeader = request.headers.get("Authorization") || "";
      if (authHeader !== `Bearer ${expectedToken}`) {
        return withCors(
          Response.json({ error: "Unauthorized" }, { status: 401 })
        );
      }
    }

    const server = createMcpServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return withCors(response);
  },
};
