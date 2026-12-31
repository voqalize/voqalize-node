// Package schemas is the parity bench's layer 6 (CONTRACT.md, "Layer 6: tool
// schemas"): what each model API is told about a tool, as a runner writes it
// (schemas.json), and the one rule that compares two of them by meaning.
package schemas

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/voqalize/voqalize-node/parity/judge/internal/contract"
	"github.com/voqalize/voqalize-node/parity/judge/internal/num"
	"github.com/voqalize/voqalize-node/parity/judge/internal/strictjson"
)

// Case is one tool, as OpenAI and as Gemini are told of it. A declaration that
// a runner could not make is a text that says why.
type Case struct {
	Name   string `json:"name"`
	OpenAI any    `json:"openai"`
	Gemini any    `json:"gemini"`
}

// Results is a results file: Python's schemas.json or a language's.
type Results struct {
	Source string `json:"source"`
	Cases  []Case `json:"cases"`
}

// LoadResults reads a results file; (nil, nil) when it does not exist.
func LoadResults(path string) (*Results, error) {
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var r Results
	if err := strictjson.Text(b, &r); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &r, nil
}

// LoadPins reads every <dir>/*.json as a pinned Case keyed by its name.
func LoadPins(dir string) (map[string]Case, error) {
	paths, err := strictjson.Files(dir)
	if err != nil {
		return nil, err
	}
	pins := map[string]Case{}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		var c Case
		if err := strictjson.Text(b, &c); err != nil {
			return nil, fmt.Errorf("%s: %w", p, err)
		}
		if want := strings.TrimSuffix(filepath.Base(p), ".json"); c.Name != want {
			return nil, fmt.Errorf("%s: name %q is not the file name", p, c.Name)
		}
		pins[c.Name] = c
	}
	return pins, nil
}

// Compare says where two declarations of a tool differ in meaning.
func Compare(want, got Case) []string {
	var diffs []string
	for _, api := range []struct {
		name      string
		want, got any
	}{{"openai", want.OpenAI, got.OpenAI}, {"gemini", want.Gemini, got.Gemini}} {
		w, errW := json.Marshal(Meaning(api.want))
		g, errG := json.Marshal(Meaning(api.got))
		if errW != nil || errG != nil {
			diffs = append(diffs, fmt.Sprintf("%s: cannot be read: %v %v", api.name, errW, errG))
			continue
		}
		if d := contract.JSONDiff(w, g); d != "" {
			diffs = append(diffs, api.name+": "+d)
		}
	}
	return diffs
}

// ─── The rule ────────────────────────────────────────────────────────────────

// Where a schema holds other schemas. In everything else (default, enum,
// const, examples) a value is data, and stays as it is.
var (
	schemaKeys = []string{"items", "additionalProperties", "propertyNames", "contains", "not", "if", "then", "else", "unevaluatedItems", "unevaluatedProperties"}
	listKeys   = []string{"anyOf", "oneOf", "allOf", "prefixItems"}
	mapKeys    = []string{"properties", "patternProperties", "$defs", "definitions", "dependentSchemas"}
	// What is said about a value whichever type it has.
	notes = []string{"description", "default", "examples", "deprecated"}
)

// The limits that zod gives every whole number: what a float64 holds exactly.
const (
	lowest  = "-9007199254740991"
	highest = "9007199254740991"
)

// Meaning is a declaration in the one form that two of them are compared in.
func Meaning(declaration any) any {
	d, ok := declaration.(map[string]any)
	if !ok {
		return declaration
	}
	out := map[string]any{}
	for k, v := range d {
		switch k {
		case "parameters", "parametersJsonSchema", "responseJsonSchema":
			v = schema(v)
		}
		out[k] = v
	}
	return out
}

func schema(node any) any {
	s, ok := node.(map[string]any)
	if !ok {
		return node // true and false are schemas too
	}
	out := map[string]any{}
	for k, v := range s {
		list, isList := v.([]any)
		named, isNamed := v.(map[string]any)
		switch {
		case k == "title" || k == "$schema":
			continue
		case slices.Contains(schemaKeys, k):
			v = schema(v)
		case slices.Contains(listKeys, k) && isList:
			all := make([]any, len(list))
			for i, one := range list {
				all[i] = schema(one)
			}
			v = all
		case slices.Contains(mapKeys, k) && isNamed:
			all := map[string]any{}
			for name, one := range named {
				all[name] = schema(one)
			}
			v = all
		}
		out[k] = v
	}
	return orNull(wholeNumber(sayingNothing(out)))
}

// sayingNothing writes two things in one way that JSON Schema gives exactly one
// meaning: names in JSON are always strings, so propertyNames says nothing with
// its type "string"; and additionalProperties: {} takes any value, as true does.
func sayingNothing(s map[string]any) map[string]any {
	if names, ok := s["propertyNames"].(map[string]any); ok {
		if names["type"] == "string" {
			delete(names, "type")
		}
		if len(names) == 0 {
			delete(s, "propertyNames")
		}
	}
	if more, ok := s["additionalProperties"].(map[string]any); ok && len(more) == 0 {
		s["additionalProperties"] = true
	}
	return s
}

// wholeNumber takes out the limits that say nothing but "a whole number".
func wholeNumber(s map[string]any) map[string]any {
	if s["type"] != "integer" && !(isPair(s["type"]) && slices.Contains(s["type"].([]any), any("integer"))) {
		return s
	}
	for key, limit := range map[string]string{"minimum": lowest, "maximum": highest} {
		if n, ok := s[key].(json.Number); ok && num.Equal(string(n), limit) {
			delete(s, key)
		}
	}
	return s
}

// isPair says whether a type is two types, one of them null.
func isPair(t any) bool {
	list, ok := t.([]any)
	return ok && len(list) == 2 && slices.Contains(list, any("null")) && list[0] != list[1]
}

// orNull writes "x or null" in one way, anyOf with null last, for the two ways
// there are: type: ["x", "null"], and anyOf in either order.
func orNull(s map[string]any) map[string]any {
	null := map[string]any{"type": "null"}
	isNull := func(v any) bool {
		m, ok := v.(map[string]any)
		return ok && len(m) == 1 && m["type"] == "null"
	}
	if either, ok := s["anyOf"].([]any); ok && len(either) == 2 && isNull(either[0]) && !isNull(either[1]) {
		s["anyOf"] = []any{either[1], either[0]}
		return s
	}
	_, hasAnyOf := s["anyOf"]
	_, hasConst := s["const"]
	if !isPair(s["type"]) || hasAnyOf || hasConst {
		return s
	}
	enum, hasEnum := s["enum"].([]any)
	if hasEnum && !slices.Contains(enum, nil) {
		return s // it says null and does not take it
	}
	out, other := map[string]any{}, map[string]any{}
	for k, v := range s {
		if slices.Contains(notes, k) {
			out[k] = v
		} else {
			other[k] = v
		}
	}
	types := s["type"].([]any)
	other["type"] = types[0]
	if types[0] == "null" {
		other["type"] = types[1]
	}
	if hasEnum {
		other["enum"] = slices.DeleteFunc(slices.Clone(enum), func(v any) bool { return v == nil })
	}
	out["anyOf"] = []any{other, null}
	return out
}
