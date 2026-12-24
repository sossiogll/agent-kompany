// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"encoding/json"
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
	if mode == "garbage" {
		fmt.Println("this is not the protocol")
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
		onList(server, func(context.Context) (mcp.Result, error) {
			return &mcp.ListToolsResult{Tools: []*mcp.Tool{}, NextCursor: "more"}, nil
		})
	case "listing":
		// The list is the test's own, duplicates and all, which AddTool could not register.
		var tools []*mcp.Tool
		if err := json.Unmarshal([]byte(os.Getenv("FAKE_TOOLS")), &tools); err != nil {
			fmt.Fprintln(os.Stderr, "fake:", err)
			os.Exit(2)
		}
		onList(server, func(context.Context) (mcp.Result, error) { return &mcp.ListToolsResult{Tools: tools}, nil })
	case "slow-list":
		onList(server, func(ctx context.Context) (mcp.Result, error) {
			if err := startChild(); err != nil {
				return nil, err
			}
			hang(ctx)
			return nil, ctx.Err()
		})
	case "exit-on-list":
		onList(server, func(context.Context) (mcp.Result, error) {
			fmt.Fprintln(os.Stderr, "fake: giving up while listing")
			os.Exit(3)
			return nil, nil
		})
	case "many":
		for i := 0; i <= maxTools; i++ {
			server.AddTool(&mcp.Tool{Name: fmt.Sprintf("t%05d", i), InputSchema: fakeSchema()}, text("other"))
		}
	}
	server.AddTool(&mcp.Tool{Name: fakeToolName, Description: fakeToolDesc, InputSchema: fakeSchema()}, fakeHandler(mode))
	// The marker is how a test knows that a tool was really called, whichever it was.
	on(server, "tools/call", func(ctx context.Context, next func() (mcp.Result, error)) (mcp.Result, error) {
		if path := os.Getenv("FAKE_MARKER"); path != "" {
			_ = os.WriteFile(path, []byte("called"), 0o644)
		}
		return next()
	})
	if err := server.Run(context.Background(), &mcp.StdioTransport{}); err != nil {
		fmt.Fprintln(os.Stderr, "fake:", err)
	}
	os.Exit(0)
}

// on wraps the server's answer to one method.
func on(server *mcp.Server, method string, answer func(context.Context, func() (mcp.Result, error)) (mcp.Result, error)) {
	server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, got string, req mcp.Request) (mcp.Result, error) {
			call := func() (mcp.Result, error) { return next(ctx, got, req) }
			if got != method {
				return call()
			}
			return answer(ctx, call)
		}
	})
}

// onList replaces the server's answer to tools/list.
func onList(server *mcp.Server, answer func(context.Context) (mcp.Result, error)) {
	on(server, "tools/list", func(ctx context.Context, _ func() (mcp.Result, error)) (mcp.Result, error) { return answer(ctx) })
}

// startChild leaves a second process behind the server, for the tests that look for survivors.
func startChild() error {
	child := exec.Command(os.Args[0])
	child.Env = append(os.Environ(), "FAKE_MODE=sleeper", "FAKE_PIDFILE="+os.Getenv("FAKE_PIDFILE")+".child")
	return child.Start()
}

func hang(ctx context.Context) {
	select {
	case <-ctx.Done():
	case <-time.After(time.Hour):
	}
}

func text(s string) mcp.ToolHandler {
	return func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: s}}}, nil
	}
}

func fakeHandler(mode string) mcp.ToolHandler {
	return func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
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
			if err := startChild(); err != nil {
				return nil, err
			}
			hang(ctx)
		}
		return res, nil
	}
}
