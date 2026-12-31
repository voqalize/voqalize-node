package schemas

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/voqalize/voqalize-node/parity/judge/internal/strictjson"
)

func parse(t *testing.T, text string) any {
	t.Helper()
	var v any
	if err := strictjson.Decode([]byte(text), &v); err != nil {
		t.Fatalf("%s: %v", text, err)
	}
	return v
}

// tool is a case whose one argument has this schema.
func tool(t *testing.T, schema string) Case {
	parameters := `{"type": "object", "properties": {"v": ` + schema + `}, "required": ["v"]}`
	return Case{
		Name:   "x",
		OpenAI: parse(t, `{"name": "show", "description": "Show.", "parameters": `+parameters+`}`),
		Gemini: parse(t, `{"name": "show", "description": "Show.", "parametersJsonSchema": {"type": "object", "properties": {"args": `+parameters+`}}}`),
	}
}

// Two ways to say one thing.
func TestSameMeaning(t *testing.T) {
	for _, pair := range [][2]string{
		{`{"type": "string", "title": "V"}`, `{"type": "string", "$schema": "https://json-schema.org/draft/2020-12/schema"}`},
		{`{"type": "string", "description": "a"}`, `{"description": "a", "type": "string"}`},
		{`{"type": "integer"}`, `{"type": "integer", "minimum": -9007199254740991, "maximum": 9007199254740991}`},
		{`{"type": "integer", "minimum": 1}`, `{"type": "integer", "minimum": 1, "maximum": 9007199254740991}`},
		{`{"type": "integer", "exclusiveMinimum": 1}`, `{"type": "integer", "exclusiveMinimum": 1, "minimum": -9007199254740991, "maximum": 9007199254740991}`},
		{`{"type": "number", "default": 1.0}`, `{"type": "number", "default": 1}`},
		{`{"anyOf": [{"type": "string", "maxLength": 3}, {"type": "null"}], "default": null, "description": "a"}`, `{"type": ["string", "null"], "maxLength": 3, "default": null, "description": "a"}`},
		{`{"anyOf": [{"type": "string"}, {"type": "null"}]}`, `{"anyOf": [{"type": "null"}, {"type": "string"}]}`},
		{`{"anyOf": [{"type": "string"}, {"type": "null"}]}`, `{"type": ["null", "string"]}`},
		{`{"anyOf": [{"type": "string", "enum": ["a"]}, {"type": "null"}]}`, `{"type": ["string", "null"], "enum": ["a", null]}`},
		{`{"anyOf": [{"type": "integer"}, {"type": "null"}]}`, `{"type": ["integer", "null"], "minimum": -9007199254740991, "maximum": 9007199254740991}`},
		{`{"type": "array", "items": {"type": "integer", "title": "N"}}`, `{"type": "array", "items": {"type": "integer", "maximum": 9007199254740991}}`},
		{`{"type": "object", "additionalProperties": {"type": "integer"}}`, `{"type": "object", "additionalProperties": {"type": "integer", "title": "N"}}`},
		{`{"type": "object", "additionalProperties": {"type": "integer"}}`, `{"type": "object", "propertyNames": {"type": "string"}, "additionalProperties": {"type": "integer"}}`},
		{`{"type": "object", "propertyNames": {"enum": ["a"]}}`, `{"type": "object", "propertyNames": {"type": "string", "enum": ["a"]}}`},
		{`{"type": "object"}`, `{"type": "object", "propertyNames": {}}`},
		{`{"type": "object", "additionalProperties": true}`, `{"type": "object", "additionalProperties": {}}`},
	} {
		for _, p := range [][2]string{pair, {pair[1], pair[0]}} {
			if d := Compare(tool(t, p[0]), tool(t, p[1])); len(d) > 0 {
				t.Errorf("%s and %s: %v", p[0], p[1], d)
			}
		}
	}
}

