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

// step is what went wrong with the server: the part of the conversation that failed and why.
// The zero value means that nothing did.
type step struct {
	name string
	err  error
}

// withServer starts the server, opens the MCP session and lets use talk to it, all within the
// request's time limit; the server and everything it started are gone when it returns. It gives
// the outcome and the detail of a failure, or two empty strings; timedOut is the outcome of a
// command whose time ran out.
func withServer(ctx context.Context, l *launch, timedOut string, use func(context.Context, *mcp.ClientSession) step) (string, string) {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(l.TimeoutSeconds)*time.Second)
	defer cancel()

	p, err := startProcess(ctx, l)
	if err != nil {
		return outcomeExtensionFailed, "prepare server: " + err.Error()
	}
	defer p.release()

	failed := func(s step) (string, string) {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return timedOut, s.name + ": time limit reached"
		}
		return outcomeExtensionFailed, describeFailure(s.name, s.err, p.stderr)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "kompany-bridge", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.CommandTransport{Command: p.cmd}, nil)
	if err != nil {
		return failed(step{"start server", err})
	}
	// The group dies before the session closes: a server that ignores the closing of its stdin
	// would otherwise cost the SDK's grace period on every run.
	defer func() {
		_ = p.kill()
		_ = session.Close()
	}()

	if s := use(ctx, session); s.err != nil {
		return failed(s)
	}
	return "", ""
}

// eachTool reads every page of tools/list, so that a server cannot hide behind a limit the
// bridge does not enforce, and gives every tool to visit in the order the server lists them.
func eachTool(ctx context.Context, session *mcp.ClientSession, visit func(*mcp.Tool)) step {
	failed := func(err error) step { return step{"list tools", err} }
	total := 0
	cursor := ""
	for page := 0; ; page++ {
		if page == maxToolPages {
			return failed(fmt.Errorf("more than %d pages of tools", maxToolPages))
		}
		res, err := session.ListTools(ctx, &mcp.ListToolsParams{Cursor: cursor})
		if err != nil {
			return failed(err)
		}
		total += len(res.Tools)
		if total > maxTools {
			return failed(fmt.Errorf("more than %d tools", maxTools))
		}
		for _, t := range res.Tools {
			visit(t)
		}
		if res.NextCursor == "" {
			return step{}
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
