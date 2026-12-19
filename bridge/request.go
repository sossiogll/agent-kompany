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

// request is the document the core writes. Pointers and raw messages tell a missing field
// from a zero value, so a request that is incomplete is refused rather than guessed.
type request struct {
	Schema           *int              `json:"schema"`
	Command          []string          `json:"command"`
	Env              map[string]string `json:"env"`
	Tool             *toolDefinition   `json:"tool"`
	Arguments        json.RawMessage   `json:"arguments"`
	TimeoutSeconds   int               `json:"timeout_seconds"`
	MaxResponseBytes int               `json:"max_response_bytes"`
}

// toolDefinition is the definition the owner approved; the server must still present exactly this.
type toolDefinition struct {
	Name        string          `json:"name"`
	Description *string         `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

func loadRequest(path string) (*request, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxRequestBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxRequestBytes {
		return nil, fmt.Errorf("request file is larger than %d bytes", maxRequestBytes)
	}
	return parseRequest(data)
}

func parseRequest(data []byte) (*request, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var r request
	if err := dec.Decode(&r); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("data after the request document")
	}
	if err := r.validate(); err != nil {
		return nil, err
	}
	return &r, nil
}

func (r *request) validate() error {
	switch {
	case r.Schema == nil || *r.Schema != schemaVersion:
		return fmt.Errorf("schema must be %d", schemaVersion)
	case len(r.Command) == 0 || r.Command[0] == "":
		return errors.New("command is empty")
	case r.Env == nil:
		return errors.New("env is missing")
	case r.Tool == nil || r.Tool.Name == "" || r.Tool.Description == nil || !isJSONObject(r.Tool.InputSchema):
		return errors.New("tool needs a name, a description and an input_schema object")
	case !isJSONObject(r.Arguments):
		return errors.New("arguments must be an object")
	case r.TimeoutSeconds <= 0:
		return errors.New("timeout_seconds must be positive")
	case r.MaxResponseBytes <= 0:
		return errors.New("max_response_bytes must be positive")
	}
	return nil
}

func isJSONObject(raw json.RawMessage) bool {
	return len(raw) > 0 && raw[0] == '{'
}