// Two things that are not one. Each must be found for both APIs.
func TestAnotherMeaning(t *testing.T) {
	for _, pair := range [][2]string{
		{`{"type": "string", "default": "a"}`, `{"type": "string"}`},
		{`{"type": "string", "default": null}`, `{"type": "string"}`},
		{`{"type": "integer", "default": 1}`, `{"type": "integer", "default": 2}`},
		{`{"type": "integer", "default": 1}`, `{"type": "integer", "default": "1"}`},
		{`{"type": "integer", "default": 1}`, `{"type": "integer", "default": true}`},
		{`{"type": "integer", "minimum": 1}`, `{"type": "integer", "minimum": -9007199254740991}`},
		{`{"type": "integer", "minimum": 1}`, `{"type": "integer", "exclusiveMinimum": 1}`},
		{`{"type": "number"}`, `{"type": "number", "maximum": 9007199254740991}`},
		{`{"type": "integer"}`, `{"type": "integer", "minimum": 9007199254740991}`},
		{`{"type": "integer"}`, `{"type": "integer", "maximum": 9007199254740990}`},
		{`{"type": "integer"}`, `{"type": "number"}`},
		{`{"type": "string", "description": "a"}`, `{"type": "string"}`},
		{`{"type": "string", "description": "a"}`, `{"type": "string", "description": "a "}`},
		{`{"type": "string", "enum": ["a", "b"]}`, `{"type": "string", "enum": ["a"]}`},
		{`{"type": "string", "enum": ["a", "b"]}`, `{"type": "string", "enum": ["b", "a"]}`},
		{`{"type": "string", "const": "a"}`, `{"type": "string"}`},
		{`{"type": "array", "items": {"type": "string"}, "maxItems": 2}`, `{"type": "array", "items": {"type": "string"}}`},
		{`{"anyOf": [{"type": "string"}, {"type": "null"}]}`, `{"type": "string"}`},
		{`{"anyOf": [{"type": "string"}, {"type": "null"}]}`, `{"anyOf": [{"type": "string"}]}`},
		{`{"anyOf": [{"type": "string", "maxLength": 3}, {"type": "null"}]}`, `{"type": ["string", "null"]}`},
		// null is a type here and yet no value that it takes.
		{`{"anyOf": [{"type": "string", "enum": ["a"]}, {"type": "null"}]}`, `{"type": ["string", "null"], "enum": ["a"]}`},
		{`{"anyOf": [{"type": "string", "const": "a"}, {"type": "null"}]}`, `{"type": ["string", "null"], "const": "a"}`},
		{`{"type": "object", "additionalProperties": false}`, `{"type": "object"}`},
		{`{"type": "object", "additionalProperties": false}`, `{"type": "object", "additionalProperties": true}`},
		{`{"type": "object", "propertyNames": {"const": "a"}}`, `{"type": "object"}`},
		{`{"type": "object", "additionalProperties": true}`, `{"type": "object"}`},
		{`{"type": "object", "additionalProperties": false}`, `{"type": "object", "additionalProperties": {}}`},
		{`{"type": "object", "additionalProperties": true}`, `{"type": "object", "additionalProperties": {"type": "string"}}`},
		{`{"type": "object", "additionalProperties": true}`, `{"type": "object", "additionalProperties": {"description": "a"}}`},
		{`{"type": "object", "propertyNames": {"enum": ["a", "b"]}}`, `{"type": "object", "propertyNames": {"type": "string"}}`},
		{`{"type": "object", "propertyNames": {"enum": ["a", "b"]}}`, `{"type": "object", "propertyNames": {"type": "string", "enum": ["a"]}}`},
		{`{"type": "object", "propertyNames": {"pattern": "^a"}}`, `{"type": "object", "propertyNames": {"type": "string"}}`},
		{`{"type": "object", "propertyNames": {"pattern": "^a"}}`, `{"type": "object", "propertyNames": {"type": "string", "pattern": "^b"}}`},
		{`{"type": "object", "propertyNames": {"maxLength": 3}}`, `{"type": "object", "propertyNames": {"type": "string"}}`},
		{`{"type": "object", "propertyNames": {"maxLength": 3}}`, `{"type": "object", "propertyNames": {"type": "string", "maxLength": 4}}`},
		{`{"type": "object", "propertyNames": {"type": "integer"}}`, `{"type": "object", "propertyNames": {"type": "string"}}`},
		{`{"type": "object", "propertyNames": {"type": "integer"}}`, `{"type": "object"}`},
		{`{"type": "object", "propertyNames": {"type": "integer", "enum": [1]}}`, `{"type": "object", "propertyNames": {"type": "string", "enum": [1]}}`},
		// The same words elsewhere are no propertyNames and no additionalProperties.
		{`{"type": "array", "items": {"type": "string"}}`, `{"type": "array", "items": {}}`},
		{`{"type": "object", "default": {"additionalProperties": {}}}`, `{"type": "object", "default": {"additionalProperties": true}}`},
		{`{"type": "object", "properties": {"propertyNames": {"type": "string"}}}`, `{"type": "object", "properties": {}}`},
		// A field may have the name of a keyword, and data may look like a schema.
		{`{"type": "object", "properties": {"title": {"type": "string"}}}`, `{"type": "object", "properties": {}}`},
		{`{"type": "object", "properties": {"$schema": {"type": "string"}}}`, `{"type": "object", "properties": {}}`},
		{`{"type": "object", "default": {"title": "a"}}`, `{"type": "object", "default": {}}`},
		{`{"enum": [{"title": "a"}]}`, `{"enum": [{}]}`},
		{`{"type": "object", "default": {"type": "integer", "maximum": 9007199254740991}}`, `{"type": "object", "default": {"type": "integer"}}`},
	} {
		for _, p := range [][2]string{pair, {pair[1], pair[0]}} {
			d := strings.Join(Compare(tool(t, p[0]), tool(t, p[1])), "\n")
			if !strings.Contains(d, "openai: ") || !strings.Contains(d, "gemini: ") {
				t.Errorf("%s and %s: found only %q", p[0], p[1], d)
			}
		}
	}
}

