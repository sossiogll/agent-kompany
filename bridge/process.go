// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	// nobody is the unprivileged user the server runs as when the bridge is root: the sandbox
	// starts processes as root in whatever image the extension uses, and the image guarantees
	// nothing else.
	nobody          = 65534
	maxStderrTail   = 4 << 10
	killGracePeriod = time.Second
)

// process is the server the bridge started, alone in its own process group so that nothing it
// spawns survives the call.
type process struct {
	cmd    *exec.Cmd
	dir    string
	stderr *tailBuffer
}

// startProcess prepares the server's command; the MCP transport starts it. The context kills
// the whole group when the call's time runs out.
func startProcess(ctx context.Context, r *request) (*process, error) {
	dir, err := os.MkdirTemp("", "kompany-bridge-")
	if err != nil {
		return nil, err
	}
	p := &process{dir: dir, stderr: &tailBuffer{}}
	cmd := exec.CommandContext(ctx, r.Command[0], r.Command[1:]...)
	cmd.Dir = dir
	cmd.Stderr = p.stderr
	cmd.WaitDelay = killGracePeriod
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = p.kill
	if os.Geteuid() == 0 {
		if err := os.Chown(dir, nobody, nobody); err != nil {
			p.release()
			return nil, err
		}
		// An empty group list is applied (setgroups(0)): root's supplementary groups are dropped too.
		cmd.SysProcAttr.Credential = &syscall.Credential{Uid: nobody, Gid: nobody, Groups: []uint32{}}
	}
	// The file's env comes last, so it wins over the bridge's own: the sandbox's gateway
	// certificates reach the server through the bridge's environment.
	cmd.Env = append(os.Environ(), "HOME="+dir)
	for k, v := range r.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	p.cmd = cmd
	return p, nil
}

// kill ends the server and everything it started. It is safe to call twice and before the start.
func (p *process) kill() error {
	if p.cmd.Process == nil {
		return nil
	}
	err := syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
	if err == syscall.ESRCH {
		return nil
	}
	return err
}

// release ends the group, reaps the server and removes its directory.
func (p *process) release() {
	_ = p.kill()
	if p.cmd.Process != nil {
		_ = p.cmd.Wait() // the MCP session may have waited already; the second call only errors
	}
	_ = os.RemoveAll(p.dir)
}

// tailBuffer keeps the last bytes written to it: the end of a server's stderr is where its reason
// for dying is.
type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > maxStderrTail {
		t.buf = t.buf[len(t.buf)-maxStderrTail:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.ToValidUTF8(string(t.buf), "")
}

func describeFailure(step string, err error, stderr *tailBuffer) string {
	detail := fmt.Sprintf("%s: %v", step, err)
	if tail := stderr.String(); tail != "" {
		detail += " | server stderr: " + tail
	}
	return detail
}
