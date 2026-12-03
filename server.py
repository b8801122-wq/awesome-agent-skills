import os
import re
import httpx
from pathlib import Path
from starlette.requests import Request
from starlette.responses import JSONResponse
from fastmcp import FastMCP
from fastmcp.server.auth.providers.jwt import StaticTokenVerifier

# 若 Render 環境變數有設定 MCP_API_TOKEN，則自動啟用 Bearer Token 驗證
api_token = os.environ.get("MCP_API_TOKEN", "").strip()
auth_provider = None
if api_token:
    auth_provider = StaticTokenVerifier(
        tokens={
            api_token: {
                "client_id": "gemini-connector",
                "scopes": ["read:skills"],
            }
        }
    )

mcp = FastMCP(
    "AwesomeAgentSkills",
    auth=auth_provider,
    stateless_http=True,
    json_response=True,
)

BASE_DIR = Path(__file__).parent
SKILLS_DIR = BASE_DIR / "skills"
README_PATH = BASE_DIR / "README.md"


@mcp.custom_route("/health", methods=["GET"])
async def health_check(request: Request) -> JSONResponse:
    """Render 健康檢查專用路由"""
    return JSONResponse({"status": "ok", "service": "awesome-agent-skills-mcp"})


def scan_local_skills() -> list[dict]:
    """掃描 skills/ 目錄下所有已下載的 Markdown 技能檔"""
    local_skills = []
    if not SKILLS_DIR.exists():
        return local_skills

    for md_file in SKILLS_DIR.rglob("*.md"):
        rel_path = md_file.relative_to(BASE_DIR).as_posix()
        try:
            lines = md_file.read_text(encoding="utf-8", errors="ignore").splitlines()
            preview = " ".join(line.strip() for line in lines[:10] if line.strip())[:200]
        except Exception:
            preview = ""

        local_skills.append({
            "name": md_file.parent.name if md_file.name.upper() == "SKILL.MD" else md_file.stem,
            "path": rel_path,
            "source": "local",
            "preview": preview,
        })
    return local_skills


def parse_readme_index() -> list[dict]:
    """解析 README.md 中的外部技能索引"""
    if not README_PATH.exists():
        return []

    content = README_PATH.read_text(encoding="utf-8", errors="ignore")
    skills = []
    current_category = "General"
    cat_re = re.compile(r"<h3[^>]*>(.*?)</h3>", re.IGNORECASE)
    skill_re = re.compile(r"^\s*-\s*\*\*\[([^\]]+)\]\(([^)]+)\)\*\*\s*[-–:]?\s*(.*)$")

    for line in content.splitlines():
        if m := cat_re.search(line):
            current_category = m.group(1).strip()
        elif m := skill_re.match(line):
            skills.append({
                "name": m.group(1).strip(),
                "url": m.group(2).strip(),
                "description": m.group(3).strip(),
                "category": current_category,
                "source": "remote_index",
            })
    return skills


LOCAL_SKILLS = scan_local_skills()
REMOTE_INDEX = parse_readme_index()


@mcp.tool()
def search_skills(query: str, local_only: bool = False, limit: int = 15) -> dict:
    """
    搜尋 Agent Skills（優先比對本地已下載的 skills/ 資料夾，再比對 README 總目錄）。
    """
    q = query.lower().strip()
    local_hits = [
        s for s in LOCAL_SKILLS
        if q in s["name"].lower() or q in s["path"].lower() or q in s["preview"].lower()
    ][:limit]

    remote_hits = []
    if not local_only:
        remote_hits = [
            s for s in REMOTE_INDEX
            if q in s["name"].lower() or q in s["description"].lower() or q in s["category"].lower()
        ][:limit]

    return {
        "local_count": len(local_hits),
        "local_skills": local_hits,
        "remote_index_count": len(remote_hits),
        "remote_skills": remote_hits,
    }


@mcp.tool()
def read_local_skill(relative_path: str) -> str:
    """讀取本地 skills/ 目錄下的完整技能文件（傳入 search_skills 回傳的 path）。"""
    target = (BASE_DIR / relative_path).resolve()
    if not str(target).startswith(str(SKILLS_DIR.resolve())) or not target.is_file():
        return f"錯誤：找不到指定的本地技能檔案 `{relative_path}`。"
    return target.read_text(encoding="utf-8", errors="ignore")[:20000]


@mcp.tool()
async def fetch_remote_skill(url: str) -> str:
    """當技能尚未下載到本地時，從 GitHub 或官方網址即時抓取 SKILL.md 內容。"""
    target_url = url.strip()
    if "github.com" in target_url and "/blob/" in target_url:
        target_url = target_url.replace("github.com", "raw.githubusercontent.com").replace("/blob/", "/")

    async with httpx.AsyncClient(follow_redirects=True, timeout=15.0) as client:
        resp = await client.get(target_url)
        resp.raise_for_status()
        return resp.text[:15000]


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    mcp.run(transport="streamable-http", host="0.0.0.0", port=port)
