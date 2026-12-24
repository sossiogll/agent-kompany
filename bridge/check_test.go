// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// approved is the definition of a tool as the core writes it, equal to the fake's echo except for its name.
func approved(name string) map[string]any {
	return map[string]any{"name": name, "description": fakeToolDesc, "input_schema": fakeSchema()}
}

// offered is a tool as the fake lists it in "listing" mode.
func offered(name string) map[string]any {
	return map[string]any{"name": name, "description": fakeToolDesc, "inputSchema": fakeSchema()}
}

func newCheck(t *testing.T, mode string, tools ...map[string]any) *fakeRequest {
	t.Helper()
	r := newRequest(t, mode)
	delete(r.doc, "tool")
	delete(r.doc, "arguments")
	delete(r.doc, "max_response_bytes")
	if len(tools) == 0 {
		tools = []map[string]any{approved(fakeToolName)}
	}
	r.doc["tools"] = tools
	return r
}

func (r *fakeRequest) lists(t *testing.T, tools ...map[string]any) {
	t.Helper()
	data, err := json.Marshal(tools)
	if err != nil {
		t.Fatal(err)
	}
	r.doc["env"].(map[string]string)["FAKE_TOOLS"] = string(data)
}

func (r *fakeRequest) started() bool {
	_, err := os.Stat(filepath.Join(r.pidDir, "pid"))
	return err == nil
}

func runCheck(t *testing.T, data []byte) checkResult {
	t.Helper()
	var res checkResult
	if code := runBridge(t, "check", data, &res); code != 0 {
		t.Fatalf("exit code %d, want 0 (result %+v)", code, res)
	}
	if res.Schema != 1 || res.Missing == nil || res.Different == nil || res.Extra == nil {
		t.Fatalf("malformed result: %+v", res)
	}
	return res
}

// check runs the request and requires that no tool was called.
func (r *fakeRequest) check(t *testing.T) checkResult {
	t.Helper()
	data, err := json.Marshal(r.doc)
	if err != nil {
		t.Fatal(err)
	}
	res := runCheck(t, data)
	if r.called() {
		t.Fatal("a tool was called by a check")
	}
	return res
}

func expectCheck(t *testing.T, res checkResult, outcome string, missing, different, extra []string, extraCount int) {
	t.Helper()
	if res.Outcome != outcome {
		t.Fatalf("outcome %q, want %q (detail %q)", res.Outcome, outcome, res.Detail)
	}
	if !slices.Equal(res.Missing, missing) || !slices.Equal(res.Different, different) {
		t.Fatalf("missing %q different %q, want %q and %q", res.Missing, res.Different, missing, different)
	}
	if !slices.Equal(res.Extra, extra) || res.ExtraCount != extraCount {
		t.Fatalf("extra %q (%d), want %q (%d)", res.Extra, res.ExtraCount, extra, extraCount)
	}
}

func TestCheckOfTheApprovedTools(t *testing.T) {
	res := newCheck(t, "text").check(t)
	expectCheck(t, res, "ok", nil, nil, nil, 0)
	if res.Detail != "" {
		t.Fatalf("detail %q, want empty", res.Detail)
	}
}

func TestCheckFindsWhatChanged(t *testing.T) {
	otherDescription := func(name string) map[string]any {
		tool := approved(name)
		tool["description"] = "Something else."
		return tool
	}
	otherSchema := func(name string) map[string]any {
		tool := approved(name)
		tool["input_schema"] = map[string]any{"type": "object"}
		return tool
	}
	cases := map[string]struct {
		approved  []map[string]any
		missing   []string
		different []string
		extra     []string // of echo and b, which the server lists, those the case does not approve
	}{
		"missing tool": {[]map[string]any{approved(fakeToolName), approved("gone")}, []string{"gone"}, nil, []string{"b"}},
		"description":  {[]map[string]any{otherDescription(fakeToolName)}, nil, []string{fakeToolName}, []string{"b"}},
		"schema":       {[]map[string]any{otherSchema(fakeToolName)}, nil, []string{fakeToolName}, []string{"b"}},
		"both at once": {
			[]map[string]any{approved("z-gone"), otherSchema(fakeToolName), approved("a-gone"), otherDescription("b")},
			[]string{"a-gone", "z-gone"}, []string{"b", fakeToolName}, nil,
		},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			r := newCheck(t, "listing", c.approved...)
			r.lists(t, offered(fakeToolName), offered("b"))
			res := r.check(t)
			expectCheck(t, res, "extension_changed", c.missing, c.different, c.extra, len(c.extra))
			for _, name := range append(c.missing, c.different...) {
				if !strings.Contains(res.Detail, fmt.Sprintf("%q", name)) {
					t.Fatalf("detail does not name %q: %q", name, res.Detail)
				}
			}
		})
	}
}

func TestCheckReadsEveryPage(t *testing.T) {
	res := newCheck(t, "pages").check(t)
	expectCheck(t, res, "ok", nil, nil, []string{"a1", "a2", "a3"}, 3)
}

