# GitHub's own MCP server as an extension: its image, the bridge, and a user that is not root.
#   docker build --build-context bridge=docker-image://<image of bridge/> cluster/github
FROM ghcr.io/github/github-mcp-server:v2.4.2@sha256:ee8e77d5aef64020a222d95900fc91064259dfd683b71db315c79a618d8eec97
COPY --from=bridge /kompany-bridge /kompany/bridge
# The image of GitHub runs as root, which in a sandbox of kagent cannot become anybody else: the bridge would refuse.
USER 65534:65534
