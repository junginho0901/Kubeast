"""The MCP switches and path, without the mcp SDK: main.py decides from these
whether to import app.mcp_server at all, so a service with MCP_ENABLED off
never loads the SDK (about 56 MB at idle)."""
import os

MCP_PATH = "/api/v1/ai/mcp"


def mcp_enabled() -> bool:
    return os.getenv("MCP_ENABLED", "false").strip().lower() == "true"


PROTECTED_RESOURCE_WELL_KNOWN = "/.well-known/oauth-protected-resource"


def mcp_oauth_issuer() -> str:
    """The authorization server's address (chart mcp.oauth.enabled with mcp.issuer) while MCP and its OAuth sign-in are
    both on, else "": an install without OAuth sends no metadata and no resource_metadata in its 401."""
    if not mcp_enabled() or os.getenv("MCP_OAUTH_ENABLED", "false").strip().lower() != "true":
        return ""
    return os.getenv("MCP_OAUTH_ISSUER", "").strip().rstrip("/")


def resource_metadata_url(issuer: str) -> str:
    """Where a client reads this resource's metadata (RFC 9728, the path of the MCP address added after the well-known
    part), the address its 401 names."""
    return f"{issuer}{PROTECTED_RESOURCE_WELL_KNOWN}{MCP_PATH}"


def protected_resource_metadata(issuer: str) -> dict:
    """RFC 9728 document: the MCP address, the one authorization server, bearer in the header only."""
    return {
        "resource": f"{issuer}{MCP_PATH}",
        "authorization_servers": [issuer],
        "bearer_methods_supported": ["header"],
        "scopes_supported": ["mcp:read", "mcp:write"] if mcp_write_tools_enabled() else ["mcp:read"],
        "resource_name": "Kubeast MCP",
    }


def mcp_write_tools_enabled() -> bool:
    """MCP_WRITE_TOOLS (chart mcp.writeTools, default off): offer the chat's write
    tools and request_access to keys whose ceiling is Write."""
    return os.getenv("MCP_WRITE_TOOLS", "false").strip().lower() == "true"
