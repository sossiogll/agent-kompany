// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	maxExtraNames     = 20
	maxExtraNameBytes = 128
)

// checkResult is the one document that check writes to stdout.
type checkResult struct {
	Schema    int      `json:"schema"`
	Outcome   string   `json:"outcome"`
	Missing   []string `json:"missing"`
	Different []string `json:"different"`
	// Extra names what the server offers beyond the approved tools, which nobody can call: it is
	// only reported, and cut short because the server alone decides how much of it there is.
	Extra      []string `json:"extra"`
	ExtraCount int      `json:"extra_count"`
	// Detail is as in result.
	Detail string `json:"detail"`
}

func checkFailure(outcome, detail string) checkResult {
	return checkResult{
		Schema: schemaVersion, Outcome: outcome, Missing: []string{}, Different: []string{}, Extra: []string{},
		Detail: capDetail(detail),
	}
}

// check starts the server and compares what it offers with every approved tool, without calling
// any. Every failure becomes an outcome.
func check(ctx context.Context, requestPath string) checkResult {
	var r checkRequest
	if err := loadRequest(requestPath, &r); err != nil {
		return checkFailure(outcomeInvalidRequest, err.Error())
	}
	approved := map[string]bool{}
	for _, t := range r.Tools {
		approved[t.Name] = true
	}
	offered := map[string]*mcp.Tool{}
	extra := map[string]bool{}
	outcome, detail := withServer(ctx, &r.launch, outcomeExtensionTimeout, func(ctx context.Context, session *mcp.ClientSession) step {
		return eachTool(ctx, session, func(t *mcp.Tool) {
			switch {
			case !approved[t.Name]:
				extra[t.Name] = true
			case offered[t.Name] == nil:
				offered[t.Name] = t
			}
		})
	})
	if outcome != "" {
		return checkFailure(outcome, detail)
	}
	return judge(r.Tools, offered, extra)
}

// judge turns what the server offered into the answer.
func judge(approved []toolDefinition, offered map[string]*mcp.Tool, extra map[string]bool) checkResult {
	out := checkFailure(outcomeOK, "")
	var diffs []string
	for _, a := range approved {
		tool := offered[a.Name]
		diff := compare(&a, tool)
		switch {
		case diff == "":
			continue
		case tool == nil:
			out.Missing = append(out.Missing, a.Name)
		default:
			out.Different = append(out.Different, a.Name)
			diff = fmt.Sprintf("tool %q: %s", a.Name, diff)
		}
		diffs = append(diffs, diff)
	}
	if len(diffs) > 0 {
		out.Outcome = outcomeExtensionChanged
		out.Detail = capDetail(strings.Join(diffs, "; "))
	}
	slices.Sort(out.Missing)
	slices.Sort(out.Different)
	out.ExtraCount = len(extra)
	names := slices.Sorted(maps.Keys(extra))
	for _, name := range names[:min(len(names), maxExtraNames)] {
		out.Extra = append(out.Extra, cut(name, maxExtraNameBytes))
	}
	return out
}
