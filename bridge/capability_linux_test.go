// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
)

const (
	prCapbsetDrop = 24
	capChown      = 0
)

// TestRootThatCannotChownStillAnswers runs the bridge as a root without CAP_CHOWN, as a sandbox
// that drops capabilities would: the failure must be an outcome, not a crash.
func TestRootThatCannotChownStillAnswers(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("only root switches the server's user")
	}
	r := newRequest(t, "text")
	data, err := json.Marshal(r.doc)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "request.json")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(fakeBinary)
	cmd.Env = append(os.Environ(), "BRIDGE_REQUEST="+path, "TMPDIR="+tmp)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr

	failed := make(chan error, 1)
	go func() {
		// The bounding set belongs to the thread, and the child inherits the one that starts it.
		// The thread is never unlocked, so Go discards it instead of running other tests on it.
		runtime.LockOSThread()
		if _, _, errno := syscall.RawSyscall(syscall.SYS_PRCTL, prCapbsetDrop, capChown, 0); errno != 0 {
			failed <- errno
			return
		}
		failed <- cmd.Run()
	}()
	if err := <-failed; err != nil {
		t.Fatalf("bridge: %v (stderr %q)", err, stderr.String())
	}
	var res result
	if err := json.Unmarshal(stdout.Bytes(), &res); err != nil {
		t.Fatalf("stdout %q: %v", stdout.String(), err)
	}
	if res.Outcome != outcomeExtensionFailed || !strings.HasPrefix(res.Detail, "prepare server: chown") {
		t.Fatalf("unexpected result %+v", res)
	}
	if entries, err := os.ReadDir(tmp); err != nil || len(entries) != 0 {
		t.Fatalf("left behind: %v (%v)", entries, err)
	}
}
