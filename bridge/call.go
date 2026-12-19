// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	maxToolPages = 100
	maxTools     = 10000
)

// call runs the whole request: start the server, check the tool against the approved
// definition, call it, shape the answer. Every failure becomes an outcome.
func call(ctx context.Context, requestPath string) result {
	r, err := loadRequest(requestPath)
	if err != nil {
		return failure(outcomeInvalidRequest, err.Error())
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(r.TimeoutSeconds)*time.Second)
	defer cancel()

	p, err := startProcess(ctx, r)
	if err != nil {
		return failure(outcomeExtensionFailed, "prepare server: "+err.Error())
	}
	defer p.release()

	client := mcp.NewClient(&mcp.Implementation{Name: "kompany-bridge", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.CommandTransport{Command: p.cmd}, nil)
	if err != nil {
		return fail(ctx, "start server", err, p)
	}
	// The group dies before the session closes: a server that ignores the closing of its stdin
	// would otherwise cost the SDK's grace period on every call.
	defer func() {
		_ = p.kill()
		_ = session.Close()
	}()

	tool, err := findTool(ctx, session, r.Tool.Name)
	if err != nil {
		return fail(ctx, "list tools", err, p)
	}
	if diff := compare(r.Tool, tool); diff != "" {
		return failure(outcomeExtensionChanged, diff)
	}

	res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: r.Tool.Name, Arguments: r.Arguments})
	if err != nil {
		return fail(ctx, "call tool", err, p)
	}
	return shape(res, r.MaxResponseBytes)
}

func fail(ctx context.Context, step string, err error, p *process) result {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return failure(outcomeToolTimeout, step+": time limit reached")
	}
	return failure(outcomeExtensionFailed, describeFailure(step, err, p.stderr))
}

// findTool reads every page of tools/list, so that a server cannot hide behind a limit the
// bridge does not enforce, and returns the first tool with the given name or nil.
func findTool(ctx context.Context, session *mcp.ClientSession, name string) (*mcp.Tool, error) {
	var found *mcp.Tool
	total := 0
	cursor := ""
	for page := 0; ; page++ {
		if page == maxToolPages {
			return nil, fmt.Errorf("more than %d pages of tools", maxToolPages)
		}
		res, err := session.ListTools(ctx, &mcp.ListToolsParams{Cursor: cursor})
		if err != nil {
			return nil, err
		}
		total += len(res.Tools)
		if total > maxTools {
			return nil, fmt.Errorf("more than %d tools", maxTools)
		}
		for _, t := range res.Tools {
			if found == nil && t.Name == name {
				found = t
			}
		}
		if res.NextCursor == "" {
			return found, nil
		}
		cursor = res.NextCursor
	}
}

// compare returns what differs between the approved definition and the server's, or "".
// Only description and input schema count: they are what the model reads.
func compare(approved *toolDefinition, tool *mcp.Tool) string {
	if tool == nil {
		return fmt.Sprintf("tool %q is not offered by the server", approved.Name)
	}
	if tool.Description != *approved.Description {
		return "description differs"
	}
	got, err := json.Marshal(tool.InputSchema)
	if err != nil {
		return "input_schema cannot be read"
	}
	if !sameJSON(approved.InputSchema, got) {
		return "input_schema differs"
	}
	return ""
}

// sameJSON compares two documents as values: the order of keys does not matter, and numbers are
// compared by value, because the SDK has already read the server's schema into float64s and
// `1.50` written by the core and `1.5` sent by the server are the same schema.
func sameJSON(a, b []byte) bool {
	var va, vb any
	errA := json.Unmarshal(a, &va)
	errB := json.Unmarshal(b, &vb)
	return errA == nil && errB == nil && reflect.DeepEqual(va, vb)
}

// shape turns the tool's answer into an outcome: texts and textual resources go to the model,
// anything else is counted and left out.
func shape(res *mcp.CallToolResult, maxBytes int) result {
	out := result{Schema: schemaVersion, Outcome: outcomeOK, Text: []string{}}
	size := 0
	for _, c := range res.Content {
		switch c := c.(type) {
		case *mcp.TextContent:
			out.Text = append(out.Text, c.Text)
			size += len(c.Text)
		case *mcp.EmbeddedResource:
			if c.Resource != nil && c.Resource.Blob == nil {
				out.Text = append(out.Text, c.Resource.Text)
				size += len(c.Resource.Text)
				continue
			}
			out.Omitted++
		default:
			out.Omitted++
		}
	}
	switch {
	case size > maxBytes:
		return failure(outcomeResponseTooLarge, fmt.Sprintf("response text is %d bytes, the limit is %d", size, maxBytes))
	case res.IsError:
		out.Outcome = outcomeToolFailed
	case out.Omitted > 0 && len(out.Text) == 0:
		out.Outcome = outcomeUnsupportedContent
	}
	return out
}
