// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import "strings"

// The outcomes are the error codes of the extension contract, plus invalid_request: a fault
// of the core's own request, which the core logs and turns into extension_failed.
const (
	outcomeOK                 = "ok"
	outcomeToolFailed         = "tool_failed"
	outcomeUnsupportedContent = "unsupported_content"
	outcomeExtensionChanged   = "extension_changed"
	outcomeExtensionFailed    = "extension_failed"
	outcomeToolTimeout        = "tool_timeout"
	outcomeResponseTooLarge   = "response_too_large"
	outcomeInvalidRequest     = "invalid_request"
)

const maxDetailBytes = 8 << 10

// result is the one document written to stdout.
type result struct {
	Schema  int      `json:"schema"`
	Outcome string   `json:"outcome"`
	Text    []string `json:"text"`
	Omitted int      `json:"omitted"`
	// Detail is a line for the core's log and never for the model: it may name a field or carry
	// the server's stderr, but never the arguments or the response text.
	Detail string `json:"detail"`
}

func failure(outcome, detail string) result {
	return result{Schema: schemaVersion, Outcome: outcome, Text: []string{}, Detail: capDetail(detail)}
}

func capDetail(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > maxDetailBytes {
		s = strings.ToValidUTF8(s[:maxDetailBytes], "")
	}
	return s
}