func TestTheRestOfADeclaration(t *testing.T) {
	want := tool(t, `{"type": "string"}`)
	for what, spoil := range map[string]func(d map[string]any){
		"another name":        func(d map[string]any) { d["name"] = "shows" },
		"another description": func(d map[string]any) { d["description"] = "Show" },
		"no description":      func(d map[string]any) { delete(d, "description") },
		"a title of its own":  func(d map[string]any) { d["title"] = "Show" },
		"a result":            func(d map[string]any) { d["responseJsonSchema"] = map[string]any{"type": "string"} },
	} {
		got := tool(t, `{"type": "string"}`)
		spoil(got.OpenAI.(map[string]any))
		if d := Compare(want, got); len(d) != 1 {
			t.Errorf("%s: %v", what, d)
		}
	}
	if d := Compare(want, Case{Name: "x", OpenAI: "[runner] no", Gemini: nil}); len(d) != 2 {
		t.Errorf("no declaration: %v", d)
	}
}

// Every mark in Python's own schemas counts: take any one away, or change it,
// and the rule finds it. Only what the rule is meant to read over may go.
func TestEveryMarkOfPythonsSchemas(t *testing.T) {
	python, err := LoadResults(filepath.Join("..", "..", "..", "generated", "results", "schemas.json"))
	if err != nil || python == nil {
		t.Fatalf("make generate writes it: %v", err)
	}
	spoiled := map[string]int{}
	for _, c := range python.Cases {
		if d := Compare(c, clone(t, c)); len(d) > 0 {
			t.Fatalf("%s is not itself: %v", c.Name, d)
		}
		for n := 0; ; n++ {
			copied := clone(t, c)
			at := n
			what, mark, more := spoil(&at, copied.OpenAI, "", false)
			if !more {
				what, mark, more = spoil(&at, copied.Gemini, "", false)
			}
			if !more {
				break
			}
			found := len(Compare(c, copied)) > 0
			// KeyToneEvent has the one propertyNames that says its type is string.
			names := c.Name == "KeyToneEvent" && strings.HasSuffix(what, ".propertyNames.type taken away")
			if readOver := mark == "title" || names; found == readOver {
				t.Errorf("%s: %s: found %v", c.Name, what, found)
			}
			spoiled[mark]++
		}
	}
	for _, mark := range []string{
		"default", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems",
		"minProperties", "maxProperties", "description", "enum", "const", "required", "type", "anyOf", "additionalProperties", "propertyNames", "items", "title",
	} {
		if spoiled[mark] == 0 {
			t.Errorf("no schema of Python's has a %s to spoil", mark)
		}
	}
	t.Logf("spoiled %v", spoiled)
}

// spoil takes away the n-th key or list item below node, and names it. names
// says that the keys of node are names of fields and not keywords.
func spoil(n *int, node any, at string, names bool) (what, mark string, done bool) {
	m, ok := node.(map[string]any)
	if !ok {
		return "", "", false
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		path := at + "." + k
		mark := k
		if names {
			mark = "a field"
		}
		if *n == 0 {
			delete(m, k)
			return path + " taken away", mark, true
		}
		*n--
		switch v := m[k].(type) {
		case map[string]any:
			if k == "default" && !names {
				continue // data: taken away as a whole
			}
			if what, mark, done := spoil(n, v, path, k == "properties" && !names); done {
				return what, mark, true
			}
		case []any:
			for i, item := range v {
				if *n == 0 {
					m[k] = append(append([]any{}, v[:i]...), v[i+1:]...)
					return path + ": an item taken away", mark, true
				}
				*n--
				if k == "anyOf" {
					if what, mark, done := spoil(n, item, path, false); done {
						return what, mark, true
					}
				}
			}
		case json.Number:
			if *n == 0 {
				m[k] = json.Number(string(v) + "1")
				return path + " another number", mark, true
			}
			*n--
		}
	}
	return "", "", false
}

func clone(t *testing.T, c Case) Case {
	t.Helper()
	b, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	var out Case
	if err := strictjson.Decode(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
