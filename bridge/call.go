// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"fmt"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// call runs the whole request: start the server, check the tool against the approved
// definition, call it, shape the answer. Every failure becomes an outcome.
func call(ctx context.Context, requestPath string) result {
	var r request
	if err := loadRequest(requestPath, &r); err != nil {
		return failure(outcomeInvalidRequest, err.Error())
	}
	var out result
	outcome, detail := withServer(ctx, &r.launch, outcomeToolTimeout, func(ctx context.Context, session *mcp.ClientSession) step {
		var tool *mcp.Tool
		listed := eachTool(ctx, session, func(t *mcp.Tool) {
			if tool == nil && t.Name == r.Tool.Name {
				tool = t
			}
		})
		if listed.err != nil {
			return listed
		}
		if diff := compare(r.Tool, tool); diff != "" {
			out = failure(outcomeExtensionChanged, diff)
			return step{}
		}
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: r.Tool.Name, Arguments: r.Arguments})
		if err != nil {
			return step{"call tool", err}
		}
		out = shape(res, r.MaxResponseBytes)
		return step{}
	})
	if outcome != "" {
		return failure(outcome, detail)
	}
	return out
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
