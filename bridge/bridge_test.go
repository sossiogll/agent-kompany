// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

var (
	fakeBinary string // a copy of the test binary the unprivileged server user can execute
	fakeDir    string // a directory that user can write to
)

func TestMain(m *testing.M) {
	if mode := os.Getenv("FAKE_MODE"); mode != "" {
		runFake(mode)
		return
	}
	if path := os.Getenv("BRIDGE_REQUEST"); path != "" {
		os.Exit(run([]string{"call", path}, os.Stdout, os.Stderr))
	}
	code := func() int {
		dir, err := os.MkdirTemp("", "bridge-test-")
		if err != nil {
			return 1
		}
		defer os.RemoveAll(dir)
		// Directories made by MkdirTemp are private; the server may run as another user.
		if os.Chmod(dir, 0o755) != nil {
			return 1
		}
		self, err := os.Executable()
		if err != nil {
			return 1
		}
		data, err := os.ReadFile(self)
		if err != nil {
			return 1
		}
		fakeBinary = filepath.Join(dir, "fake")
		fakeDir = filepath.Join(dir, "shared")
		if os.WriteFile(fakeBinary, data, 0o755) != nil || os.Mkdir(fakeDir, 0o777) != nil || os.Chmod(fakeDir, 0o777) != nil {
			return 1
		}
		return m.Run()
	}()
	os.Exit(code)
}

// fakeRequest is a valid request for the fake server in the given mode.
type fakeRequest struct {
	doc    map[string]any
	marker string
	pidDir string
}

func newRequest(t *testing.T, mode string) *fakeRequest {
	t.Helper()
	dir, err := os.MkdirTemp(fakeDir, "run-")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o777); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	r := &fakeRequest{marker: filepath.Join(dir, "marker"), pidDir: dir}
	r.doc = map[string]any{
		"schema":  1,
		"command": []string{fakeBinary},
		"env": map[string]string{
			"FAKE_MODE":    mode,
			"FAKE_MARKER":  r.marker,
			"FAKE_PIDFILE": filepath.Join(dir, "pid"),
		},
		"tool": map[string]any{
			"name":         fakeToolName,
			"description":  fakeToolDesc,
			"input_schema": json.RawMessage(`{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"number","minimum":1.5}}}`),
		},
		"arguments":          map[string]any{"a": "x"},
		"timeout_seconds":    20,
		"max_response_bytes": 4096,
	}
	return r
}

func (r *fakeRequest) tool() map[string]any { return r.doc["tool"].(map[string]any) }

func (r *fakeRequest) called() bool {
	_, err := os.Stat(r.marker)
	return err == nil
}

// runBridge writes the request to a file, runs the bridge as the core would, reads the one document
// it printed into res and returns the exit code.
func runBridge(t *testing.T, command string, data []byte, res any) int {
	t.Helper()
	path := filepath.Join(t.TempDir(), "request.json")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	code := run([]string{command, path}, &stdout, &stderr)
	dec := json.NewDecoder(&stdout)
	dec.DisallowUnknownFields()
	if err := dec.Decode(res); err != nil {
		t.Fatalf("stdout is not one result document: %v (stdout %q, stderr %q)", err, stdout.String(), stderr.String())
	}
	if _, err := dec.Token(); err != io.EOF {
		t.Fatalf("stdout holds more than one document")
	}
	return code
}

// run1 runs call and checks the shape of its answer.
func run1(t *testing.T, data []byte) (int, result) {
	t.Helper()
	var res result
	code := runBridge(t, "call", data, &res)
	if res.Schema != 1 || res.Text == nil {
		t.Fatalf("malformed result: %+v", res)
	}
	return code, res
}

func (r *fakeRequest) run(t *testing.T) result {
	t.Helper()
	data, err := json.Marshal(r.doc)
	if err != nil {
		t.Fatal(err)
	}
	code, res := run1(t, data)
	if code != 0 {
		t.Fatalf("exit code %d, want 0 (result %+v)", code, res)
	}
	return res
}

func expect(t *testing.T, res result, outcome string, text []string, omitted int) {
	t.Helper()
	if res.Outcome != outcome {
		t.Fatalf("outcome %q, want %q (detail %q)", res.Outcome, outcome, res.Detail)
	}
	if strings.Join(res.Text, "|") != strings.Join(text, "|") || len(res.Text) != len(text) {
		t.Fatalf("text %q, want %q", res.Text, text)
	}
	if res.Omitted != omitted {
		t.Fatalf("omitted %d, want %d", res.Omitted, omitted)
	}
}