func TestCheckCountsTheFirstOfTwoToolsWithOneName(t *testing.T) {
	second := offered(fakeToolName)
	second["description"] = "Something else."
	r := newCheck(t, "listing")
	r.lists(t, offered(fakeToolName), second)
	expectCheck(t, r.check(t), "ok", nil, nil, nil, 0)
	r.lists(t, second, offered(fakeToolName))
	expectCheck(t, r.check(t), "extension_changed", nil, []string{fakeToolName}, nil, 0)
}

func TestCheckReportsAtMostTwentyExtraNames(t *testing.T) {
	tools := []map[string]any{offered(fakeToolName), offered("x00")}
	var want []string
	for i := 24; i >= 0; i-- {
		tools = append(tools, offered(fmt.Sprintf("x%02d", i)))
	}
	for i := range maxExtraNames {
		want = append(want, fmt.Sprintf("x%02d", i))
	}
	r := newCheck(t, "listing")
	r.lists(t, tools...)
	expectCheck(t, r.check(t), "ok", nil, nil, want, 25)
}

func TestCheckCutsLongExtraNames(t *testing.T) {
	whole := strings.Repeat("a", 128)
	split := strings.Repeat("b", 127) + "é and more" // the second byte of é is the 129th
	r := newCheck(t, "listing")
	r.lists(t, offered(fakeToolName), offered(split), offered(whole+"tail"))
	expectCheck(t, r.check(t), "ok", nil, nil, []string{whole, strings.Repeat("b", 127)}, 2)
}

func TestCheckOfAServerThatFails(t *testing.T) {
	cases := map[string]string{
		"exit":         "giving up before any answer",
		"exit-on-list": "giving up while listing",
		"garbage":      "start server",
		"endless":      "pages of tools",
		"many":         "more than 10000 tools",
		"no command":   "start server",
	}
	for mode, detail := range cases {
		t.Run(mode, func(t *testing.T) {
			r := newCheck(t, mode)
			if mode == "no command" {
				r.doc["command"] = []string{"/nonexistent/server"}
			}
			res := r.check(t)
			expectCheck(t, res, "extension_failed", nil, nil, nil, 0)
			if !strings.Contains(res.Detail, detail) {
				t.Fatalf("detail %q, want it to contain %q", res.Detail, detail)
			}
		})
	}
}

func TestCheckOfASlowServerTimesOutAndLeavesNoProcess(t *testing.T) {
	r := newCheck(t, "slow-list")
	r.doc["timeout_seconds"] = 1
	start := time.Now()
	res := r.check(t)
	elapsed := time.Since(start)
	expectCheck(t, res, "extension_timeout", nil, nil, nil, 0)
	if elapsed > 2500*time.Millisecond {
		t.Fatalf("took %v for a 1 s limit", elapsed)
	}
	r.expectNoProcess(t)
}

func TestInvalidCheckRequests(t *testing.T) {
	valid := newCheck(t, "text")
	data, err := json.Marshal(valid.doc)
	if err != nil {
		t.Fatal(err)
	}
	with := func(key string, value any) []byte {
		doc := map[string]any{}
		_ = json.Unmarshal(data, &doc)
		if value == nil {
			delete(doc, key)
		} else {
			doc[key] = value
		}
		out, _ := json.Marshal(doc)
		return out
	}
	toolWith := func(key string, value any) []byte {
		tool := approved(fakeToolName)
		if value == nil {
			delete(tool, key)
		} else {
			tool[key] = value
		}
		return with("tools", []any{tool})
	}
	cases := map[string][]byte{
		"malformed":                []byte(`{"schema":`),
		"unknown field":            with("extra", true),
		"field of call":            with("arguments", map[string]any{}),
		"schema 2":                 with("schema", 2),
		"missing schema":           with("schema", nil),
		"empty command":            with("command", []string{}),
		"missing env":              with("env", nil),
		"zero timeout":             with("timeout_seconds", 0),
		"missing tools":            with("tools", nil),
		"no tools":                 with("tools", []any{}),
		"null tool":                with("tools", []any{nil}),
		"tool without name":        toolWith("name", nil),
		"tool without description": toolWith("description", nil),
		"tool without schema":      toolWith("input_schema", nil),
		"schema not an object":     toolWith("input_schema", []int{1}),
		"unknown field of a tool":  toolWith("extra", true),
		"name twice":               with("tools", []any{approved("a"), approved("a")}),
		"trailing data":            append(append([]byte{}, data...), []byte(` {}`)...),
		"over 1 MiB":               append(append([]byte{}, data...), bytes.Repeat([]byte(" "), 1<<20)...),
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			res := runCheck(t, body)
			expectCheck(t, res, "invalid_request", nil, nil, nil, 0)
			if valid.started() {
				t.Fatal("the server ran")
			}
		})
	}
	t.Run("missing file", func(t *testing.T) {
		var out bytes.Buffer
		if run([]string{"check", filepath.Join(t.TempDir(), "nope.json")}, &out, io.Discard) != 0 || !strings.Contains(out.String(), "invalid_request") {
			t.Fatalf("got %q", out.String())
		}
	})
	// The request every case above spoils is a good one, and running it does start the server.
	expectCheck(t, runCheck(t, data), "ok", nil, nil, nil, 0)
	if !valid.started() {
		t.Fatal("the server did not leave its pid")
	}
}
