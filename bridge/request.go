// SPDX-License-Identifier: LGPL-3.0-or-later

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
)

const (
	schemaVersion   = 1
	maxRequestBytes = 1 << 20
)

// launch is what every request says: which server to start and how long it may take. Pointers
// and raw messages tell a missing field from a zero value, so a request that is incomplete is
// refused rather than guessed.
type launch struct {
	Schema         *int              `json:"schema"`
	Command        []string          `json:"command"`
	Env            map[string]string `json:"env"`
	TimeoutSeconds int               `json:"timeout_seconds"`
}

// request is the document the core writes to call a tool.
type request struct {
	launch
	Tool             *toolDefinition `json:"tool"`
	Arguments        json.RawMessage `json:"arguments"`
	MaxResponseBytes int             `json:"max_response_bytes"`
}

// checkRequest is the document the core writes to check the tools of a server.
type checkRequest struct {
	launch
	Tools []toolDefinition `json:"tools"`
}

// toolDefinition is the definition the owner approved; the server must still present exactly this.
type toolDefinition struct {
	Name        string          `json:"name"`
	Description *string         `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

func (t *toolDefinition) complete() bool {
	return t.Name != "" && t.Description != nil && isJSONObject(t.InputSchema)
}

// loadRequest reads the file into r, which must be the request of the command.
func loadRequest(path string, r interface{ validate() error }) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxRequestBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxRequestBytes {
		return fmt.Errorf("request file is larger than %d bytes", maxRequestBytes)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(r); err != nil {
		return err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errors.New("data after the request document")
	}
	return r.validate()
}

func (l *launch) validate() error {
	switch {
	case l.Schema == nil || *l.Schema != schemaVersion:
		return fmt.Errorf("schema must be %d", schemaVersion)
	case len(l.Command) == 0 || l.Command[0] == "":
		return errors.New("command is empty")
	case l.Env == nil:
		return errors.New("env is missing")
	case l.TimeoutSeconds <= 0:
		return errors.New("timeout_seconds must be positive")
	}
	return nil
}

func (r *request) validate() error {
	if err := r.launch.validate(); err != nil {
		return err
	}
	switch {
	case r.Tool == nil || !r.Tool.complete():
		return errors.New("tool needs a name, a description and an input_schema object")
	case !isJSONObject(r.Arguments):
		return errors.New("arguments must be an object")
	case r.MaxResponseBytes <= 0:
		return errors.New("max_response_bytes must be positive")
	}
	return nil
}

func (r *checkRequest) validate() error {
	if err := r.launch.validate(); err != nil {
		return err
	}
	if len(r.Tools) == 0 {
		return errors.New("tools is empty")
	}
	seen := map[string]bool{}
	for _, t := range r.Tools {
		if !t.complete() {
			return errors.New("every tool needs a name, a description and an input_schema object")
		}
		if seen[t.Name] {
			return fmt.Errorf("tool %q appears twice", t.Name)
		}
		seen[t.Name] = true
	}
	return nil
}

func isJSONObject(raw json.RawMessage) bool {
	return len(raw) > 0 && raw[0] == '{'
}