func TestAnswers(t *testing.T) {
	cases := []struct {
		mode    string
		outcome string
		text    []string
		omitted int
	}{
		{"text", "ok", []string{"hello"}, 0},
		{"multi", "ok", []string{"one", "two", "three"}, 0},
		{"resource", "ok", []string{"from a resource"}, 0},
		{"mixed", "ok", []string{"caption"}, 1},
		{"empty", "ok", []string{}, 0},
		{"image", "unsupported_content", []string{}, 1},
		{"blob", "unsupported_content", []string{}, 1},
		{"error", "tool_failed", []string{"boom"}, 0},
	}
	for _, c := range cases {
		t.Run(c.mode, func(t *testing.T) {
			r := newRequest(t, c.mode)
			res := r.run(t)
			expect(t, res, c.outcome, c.text, c.omitted)
			if res.Detail != "" {
				t.Fatalf("detail %q, want empty", res.Detail)
			}
			if !r.called() {
				t.Fatal("the tool was not called")
			}
		})
	}
}

func TestDefinitionMismatchDoesNotCallTheTool(t *testing.T) {
	cases := map[string]func(tool map[string]any){
		"description": func(tool map[string]any) { tool["description"] = "Something else." },
		"schema": func(tool map[string]any) {
			tool["input_schema"] = json.RawMessage(`{"type":"object","properties":{"a":{"type":"number"}}}`)
		},
		"absent": func(tool map[string]any) { tool["name"] = "missing" },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			r := newRequest(t, "text")
			change(r.tool())
			r.doc["arguments"] = map[string]any{"a": "ARGSECRET"}
			res := r.run(t)
			expect(t, res, "extension_changed", []string{}, 0)
			if r.called() {
				t.Fatal("the tool was called although its definition changed")
			}
			if strings.Contains(res.Detail, "ARGSECRET") {
				t.Fatalf("detail leaks the arguments: %q", res.Detail)
			}
		})
	}
}

func TestSchemaKeyOrderAndNumberSpellingDoNotMatter(t *testing.T) {
	r := newRequest(t, "text")
	r.tool()["input_schema"] = json.RawMessage(`{"properties":{"b":{"minimum":1.50,"type":"number"},"a":{"type":"string"}},"type":"object"}`)
	expect(t, r.run(t), "ok", []string{"hello"}, 0)
}

func TestToolsListedOnSeveralPages(t *testing.T) {
	r := newRequest(t, "pages")
	expect(t, r.run(t), "ok", []string{"hello"}, 0)
}

func TestToolListLimits(t *testing.T) {
	for _, mode := range []string{"endless", "many"} {
		t.Run(mode, func(t *testing.T) {
			r := newRequest(t, mode)
			res := r.run(t)
			expect(t, res, "extension_failed", []string{}, 0)
			if r.called() {
				t.Fatal("the tool was called although the list is unbounded")
			}
		})
	}
}

func TestServerThatFails(t *testing.T) {
	t.Run("exits before answering", func(t *testing.T) {
		res := newRequest(t, "exit").run(t)
		expect(t, res, "extension_failed", []string{}, 0)
		if !strings.Contains(res.Detail, "giving up") {
			t.Fatalf("detail should carry the server's stderr: %q", res.Detail)
		}
	})
	t.Run("missing command", func(t *testing.T) {
		r := newRequest(t, "text")
		r.doc["command"] = []string{"/nonexistent/server"}
		expect(t, r.run(t), "extension_failed", []string{}, 0)
	})
}

func alive(pid int) bool {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	// A killed process whose parent is gone stays a zombie until pid 1 reaps it: it is dead.
	stat := string(data)
	return stat[strings.LastIndex(stat, ")")+2] != 'Z'
}

func pidOf(t *testing.T, path string) int {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("no pid file %s: %v", path, err)
	}
	pid, err := strconv.Atoi(string(data))
	if err != nil {
		t.Fatal(err)
	}
	return pid
}

func TestSlowServerTimesOutAndLeavesNoProcess(t *testing.T) {
	r := newRequest(t, "slow")
	r.doc["timeout_seconds"] = 1
	start := time.Now()
	res := r.run(t)
	elapsed := time.Since(start)
	expect(t, res, "tool_timeout", []string{}, 0)
	if elapsed > 2500*time.Millisecond {
		t.Fatalf("took %v for a 1 s limit", elapsed)
	}
	r.expectNoProcess(t)
}

// expectNoProcess waits for the server and the child it started to be gone.
func (r *fakeRequest) expectNoProcess(t *testing.T) {
	t.Helper()
	pidfile := filepath.Join(r.pidDir, "pid")
	for _, pid := range []int{pidOf(t, pidfile), pidOf(t, pidfile+".child")} {
		deadline := time.Now().Add(2 * time.Second)
		for alive(pid) && time.Now().Before(deadline) {
			time.Sleep(20 * time.Millisecond)
		}
		if alive(pid) {
			t.Fatalf("process %d is still running", pid)
		}
	}
}

