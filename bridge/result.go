// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import "strings"

// The outcomes of both commands are error codes of the extension contract, plus invalid_request: a fault
// of the core's own request, which the core logs and turns into extension_failed.
const (
	outcomeOK                 = "ok"
	outcomeToolFailed         = "tool_failed"
	outcomeUnsupportedContent = "unsupported_content"
	outcomeExtensionChanged   = "extension_changed"
	outcomeExtensionFailed    = "extension_failed"
	outcomeToolTimeout        = "tool_timeout"
	outcomeExtensionTimeout   = "extension_timeout"
	outcomeResponseTooLarge   = "response_too_large"
	outcomeInvalidRequest     = "invalid_request"
)

const maxDetailBytes = 8 << 10

// result is the one document that call writes to stdout.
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
	return cut(strings.Join(strings.Fields(s), " "), maxDetailBytes)
}

// cut shortens valid UTF-8 to at most n bytes without splitting a character.
func cut(s string, n int) string {
	if len(s) > n {
		s = strings.ToValidUTF8(s[:n], "")
	}
	return s
}
