// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The fake MCP server is this very test binary, started again with FAKE_MODE set: the bridge
// then starts it the way it starts any extension's server, as a separate process.

const (
	fakeToolName = "echo"
	fakeToolDesc = "Echoes its input."
)

func fakeSchema() map[string]any {
	return map[string]any{
		"type":       "object",
		"properties": map[string]any{"a": map[string]any{"type": "string"}, "b": map[string]any{"type": "number", "minimum": 1.5}},
	}
}

func runFake(mode string) {
	if path := os.Getenv("FAKE_PIDFILE"); path != "" {
		_ = os.WriteFile(path, []byte(strconv.Itoa(os.Getpid())), 0o644)
	}
	if mode == "sleeper" {
		time.Sleep(time.Hour)
		return
	}
	if mode == "exit" {
		fmt.Fprintln(os.Stderr, "fake: giving up before any answer")
		os.Exit(3)
	}

	opts := &mcp.ServerOptions{}
	if mode == "pages" {
		opts.PageSize = 1
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "fake", Version: "1"}, opts)
	switch mode {
	case "pages":
		for _, name := range []string{"a1", "a2", "a3"} {
			server.AddTool(&mcp.Tool{Name: name, InputSchema: fakeSchema()}, text("other"))
		}
	case "endless":
		// Pages that never end and never list a tool: only the page limit can stop the reading.
		server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
			return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
				if method == "tools/list" {
					return &mcp.ListToolsResult{Tools: []*mcp.Tool{}, NextCursor: "more"}, nil
				}
				return next(ctx, method, req)
			}
		})
	case "many":
		for i := 0; i <= maxTools; i++ {
			server.AddTool(&mcp.Tool{Name: fmt.Sprintf("t%05d", i), InputSchema: fakeSchema()}, text("other"))
		}
	}
	server.AddTool(&mcp.Tool{Name: fakeToolName, Description: fakeToolDesc, InputSchema: fakeSchema()}, fakeHandler(mode))
	if err := server.Run(context.Background(), &mcp.StdioTransport{}); err != nil {
		fmt.Fprintln(os.Stderr, "fake:", err)
	}
	os.Exit(0)
}

func text(s string) mcp.ToolHandler {
	return func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: s}}}, nil
	}
}

func fakeHandler(mode string) mcp.ToolHandler {
	return func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		// The marker is how a test knows the tool was really called.
		if path := os.Getenv("FAKE_MARKER"); path != "" {
			_ = os.WriteFile(path, []byte("called"), 0o644)
		}
		image := &mcp.ImageContent{Data: []byte("png"), MIMEType: "image/png"}
		res := &mcp.CallToolResult{}
		switch mode {
		case "text", "pages", "endless", "many":
			res.Content = []mcp.Content{&mcp.TextContent{Text: "hello"}}
		case "multi":
			res.Content = []mcp.Content{&mcp.TextContent{Text: "one"}, &mcp.TextContent{Text: "two"}, &mcp.TextContent{Text: "three"}}
		case "resource":
			res.Content = []mcp.Content{&mcp.EmbeddedResource{Resource: &mcp.ResourceContents{URI: "file:///r", Text: "from a resource"}}}
		case "mixed":
			res.Content = []mcp.Content{&mcp.TextContent{Text: "caption"}, image}
		case "image":
			res.Content = []mcp.Content{image}
		case "blob":
			res.Content = []mcp.Content{&mcp.EmbeddedResource{Resource: &mcp.ResourceContents{URI: "file:///b", Blob: []byte("bin")}}}
		case "empty":
		case "error":
			res.IsError = true
			res.Content = []mcp.Content{&mcp.TextContent{Text: "boom"}}
		case "big":
			res.Content = []mcp.Content{&mcp.TextContent{Text: strings.Repeat("BIGTEXT-", 200)}}
		case "env":
			res.Content = []mcp.Content{&mcp.TextContent{Text: "FAKE_ECHO=" + os.Getenv("FAKE_ECHO") + ";ONLY_BRIDGE=" + os.Getenv("ONLY_BRIDGE")}}
		case "whoami":
			home := os.Getenv("HOME")
			wd, _ := os.Getwd()
			groups, _ := syscall.Getgroups()
			writable := os.WriteFile(home+"/probe", []byte("x"), 0o600) == nil
			res.Content = []mcp.Content{&mcp.TextContent{Text: fmt.Sprintf("uid=%d gid=%d groups=%d home_writable=%t cwd_is_home=%t",
				os.Getuid(), os.Getgid(), len(groups), writable, wd == home)}}
		case "slow":
			child := exec.Command(os.Args[0])
			child.Env = append(os.Environ(), "FAKE_MODE=sleeper", "FAKE_PIDFILE="+os.Getenv("FAKE_PIDFILE")+".child")
			if err := child.Start(); err != nil {
				return nil, err
			}
			select {
			case <-ctx.Done():
			case <-time.After(time.Hour):
			}
		}
		return res, nil
	}
}