func TestResponseTooLarge(t *testing.T) {
	r := newRequest(t, "big")
	r.doc["max_response_bytes"] = 100
	r.doc["arguments"] = map[string]any{"a": "ARGSECRET"}
	res := r.run(t)
	expect(t, res, "response_too_large", []string{}, 0)
	if strings.Contains(res.Detail, "BIGTEXT") || strings.Contains(res.Detail, "ARGSECRET") {
		t.Fatalf("detail leaks the arguments or the response: %q", res.Detail)
	}
	r.doc["max_response_bytes"] = 1600 // exactly the size of the text
	expect(t, r.run(t), "ok", []string{strings.Repeat("BIGTEXT-", 200)}, 0)
}

func TestInvalidRequests(t *testing.T) {
	valid := newRequest(t, "text")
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
	cases := map[string][]byte{
		"malformed":            []byte(`{"schema":`),
		"unknown field":        with("extra", true),
		"schema 2":             with("schema", 2),
		"missing schema":       with("schema", nil),
		"empty command":        with("command", []string{}),
		"missing env":          with("env", nil),
		"missing tool":         with("tool", nil),
		"tool without schema":  with("tool", map[string]any{"name": "echo", "description": "d"}),
		"wrong type":           with("timeout_seconds", "20"),
		"zero timeout":         with("timeout_seconds", 0),
		"zero limit":           with("max_response_bytes", 0),
		"arguments not object": with("arguments", []int{1}),
		"trailing data":        append(append([]byte{}, data...), []byte(` {}`)...),
		"over 1 MiB":           append(append([]byte{}, data...), bytes.Repeat([]byte(" "), 1<<20)...),
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			code, res := run1(t, body)
			if code != 0 {
				t.Fatalf("exit code %d, want 0", code)
			}
			expect(t, res, "invalid_request", []string{}, 0)
			if valid.called() {
				t.Fatal("the server ran")
			}
		})
	}
	t.Run("missing file", func(t *testing.T) {
		var out bytes.Buffer
		if run([]string{"call", filepath.Join(t.TempDir(), "nope.json")}, &out, io.Discard) != 0 || !strings.Contains(out.String(), "invalid_request") {
			t.Fatalf("got %q", out.String())
		}
	})
}

func TestEnvironment(t *testing.T) {
	t.Setenv("FAKE_ECHO", "from the bridge")
	t.Setenv("ONLY_BRIDGE", "certificates")
	r := newRequest(t, "env")
	r.doc["env"].(map[string]string)["FAKE_ECHO"] = "from the file"
	expect(t, r.run(t), "ok", []string{"FAKE_ECHO=from the file;ONLY_BRIDGE=certificates"}, 0)
}

func TestServerUser(t *testing.T) {
	res := newRequest(t, "whoami").run(t)
	if res.Outcome != "ok" || len(res.Text) != 1 {
		t.Fatalf("unexpected result %+v", res)
	}
	want := "uid=" + strconv.Itoa(os.Getuid()) + " gid=" + strconv.Itoa(os.Getgid()) + " groups="
	if os.Geteuid() == 0 {
		want = "uid=65534 gid=65534 groups=0"
	}
	if !strings.HasPrefix(res.Text[0], want) || !strings.HasSuffix(res.Text[0], "home_writable=true cwd_is_home=true") {
		t.Fatalf("server saw %q, want prefix %q and a writable HOME that is its working directory", res.Text[0], want)
	}
	if os.Geteuid() != 0 {
		t.Log("not root: only the same-user branch was checked")
	}
}

func TestTemporaryDirectoryIsRemoved(t *testing.T) {
	tmp := t.TempDir()
	if err := os.Chmod(tmp, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TMPDIR", tmp)
	newRequest(t, "whoami").run(t)
	entries, err := os.ReadDir(tmp)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "kompany-bridge-") {
			t.Fatalf("%s was left behind", e.Name())
		}
	}
}

func TestUsage(t *testing.T) {
	for _, args := range [][]string{nil, {"call"}, {"call", "a", "b"}, {"check"}, {"check", "a", "b"}, {"other", "a"}} {
		var out, errOut bytes.Buffer
		code := run(args, &out, &errOut)
		if code != 2 || out.Len() != 0 || !strings.HasPrefix(errOut.String(), "usage") ||
			!strings.Contains(errOut.String(), "kompany-bridge call ") || !strings.Contains(errOut.String(), "kompany-bridge check ") {
			t.Fatalf("%v: code %d, stdout %q, stderr %q", args, code, out.String(), errOut.String())
		}
	}
}
