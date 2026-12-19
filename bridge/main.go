// SPDX-License-Identifier: LGPL-3.0-or-later

// Command kompany-bridge calls one tool of an MCP server on behalf of Kompany's core.
//
// It lives in the extension's image, next to the server, because the sandbox that runs the
// server has no shell and no interpreter: a static binary is the only thing that can start the
// server, check that the tool is still the one that was approved, and call it.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
)

const usage = "usage: kompany-bridge call <request-file>\n"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run returns 2 for a wrong command line and 1 only when the outcome cannot be written:
// every other failure is an outcome, so the core always reads one JSON document.
func run(args []string, stdout, stderr io.Writer) int {
	if len(args) != 2 || args[0] != "call" {
		fmt.Fprint(stderr, usage)
		return 2
	}
	enc := json.NewEncoder(stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(call(context.Background(), args[1])); err != nil {
		fmt.Fprintln(stderr, "kompany-bridge: cannot write the outcome:", err)
		return 1
	}
	return 0
}
